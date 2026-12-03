// Publicação do código gerado no GitHub do USUÁRIO, compartilhada por:
// - POST /api/ai/gerar-codigo com `repositorio` (o destino é escolhido ANTES
//   de gastar com a IA e o código vai para lá assim que fica pronto);
// - POST /api/documentos/:id/publicar-github (botão "Publicar no GitHub").
//
// Mesmas regras do githubController: o token do usuário nunca sai do servidor
// (não vai em resposta nem em log) e nada é apagado no GitHub.

const pool = require('../../db');
const { github } = require('../../config/env');
const githubClient = require('./githubClient');
const conexaoRepository = require('./conexaoRepository');
const { validarNomeRepo } = require('./nomeRepo');
const { validarCaminho } = require('../codegen/caminhos');
const { incluirWorkflowCi } = require('./workflowCi');
const { MSG_SEM_INTERFACE, lerPedidoDePages, prepararPages, concluirPages } = require('./paginas');

const { GithubError } = githubClient;

const MAX_DESCRICAO = 350;
const DESCRICAO_PADRAO = 'Gerado pela Fábrica de Software (IA)';
const MAX_TAMANHO_MOTIVO = 300;
const MENSAGEM_COMMIT_GERACAO = 'Código gerado pela Fábrica de Software';
const PREFIXO_BRANCH = 'fabrica-de-software/codigo-';
const DONO_VALIDO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

const MSG = {
  naoConfigurado: 'A integração com o GitHub não está configurada neste servidor.',
  naoConectado: 'Conecte sua conta do GitHub antes de escolher onde o código vai ficar.',
  tokenInvalido: 'A conexão com o GitHub expirou ou foi revogada. Conecte sua conta novamente.',
  nomeEmUso: 'Já existe um repositório com esse nome na sua conta do GitHub. Escolha outro nome ou use o repositório existente.',
};

// Erro de validação do destino, com o status HTTP que o controller deve devolver.
class DestinoInvalidoError extends Error {
  constructor(message, { status = 400, codigo = 'repositorio_invalido' } = {}) {
    super(message);
    this.name = 'DestinoInvalidoError';
    this.status = status;
    this.codigo = codigo;
  }
}

function githubConfigurado() {
  return Boolean(github.clientId && github.clientSecret && github.tokenEncKey);
}

// Texto seguro para log (nunca o corpo da resposta nem o token).
function descreverErro(erro) {
  if (erro instanceof GithubError) return `${erro.codigo} (HTTP ${erro.status ?? 'sem resposta'})`;
  return erro && erro.message ? erro.message : 'erro desconhecido';
}

// Separa o que vai para o GitHub do que fica de fora: arquivos que falharam
// na geração e caminhos inválidos (revalidados aqui, defesa em profundidade).
function separarArquivos(arquivos) {
  const publicaveis = [];
  const ignorados = [];

  for (const arquivo of arquivos) {
    if (arquivo.status === 'falhou') {
      const motivo =
        typeof arquivo.erro === 'string' && arquivo.erro.trim()
          ? arquivo.erro.trim().slice(0, MAX_TAMANHO_MOTIVO)
          : 'a geração deste arquivo falhou';
      ignorados.push({ caminho: arquivo.caminho, motivo });
      continue;
    }

    const caminho = validarCaminho(arquivo.caminho);
    if (!caminho.ok) {
      ignorados.push({ caminho: String(arquivo.caminho), motivo: `caminho inválido: ${caminho.motivo}` });
      continue;
    }

    publicaveis.push({ caminho: caminho.caminho, conteudo: arquivo.conteudo });
  }

  return { publicaveis, ignorados };
}

// Grava os dados do repositório no JSON do documento. Com `definirUrl`, troca
// também arquivo_url (o marcador "codigo-fonte://pendente") pela URL do repositório.
async function gravarRepositorio(documentoId, repositorio, { definirUrl }) {
  if (definirUrl) {
    await pool.query(
      `UPDATE documentos SET conteudo_json = jsonb_set(conteudo_json, '{repositorio}', $1::jsonb), arquivo_url = $2 WHERE id = $3`,
      [JSON.stringify(repositorio), repositorio.url, documentoId]
    );
    return;
  }

  await pool.query(
    `UPDATE documentos SET conteudo_json = jsonb_set(conteudo_json, '{repositorio}', $1::jsonb) WHERE id = $2`,
    [JSON.stringify(repositorio), documentoId]
  );
}

