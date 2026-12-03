// Fim da refatoração: as mudanças aceitas viram uma versão NOVA do código
// (documento Código-Fonte novo; a versão base nunca muda) e, se a versão base já
// está no GitHub e a pessoa pediu, sobem como commits - um por mudança, em
// ordem, no mesmo repositório e branch, com título "vX.Y.Z" e um parágrafo.
//
// Uma falha no GitHub não desfaz a versão salva: os commits que entraram ficam
// listados e o documento novo fica como "envio não concluído" (o botão
// "Publicar no GitHub" reenvia o código inteiro).

const pool = require('../../db');
const { validarConteudoDocumento } = require('../documentos/validarConteudoDocumento');
const { TIPO_CODIGO_FONTE, ARQUIVO_URL_PENDENTE } = require('../codegen/persistencia');
const { linguagemDoCaminho } = require('../codegen/caminhos');
const githubClient = require('../github/githubClient');
const conexaoRepository = require('../github/conexaoRepository');
const { destinoSalvo } = require('../github/destinoSalvo');
const { githubConfigurado, gravarRepositorio } = require('../github/publicacao');
const { proximasVersoes, mensagemDoCommit } = require('./versao');
const { ErroRefatoracao } = require('./sessaoStore');

const { GithubError } = githubClient;
const NOME_CAMADA_NOVOS = 'Refatoração';

function repositorioPublicado(repo) {
  return Boolean(repo && ((typeof repo.commit_sha === 'string' && repo.commit_sha) || repo.publicado_em));
}

function montarConteudo(sessao) {
  const arquivos = [...sessao.arquivos.values()].map((a) =>
    sessao.tocados.has(a.caminho)
      ? {
          caminho: a.caminho,
          linguagem: a.linguagem || linguagemDoCaminho(a.caminho),
          descricao: a.descricao || '',
          conteudo: a.conteudo,
          status: 'ok',
        }
      : {
          caminho: a.caminho,
          linguagem: a.linguagem || linguagemDoCaminho(a.caminho),
          descricao: a.descricao || '',
          conteudo: a.conteudo,
          status: a.status || 'ok',
          ...(a.aviso ? { aviso: a.aviso } : {}),
          ...(a.erro ? { erro: a.erro } : {}),
        }
  );

  const existentes = new Set(sessao.arquivos.keys());
  const nasCamadas = new Set();
  const camadas = (Array.isArray(sessao.base.camadas) ? sessao.base.camadas : [])
    .map((camada) => {
      const lista = (Array.isArray(camada?.arquivos) ? camada.arquivos : []).filter((c) => existentes.has(c));
      lista.forEach((c) => nasCamadas.add(c));
      return { nome: camada?.nome || 'Camada', arquivos: lista };
    })
    .filter((camada) => camada.arquivos.length > 0);
  const novos = [...existentes].filter((c) => !nasCamadas.has(c));
  if (novos.length > 0) camadas.push({ nome: NOME_CAMADA_NOVOS, arquivos: novos });

  return {
    ...sessao.base,
    formato: 'codigo',
    camadas,
    arquivos,
    repositorio: null,
    // O gasto da geração original não vale para esta versão.
    uso_ia: null,
    origem: {
      tipo: 'refatoracao',
      documento_base_id: sessao.documentoId,
      mudancas: sessao.mudancas.map((m) => ({
        titulo: m.titulo,
        descricao: m.descricao,
        origem: m.origem,
        arquivos: m.arquivos.map((a) => ({ caminho: a.caminho, acao: a.acao })),
      })),
      regras_alteradas: sessao.regrasAlteradas || [],
    },
    gerado_em: new Date().toISOString(),
  };
}

async function salvarVersao(sessao, conteudo) {
  const problema = validarConteudoDocumento(conteudo);
  if (problema) {
    throw new ErroRefatoracao(`A versão refatorada não passou na validação: ${problema}`, { codigo: 'conteudo_invalido' });
  }
  const n = sessao.mudancas.length;
  const resultado = await pool.query(
    `INSERT INTO documentos (projeto_id, nome_do_arquivo, arquivo_url, tipo, descricao, data_criacao, conteudo_json)
     VALUES ($1, $2, $3, $4, $5, NOW(), $6)
     RETURNING id, projeto_id, tipo, nome_do_arquivo, descricao, arquivo_url, data_criacao`,
    [
      sessao.projetoId,
      (conteudo.titulo || 'Código-Fonte').slice(0, 255),
      ARQUIVO_URL_PENDENTE,
      TIPO_CODIGO_FONTE,
      `Código-fonte refatorado (${n} ${n === 1 ? 'mudança' : 'mudanças'}) a partir da versão ${sessao.documentoId}. Revise antes de usar.`,
      JSON.stringify(conteudo),
    ]
  );
  const linha = resultado.rows[0];
  return { ...linha, id: Number(linha.id), projeto_id: Number(linha.projeto_id) };
}

function mensagemDeErro(erro) {
  if (erro instanceof GithubError || erro instanceof ErroRefatoracao) return erro.message;
  console.error('Falha ao enviar os commits da refatoração:', erro?.message || erro);
  return 'Não foi possível enviar os commits ao GitHub. Use "Publicar no GitHub" para tentar de novo.';
}

