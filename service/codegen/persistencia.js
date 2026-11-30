const pool = require('../../db');
const { validarConteudoDocumento } = require('../documentos/validarConteudoDocumento');

const TIPO_CODIGO_FONTE = 'Código-Fonte';

// documentos.arquivo_url é NOT NULL e, para este tipo, ainda não existe link:
// o código só vira um repositório depois de publicado no GitHub (aí este campo
// é trocado pela URL do repositório). O marcador NÃO é uma URL de propósito -
// o app só abre arquivo_url de Código-Fonte quando começa com "http" - e não
// casa com o padrão de link do Google Drive usado ao excluir documentos.
const ARQUIVO_URL_PENDENTE = 'codigo-fonte://pendente';

// Monta o conteudo_json no formato 'codigo' (ver validarConteudoDocumento).
function montarConteudoCodigo({ ctx, plano, arquivos, instrucoesExtras, uso }) {
  const titulo = (plano.titulo || `Código-Fonte - ${ctx.projeto.nome_projeto}`).slice(0, 255);

  return {
    formato: 'codigo',
    titulo,
    stack: plano.stack,
    resumo_arquitetura: plano.resumo_arquitetura,
    convencoes: plano.convencoes,
    camadas: plano.camadas.map((camada) => ({
      nome: camada.nome,
      arquivos: camada.arquivos.map((arquivo) => arquivo.caminho),
    })),
    arquivos: arquivos.map((arquivo) => ({
      caminho: arquivo.caminho,
      linguagem: arquivo.linguagem,
      descricao: arquivo.descricao || '',
      conteudo: arquivo.conteudo,
      status: arquivo.status,
      ...(arquivo.aviso && { aviso: arquivo.aviso }),
      ...(arquivo.erro && { erro: arquivo.erro }),
    })),
    repositorio: null,
    // Rastreabilidade: de onde o código veio.
    documentos_usados: ctx.documentos.map((d) => ({ id: d.id, tipo: d.tipo, titulo: d.titulo })),
    instrucoes_extras: instrucoesExtras?.trim() || null,
    arquivos_descartados_do_plano: plano.descartados,
    ajustes_do_plano: plano.ajustes,
    // Gasto de tokens da geração (chamadas, leituras, entrada/saída/cache).
    uso_ia: uso || null,
    gerado_em: new Date().toISOString(),
  };
}

// Grava a geração como um documento NOVO do projeto (nunca altera nem apaga
// documentos existentes). Devolve a linha sem o conteudo_json, que pode ter
// vários MB - o app busca o conteúdo em GET /documentos/:id/conteudo.
async function salvarDocumentoCodigo({ projetoId, ctx, plano, arquivos, instrucoesExtras, uso }) {
  const conteudo = montarConteudoCodigo({ ctx, plano, arquivos, instrucoesExtras, uso });

  // Defesa: o que a IA produziu passa pelo mesmo validador do resto do sistema.
  const problema = validarConteudoDocumento(conteudo);
  if (problema) {
    throw new Error(`O código gerado não passou na validação: ${problema}`);
  }

  const total = arquivos.length;
  const resultado = await pool.query(
    `INSERT INTO documentos (
       projeto_id, nome_do_arquivo, arquivo_url, tipo, descricao, data_criacao, conteudo_json
     )
     VALUES ($1, $2, $3, $4, $5, NOW(), $6)
     RETURNING id, projeto_id, tipo, nome_do_arquivo, descricao, arquivo_url, data_criacao`,
    [
      projetoId,
      conteudo.titulo,
      ARQUIVO_URL_PENDENTE,
      TIPO_CODIGO_FONTE,
      `Código-fonte gerado automaticamente pela IA (${total} ${total === 1 ? 'arquivo' : 'arquivos'}). Revise antes de usar.`,
      JSON.stringify(conteudo),
    ]
  );

  const linha = resultado.rows[0];
  return { ...linha, id: Number(linha.id), projeto_id: Number(linha.projeto_id) };
}

module.exports = { salvarDocumentoCodigo, montarConteudoCodigo, TIPO_CODIGO_FONTE, ARQUIVO_URL_PENDENTE };