// Envia os arquivos num commit, com os workflows do Actions quando o token
// permite: o CI (fabrica-ci.yml) e, com `pages` pedido e um app que compila,
// o da prévia no Pages (fabrica-pages.yml; ver paginas.js). Se o GitHub recusar
// o envio COM workflows (ex.: política da organização), tenta de novo sem
// eles: o código chega ao repositório e `ci`/`pages` explicam o que ficou de
// fora. Erros de token/permissão do repositório não têm nova tentativa
// (falhariam igual).
// `pages`: { privado } quando o usuário pediu o GitHub Pages.
// Devolve { commitSha, ci, pages? }.
async function enviarArquivosComCi(token, { owner, nome, branch, publicaveis, mensagem, scope, pages = null }) {
  // Antes do envio: no modo Actions o Pages já precisa estar ligado quando o
  // push disparar o workflow.
  const planoPages = pages
    ? await prepararPages(token, { owner, nome, branch, privado: pages.privado, arquivos: publicaveis, scope })
    : null;
  const workflowPages = planoPages?.workflow ?? null;

  const { arquivos: comCi, ci } = incluirWorkflowCi(publicaveis, { scope });
  const arquivos = workflowPages
    ? [...comCi.filter((a) => a.caminho !== workflowPages.caminho), workflowPages]
    : comCi;
  const alvo = { owner, nome, branch, mensagem };

  let commitSha;
  let ciFinal = ci;
  let workflowPagesEnviado = Boolean(workflowPages);
  if (!ci.incluido && !workflowPages) {
    ({ commitSha } = await githubClient.publicarArquivos(token, { ...alvo, arquivos }));
  } else {
    try {
      ({ commitSha } = await githubClient.publicarArquivos(token, { ...alvo, arquivos }));
    } catch (erro) {
      if (!(erro instanceof GithubError) || erro.codigo === 'github_token_invalido' || erro.status === null) throw erro;
      console.warn(`O GitHub recusou o envio com os workflows do Actions (${descreverErro(erro)}); enviando sem eles.`);
      ({ commitSha } = await githubClient.publicarArquivos(token, { ...alvo, arquivos: publicaveis }));
      workflowPagesEnviado = false;
      if (ci.incluido) {
        ciFinal = {
          incluido: false,
          motivo: 'O GitHub recusou o arquivo de workflow do Actions; o código foi enviado sem o CI.',
        };
      }
    }
  }

  // Depois do envio (no modo "branch" o Pages precisa do index.html já lá).
  const resultadoPages = planoPages
    ? await concluirPages(token, planoPages, {
        owner,
        nome,
        branch,
        privado: pages.privado,
        workflowEnviado: workflowPagesEnviado,
      })
    : undefined;

  return { commitSha, ci: ciFinal, ...(resultadoPages ? { pages: resultadoPages } : {}) };
}