// Os commits, em ordem. Remoção de arquivo que nunca chegou ao repositório
// (ex.: falhou na geração) é ignorada; commit que fica vazio é pulado.
function montarCommits(sessao) {
  const noRepositorio = new Set(
    (sessao.arquivosBase || []).filter((a) => a.status !== 'falhou').map((a) => a.caminho)
  );
  const commits = [];
  for (const mudanca of sessao.mudancas) {
    const arquivos = [];
    for (const a of mudanca.arquivos) {
      if (a.acao === 'remover') {
        if (noRepositorio.delete(a.caminho)) arquivos.push({ caminho: a.caminho, remover: true });
      } else {
        noRepositorio.add(a.caminho);
        arquivos.push({ caminho: a.caminho, conteudo: a.conteudo });
      }
    }
    if (arquivos.length > 0) commits.push({ mudanca, arquivos });
  }
  return commits;
}

async function enviarCommits(sessao, usuarioId) {
  const base = sessao.baseRepositorio;
  if (!githubConfigurado()) throw new ErroRefatoracao('A integração com o GitHub não está configurada neste servidor.');
  if (!repositorioPublicado(base)) {
    throw new ErroRefatoracao(
      'A versão base não terminou de ser publicada no GitHub. Use "Publicar no GitHub" na versão nova para enviar o código inteiro.'
    );
  }

  const conexao = await conexaoRepository.buscarTokenDaConexao(usuarioId);
  if (!conexao) throw new ErroRefatoracao('Conecte sua conta do GitHub para enviar os commits.');
  const token = conexao.accessToken;
  const { login } = await githubClient.buscarUsuarioAutenticado(token);

  const destino = destinoSalvo(base, login);
  if (!destino) {
    throw new ErroRefatoracao(
      `O repositório desta versão (${base.owner || '?'}/${base.nome || '?'}) é de outra conta do GitHub. Conecte essa conta para enviar os commits.`
    );
  }

  const mensagens = await githubClient.listarMensagensDeCommits(token, destino);
  const planejados = montarCommits(sessao);
  const versoes = proximasVersoes(mensagens, planejados.length);
  const enviados = [];

  for (let i = 0; i < planejados.length; i += 1) {
    const { mudanca, arquivos } = planejados[i];
    const { commitSha } = await githubClient.publicarArquivos(token, {
      owner: destino.owner,
      nome: destino.nome,
      branch: destino.branch,
      arquivos,
      mensagem: mensagemDoCommit(versoes[i], mudanca),
    });
    enviados.push({ versao: versoes[i], sha: commitSha, titulo: mudanca.titulo });
  }
  return { destino, enviados };
}

function repositorioDaVersaoNova(base, { commitSha }) {
  return {
    url: base.url,
    owner: base.owner,
    nome: base.nome,
    privado: base.privado !== false,
    branch: base.branch,
    ...(base.branch_url ? { branch_url: base.branch_url } : {}),
    ...(base.pages_url ? { pages_url: base.pages_url } : {}),
    commit_sha: commitSha,
    publicado_em: commitSha ? new Date().toISOString() : null,
  };
}

async function concluirSessao(sessao, { publicar, usuarioId }) {
  if (sessao.concluindo || sessao.concluida) {
    throw new ErroRefatoracao('Esta refatoração já está sendo concluída.', { status: 409, codigo: 'sessao_concluindo' });
  }
  if (sessao.pedidoAtivo) {
    throw new ErroRefatoracao('Aguarde a IA terminar o pedido em andamento antes de concluir.', {
      status: 409,
      codigo: 'pedido_em_andamento',
    });
  }
  if (sessao.mudancas.length === 0) {
    throw new ErroRefatoracao('Nenhuma mudança foi aceita ainda.', { codigo: 'sem_mudancas' });
  }

  sessao.concluindo = true;
  let documento;
  try {
    documento = await salvarVersao(sessao, montarConteudo(sessao));
  } catch (erro) {
    sessao.concluindo = false;
    throw erro;
  }
  sessao.concluida = true;

  const base = sessao.baseRepositorio;
  const github = { publicado: false, commits: [], erro: null, repositorio: null };
  if (!base || typeof base.url !== 'string' || !base.url) return { documento, github };

  if (publicar) {
    try {
      const { enviados } = await enviarCommits(sessao, usuarioId);
      github.commits = enviados;
      github.publicado = true;
    } catch (erro) {
      github.erro = mensagemDeErro(erro);
    }
  }

  // Sem todos os commits, a versão nova fica como "envio não concluído" (o botão
  // de publicar reaproveita o mesmo repositório).
  const ultimo = github.publicado && github.commits.length > 0 ? github.commits[github.commits.length - 1].sha : null;
  github.repositorio = repositorioDaVersaoNova(base, { commitSha: github.publicado ? ultimo || base.commit_sha : null });
  try {
    await gravarRepositorio(documento.id, github.repositorio, { definirUrl: true });
  } catch (erro) {
    console.error('Não foi possível registrar o repositório na versão refatorada:', erro?.message || erro);
  }
  return { documento, github };
}

module.exports = { concluirSessao, montarConteudo, montarCommits, repositorioPublicado };
