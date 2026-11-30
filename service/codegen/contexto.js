// Monta, no servidor, o que a IA precisa saber do projeto para gerar código:
// dados do projeto, tecnologias escolhidas, requisitos e os documentos técnicos
// já gerados (API, Modelagem, Arquitetura, Casos de Uso, Código/padrões).
// Nada disso vem do cliente: o app só indica o projeto (e, opcionalmente,
// quais documentos usar) - o conteúdo é sempre lido do banco.
const pool = require('../../db');
const { buscarRequisitosDoProjeto } = require('../projetos/requisitosDoProjeto');

// "Código" é o documento de padrões e estrutura de código (texto); o
// artefato gerado aqui é outro tipo ("Código-Fonte") e nunca entra como fonte.
const TIPOS_DOCUMENTO_FONTE = ['API', 'Modelagem', 'Arquitetura', 'Casos de Uso', 'Código'];

const MAX_CARACTERES_POR_DOCUMENTO = 8000;
const MARCADOR_TRUNCADO = '\n[... conteúdo truncado para caber no contexto ...]';

function cortar(texto, maximo) {
  if (texto.length <= maximo) return texto;
  return texto.slice(0, maximo) + MARCADOR_TRUNCADO;
}

function secaoParaTexto(secao, linhas) {
  const nivel = Number.isInteger(secao.nivel) ? Math.min(Math.max(secao.nivel, 1), 3) : 1;
  linhas.push(`${'#'.repeat(nivel + 1)} ${secao.titulo || ''}`.trimEnd());
  if (secao.conteudo) linhas.push(secao.conteudo);
  for (const item of Array.isArray(secao.itens) ? secao.itens : []) linhas.push(`- ${item}`);
  for (const sub of Array.isArray(secao.subsecoes) ? secao.subsecoes : []) secaoParaTexto(sub, linhas);
}

function tabelaParaTexto(tabela, linhas) {
  if (!tabela || !Array.isArray(tabela.cabecalhos)) return;
  if (tabela.titulo) linhas.push(`**${tabela.titulo}**`);
  linhas.push(`| ${tabela.cabecalhos.join(' | ')} |`);
  for (const linha of Array.isArray(tabela.linhas) ? tabela.linhas : []) {
    if (Array.isArray(linha)) linhas.push(`| ${linha.join(' | ')} |`);
  }
}

// Texto compacto de um documento (seções viram texto, Mermaid vai como código).
// Devolve null para o que não serve de fonte (sem conteúdo, ou o próprio
// Código-Fonte gerado, que é enorme e circular).
function documentoParaTexto(conteudo, maxCaracteres = MAX_CARACTERES_POR_DOCUMENTO) {
  if (typeof conteudo !== 'object' || conteudo === null) return null;
  if (conteudo.formato === 'codigo') return null;

  const linhas = [];

  if (conteudo.formato === 'mermaid') {
    if (Array.isArray(conteudo.atores) && conteudo.atores.length > 0) {
      linhas.push(`Atores: ${conteudo.atores.join(', ')}`);
    }
    if (typeof conteudo.mermaid === 'string') linhas.push('```mermaid', conteudo.mermaid, '```');
  } else {
    if (conteudo.sumario_executivo) linhas.push(conteudo.sumario_executivo);
    for (const secao of Array.isArray(conteudo.secoes) ? conteudo.secoes : []) secaoParaTexto(secao, linhas);
    for (const tabela of Array.isArray(conteudo.tabelas) ? conteudo.tabelas : []) tabelaParaTexto(tabela, linhas);
    if (conteudo.conclusao) linhas.push(conteudo.conclusao);
  }

  const texto = linhas.join('\n').trim();
  return texto ? cortar(texto, maxCaracteres) : null;
}

async function buscarProjeto(projetoId) {
  const resultado = await pool.query(
    `SELECT id, nome_projeto, descricao, modelo_projeto, metodologia, escopo, complexidade, tipo
     FROM projetos WHERE id = $1`,
    [projetoId]
  );
  return resultado.rows[0] || null;
}