function nomeDoBranchNovo(agora = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${PREFIXO_BRANCH}${agora.getFullYear()}${p(agora.getMonth() + 1)}${p(agora.getDate())}-${p(agora.getHours())}${p(agora.getMinutes())}${p(agora.getSeconds())}`;
}

// Lê e valida `repositorio` do corpo da requisição (sem rede).
//   { tipo: 'novo', nome, privado?, descricao?, pages? }
//   { tipo: 'existente', nome_completo: 'dono/repositorio' }
// `pages` (GitHub Pages) só com repositório novo: num existente o código vai
// para um branch separado e ligar o Pages mexeria no site que já existe lá.
function lerPedidoDeDestino(repositorio) {
  if (typeof repositorio !== 'object' || repositorio === null || Array.isArray(repositorio)) {
    throw new DestinoInvalidoError('"repositorio" deve ser um objeto.');
  }

  const pedidoPages = lerPedidoDePages(repositorio.pages);
  if (pedidoPages.erro) throw new DestinoInvalidoError(pedidoPages.erro);
  if (pedidoPages.pages && repositorio.tipo === 'existente') {
    throw new DestinoInvalidoError(
      'O GitHub Pages só pode ser ligado ao criar um repositório novo (num repositório existente o código vai para um branch separado).',
      { codigo: 'pages_so_repositorio_novo' }
    );
  }

  if (repositorio.tipo === 'novo') {
    const nome = validarNomeRepo(repositorio.nome);
    if (!nome.ok) throw new DestinoInvalidoError(`Nome do repositório inválido: ${nome.motivo}.`);

    let privado = true;
    if (repositorio.privado !== undefined && repositorio.privado !== null) {
      if (typeof repositorio.privado !== 'boolean') {
        throw new DestinoInvalidoError('O campo "privado" deve ser verdadeiro ou falso.');
      }
      privado = repositorio.privado;
    }

    let descricao = DESCRICAO_PADRAO;
    if (repositorio.descricao !== undefined && repositorio.descricao !== null) {
      if (typeof repositorio.descricao !== 'string') {
        throw new DestinoInvalidoError('A descrição do repositório deve ser um texto.');
      }
      const limpa = repositorio.descricao.replace(/\s+/g, ' ').trim();
      if (limpa.length > MAX_DESCRICAO) {
        throw new DestinoInvalidoError(`A descrição do repositório pode ter no máximo ${MAX_DESCRICAO} caracteres.`);
      }
      if (limpa) descricao = limpa;
    }

    return { tipo: 'novo', nome: nome.nome, privado, descricao, pages: pedidoPages.pages };
  }

  if (repositorio.tipo === 'existente') {
    const partes = typeof repositorio.nome_completo === 'string' ? repositorio.nome_completo.trim().split('/') : [];
    const nome = partes.length === 2 ? validarNomeRepo(partes[1]) : { ok: false };
    if (partes.length !== 2 || !DONO_VALIDO.test(partes[0]) || !nome.ok) {
      throw new DestinoInvalidoError('Informe o repositório existente como "dono/repositorio".');
    }
    return { tipo: 'existente', owner: partes[0], nome: nome.nome };
  }

  throw new DestinoInvalidoError('"repositorio.tipo" deve ser "novo" ou "existente".');
}

async function removerConexaoSemFalhar(usuarioId) {
  try {
    await conexaoRepository.removerConexao(usuarioId);
  } catch (erro) {
    console.error('Não foi possível remover a conexão inválida do GitHub:', descreverErro(erro));
  }
}

// Valida o destino ANTES da geração começar (para não gastar com a IA e só
// descobrir no fim que o repositório não serve). Devolve o destino preparado,
// que carrega o token em memória até a publicação. Lança DestinoInvalidoError.
// `aceitaPages`: o tipo do projeto tem tela (API não pode pedir o GitHub Pages).
async function prepararDestino({ usuarioId, repositorio, aceitaPages = false }) {
  const pedido = lerPedidoDeDestino(repositorio);
  if (pedido.pages && !aceitaPages) {
    throw new DestinoInvalidoError(MSG_SEM_INTERFACE, { codigo: 'pages_sem_interface' });
  }

  if (!githubConfigurado()) {
    throw new DestinoInvalidoError(MSG.naoConfigurado, { status: 503, codigo: 'github_nao_configurado' });
  }
  if (usuarioId === undefined || usuarioId === null || usuarioId === '') {
    throw new DestinoInvalidoError('Usuário não identificado.', { status: 401, codigo: 'usuario_nao_identificado' });
  }

  const conexao = await conexaoRepository.buscarTokenDaConexao(usuarioId);
  if (!conexao) throw new DestinoInvalidoError(MSG.naoConectado, { status: 412, codigo: 'github_nao_conectado' });
  const token = conexao.accessToken;

  try {
    const { login } = await githubClient.buscarUsuarioAutenticado(token);

    if (pedido.tipo === 'novo') {
      if (await githubClient.repositorioExiste(token, login, pedido.nome)) {
        throw new DestinoInvalidoError(MSG.nomeEmUso, { status: 409, codigo: 'nome_em_uso' });
      }
      return { ...pedido, token, scope: conexao.scope ?? null, owner: login };
    }

    if (pedido.owner.toLowerCase() !== login.toLowerCase()) {
      throw new DestinoInvalidoError(
        `Por enquanto só é possível usar repositórios da sua própria conta (${login}).`,
        { status: 400, codigo: 'repositorio_de_outra_conta' }
      );
    }
    const repo = await githubClient.buscarRepositorio(token, pedido.owner, pedido.nome);
    if (!repo) {
      throw new DestinoInvalidoError('Repositório não encontrado na sua conta do GitHub.', {
        status: 404,
        codigo: 'repositorio_nao_encontrado',
      });
    }
    if (!repo.podeEscrever) {
      throw new DestinoInvalidoError('Sua conta não tem permissão de escrita nesse repositório.', {
        status: 403,
        codigo: 'github_sem_permissao',
      });
    }
    if (repo.vazio) {
      throw new DestinoInvalidoError(
        'Esse repositório está vazio (sem nenhum commit). Crie um commit inicial nele (ex.: um README) ou escolha "novo repositório".',
        { status: 400, codigo: 'repositorio_vazio' }
      );
    }

    return {
      tipo: 'existente',
      token,
      scope: conexao.scope ?? null,
      owner: repo.owner,
      nome: repo.nome,
      url: repo.url,
      privado: repo.privado,
      branchBase: repo.branchPadrao,
      branch: nomeDoBranchNovo(),
    };
  } catch (erro) {
    if (erro instanceof DestinoInvalidoError) throw erro;
    if (erro instanceof GithubError) {
      if (erro.codigo === 'github_token_invalido') {
        await removerConexaoSemFalhar(usuarioId);
        throw new DestinoInvalidoError(MSG.tokenInvalido, { status: 412, codigo: 'github_token_invalido' });
      }
      const status = erro.codigo === 'github_sem_permissao' ? 403 : 502;
      throw new DestinoInvalidoError(erro.message, { status, codigo: erro.codigo });
    }
    throw erro;
  }
}

// Resumo do destino para mostrar ao usuário (sem o token).
function resumoDoDestino(destino) {
  if (!destino) return null;
  return destino.tipo === 'novo'
    ? {
        tipo: 'novo',
        nome_completo: `${destino.owner}/${destino.nome}`,
        privado: destino.privado,
        ...(destino.pages ? { pages: true } : {}),
      }
    : { tipo: 'existente', nome_completo: `${destino.owner}/${destino.nome}`, branch: destino.branch };
}

// Publica os arquivos gerados no destino preparado e registra no documento.
// Nunca lança: devolve { ok: true, repositorio, publicados, ignorados, ci } ou
// { ok: false, message, repositorio_url? } - o código já está salvo no
// sistema de qualquer jeito, e o botão "Publicar no GitHub" serve de nova tentativa.
async function publicarCodigoGerado({ destino, documentoId, arquivos }) {
  let repositorioUrl = null;

  try {
    const { publicaveis, ignorados } = separarArquivos(arquivos);
    if (publicaveis.length === 0) {
      return { ok: false, message: 'Nenhum arquivo gerado pode ser publicado (todos falharam).' };
    }

    let alvo;
    if (destino.tipo === 'novo') {
      const criado = await githubClient.criarRepositorio(destino.token, {
        nome: destino.nome,
        descricao: destino.descricao,
        privado: destino.privado,
      });
      alvo = { owner: criado.owner, nome: criado.nome, url: criado.url, privado: criado.privado, branch: criado.branch };
      repositorioUrl = alvo.url;
      // Registra já o repositório criado: se o envio falhar, o botão
      // "Publicar no GitHub" o reaproveita em vez de bater em "nome em uso".
      try {
        await gravarRepositorio(documentoId, { ...alvo, commit_sha: null, publicado_em: null }, { definirUrl: false });
      } catch (erro) {
        console.error(`Não foi possível registrar o repositório criado (documento ${documentoId}):`, descreverErro(erro));
      }
    } else {
      repositorioUrl = destino.url;
      await githubClient.criarBranch(destino.token, {
        owner: destino.owner,
        nome: destino.nome,
        novoBranch: destino.branch,
        aPartirDe: destino.branchBase,
      });
      alvo = { owner: destino.owner, nome: destino.nome, url: destino.url, privado: destino.privado, branch: destino.branch };
    }

    const { commitSha, ci, pages } = await enviarArquivosComCi(destino.token, {
      owner: alvo.owner,
      nome: alvo.nome,
      branch: alvo.branch,
      publicaveis,
      mensagem: MENSAGEM_COMMIT_GERACAO,
      scope: destino.scope,
      pages: destino.pages ? { privado: alvo.privado } : null,
    });

    const repositorio = {
      url: alvo.url,
      owner: alvo.owner,
      nome: alvo.nome,
      privado: alvo.privado,
      branch: alvo.branch,
      ...(destino.tipo === 'existente' ? { branch_url: `${alvo.url}/tree/${alvo.branch}` } : {}),
      ...(pages?.ativado ? { pages_url: pages.url } : {}),
      commit_sha: commitSha,
      publicado_em: new Date().toISOString(),
    };
    await gravarRepositorio(documentoId, repositorio, { definirUrl: true });

    return { ok: true, repositorio, publicados: publicaveis.length, ignorados, ci, ...(pages ? { pages } : {}) };
  } catch (erro) {
    console.error(`Falha ao publicar o código gerado (documento ${documentoId}) no GitHub:`, descreverErro(erro));
    let message =
      erro instanceof GithubError ? erro.message : 'Erro interno ao publicar o código no GitHub.';
    if (erro instanceof GithubError && erro.codigo === 'nome_em_uso') message = MSG.nomeEmUso;
    return {
      ok: false,
      message: `O código foi salvo no sistema, mas não foi enviado ao GitHub: ${message} Use "Publicar no GitHub" para tentar de novo.`,
      ...(repositorioUrl ? { repositorio_url: repositorioUrl } : {}),
    };
  }
}

module.exports = {
  DestinoInvalidoError,
  githubConfigurado,
  prepararDestino,
  publicarCodigoGerado,
  resumoDoDestino,
  lerPedidoDeDestino,
  separarArquivos,
  gravarRepositorio,
  enviarArquivosComCi,
  nomeDoBranchNovo,
  PREFIXO_BRANCH,
};