async function buscarTecnologias(projetoId) {
  const resultado = await pool.query(
    `SELECT t.nome, t.categoria, t.descricao
     FROM tecnologias_projeto tp
     JOIN tecnologias t ON t.id = tp.tecnologia_id
     WHERE tp.projeto_id = $1
     ORDER BY t.categoria NULLS LAST, t.nome`,
    [projetoId]
  );
  return resultado.rows;
}

// O documento mais recente de cada tipo-fonte que tenha conteúdo estruturado.
// `comConteudo` traz também o JSON do documento (a lista da tela não precisa).
async function listarDocumentosCandidatos(projetoId, { comConteudo = false } = {}) {
  const resultado = await pool.query(
    `SELECT DISTINCT ON (tipo) id, tipo, nome_do_arquivo, data_criacao${comConteudo ? ', conteudo_json' : ''}
     FROM documentos
     WHERE projeto_id = $1 AND tipo = ANY($2::text[]) AND conteudo_json IS NOT NULL
     ORDER BY tipo, data_criacao DESC NULLS LAST, id DESC`,
    [projetoId, TIPOS_DOCUMENTO_FONTE]
  );
  return resultado.rows;
}

// Dados para a tela "Gerar Código com IA" mostrar o que será usado.
// Devolve null se o projeto não existe.
async function resumirContextoParaApp(projetoId) {
  const projeto = await buscarProjeto(projetoId);
  if (!projeto) return null;

  const [tecnologias, candidatos, requisitos] = await Promise.all([
    buscarTecnologias(projetoId),
    listarDocumentosCandidatos(projetoId),
    buscarRequisitosDoProjeto(projetoId),
  ]);

  return {
    projeto: {
      id: Number(projeto.id),
      nome: projeto.nome_projeto,
      descricao: projeto.descricao,
      modelo: projeto.modelo_projeto,
      tipo: projeto.tipo,
    },
    tecnologias: tecnologias.map((t) => ({ nome: t.nome, categoria: t.categoria })),
    documentos: candidatos.map((d) => ({
      id: Number(d.id),
      tipo: d.tipo,
      titulo: d.nome_do_arquivo,
      data_criacao: d.data_criacao,
      selecionado: true,
    })),
    requisitos_total: requisitos.length,
  };
}

// Contexto completo para os prompts. `documentosIds` escolhe quais documentos do
// projeto entram: ausente (undefined/null) vale o mais recente de cada tipo-fonte;
// uma lista vazia é uma escolha explícita - a pessoa desmarcou todos - e significa
// NENHUM documento (só requisitos e stack). Devolve null se o projeto não existe.
async function montarContextoCodegen(projetoId, { documentosIds } = {}) {
  const projeto = await buscarProjeto(projetoId);
  if (!projeto) return null;

  const [tecnologias, requisitos] = await Promise.all([
    buscarTecnologias(projetoId),
    buscarRequisitosDoProjeto(projetoId),
  ]);

  let linhasDocumentos;
  if (Array.isArray(documentosIds) && documentosIds.length === 0) {
    linhasDocumentos = [];
  } else if (Array.isArray(documentosIds)) {
    const resultado = await pool.query(
      `SELECT id, tipo, nome_do_arquivo, conteudo_json
       FROM documentos
       WHERE projeto_id = $1 AND id = ANY($2::bigint[]) AND conteudo_json IS NOT NULL
       ORDER BY id`,
      [projetoId, documentosIds]
    );
    linhasDocumentos = resultado.rows;
  } else {
    linhasDocumentos = await listarDocumentosCandidatos(projetoId, { comConteudo: true });
  }

  const documentos = [];
  for (const linha of linhasDocumentos) {
    const texto = documentoParaTexto(linha.conteudo_json);
    if (texto) {
      documentos.push({
        id: Number(linha.id),
        tipo: linha.tipo,
        titulo: linha.nome_do_arquivo,
        texto,
      });
    }
  }

  return { projeto, tecnologias, requisitos, documentos };
}

module.exports = {
  montarContextoCodegen,
  resumirContextoParaApp,
  documentoParaTexto,
  TIPOS_DOCUMENTO_FONTE,
  MAX_CARACTERES_POR_DOCUMENTO,
};
