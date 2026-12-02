// Integração com o GitHub: cada usuário conecta a PRÓPRIA conta (OAuth) e depois
// publica o código gerado pela IA como um repositório novo na conta dele.
//
// Regras de segurança deste controller:
// - O usuário sempre vem do JWT (req.user.id), nunca do corpo da requisição.
// - O token do GitHub nunca sai do servidor: não vai em resposta, nem em log.
// - O callback do OAuth responde só páginas HTML fixas (não reflete nenhum
//   parâmetro da URL) e é protegido pelo "state" de uso único.
// - O repositório criado nunca é apagado por aqui, mesmo se o envio falhar.

const pool = require('../../db');
const { github } = require('../../config/env');
const githubClient = require('../../service/github/githubClient');
const conexaoRepository = require('../../service/github/conexaoRepository');
const { criarState, consumirState, TTL_MS } = require('../../service/github/oauthState');
const { validarNomeRepo } = require('../../service/github/nomeRepo');
const { detectarConflitos } = require('../../service/codegen/caminhos');
const { validarConteudoDocumento } = require('../../service/documentos/validarConteudoDocumento');
const { separarArquivos, gravarRepositorio, enviarArquivosComCi } = require('../../service/github/publicacao');
const { MSG_SO_WEB, projetoEhWeb, lerPedidoDePages, ligarPages } = require('../../service/github/paginas');

const { GithubError } = githubClient;

const MAX_DESCRICAO = 350;
const DESCRICAO_PADRAO = 'Gerado pela Fábrica de Software (IA)';
const MENSAGEM_COMMIT_INICIAL = 'Código inicial gerado pela Fábrica de Software';
const MENSAGEM_COMMIT_ATUALIZACAO = 'Atualização do código gerado pela Fábrica de Software';

const MSG_NAO_CONFIGURADO = 'A integração com o GitHub não está configurada neste servidor.';
const MSG_NAO_CONECTADO = 'Conecte sua conta do GitHub antes de publicar o código.';
const MSG_TOKEN_INVALIDO = 'A conexão com o GitHub expirou ou foi revogada. Conecte sua conta novamente.';
const MSG_NOME_EM_USO = 'Já existe um repositório com esse nome na sua conta do GitHub. Escolha outro nome.';
const MSG_EM_ANDAMENTO = 'Já existe uma publicação em andamento para este documento. Aguarde a conclusão.';

// Lido a cada chamada (e não ao carregar o módulo) para refletir a configuração atual.
function githubConfigurado() {
  return Boolean(github.clientId && github.clientSecret && github.tokenEncKey);
}

// O id do usuário vem do payload do JWT (req.user, preenchido por
// authenticateToken). Responde 401 e devolve null se, por algum motivo, faltar.
function exigirUsuario(req, res) {
  const id = req.user ? req.user.id : undefined;
  if (id === undefined || id === null || id === '') {
    res.status(401).json({ message: 'Usuário não identificado.' });
    return null;
  }
  return id;
}

// Texto seguro para log: só o código/status do erro do GitHub ou a mensagem de
// um erro nosso. Nunca o corpo da resposta, o token ou o code.
function descreverErro(erro) {
  if (erro instanceof GithubError) {
    return `${erro.codigo} (HTTP ${erro.status ?? 'sem resposta'})`;
  }
  return erro && erro.message ? erro.message : 'erro desconhecido';
}

// ------------------------------------------------------------------ status

exports.status = async (req, res) => {
  const usuarioId = exigirUsuario(req, res);
  if (usuarioId === null) return;

  try {
    // Só lê o banco: não chama o GitHub (seria uma ida à rede a cada abertura da tela).
    if (!githubConfigurado()) {
      return res.json({ configurado: false, conectado: false, login: null });
    }

    const conexao = await conexaoRepository.buscarResumoConexao(usuarioId);
    return res.json({
      configurado: true,
      conectado: Boolean(conexao),
      login: conexao ? conexao.login : null,
    });
  } catch (error) {
    console.error('Erro ao consultar a conexão com o GitHub:', descreverErro(error));
    return res.status(500).json({ message: 'Não foi possível consultar a conexão com o GitHub.' });
  }
};

// ------------------------------------------------------------ OAuth: início

exports.iniciarOAuth = (req, res) => {
  const usuarioId = exigirUsuario(req, res);
  if (usuarioId === null) return;

  if (!githubConfigurado()) {
    return res.status(503).json({ codigo: 'github_nao_configurado', message: MSG_NAO_CONFIGURADO });
  }

  try {
    const state = criarState(usuarioId);
    const url = githubClient.montarUrlAutorizacao(state);
    // A URL carrega um state de uso único: não deve ficar em cache.
    res.set('Cache-Control', 'no-store');
    return res.json({ url, expiraEmSegundos: TTL_MS / 1000 });
  } catch (error) {
    console.error('Erro ao iniciar a conexão com o GitHub:', descreverErro(error));
    return res.status(500).json({ message: 'Não foi possível iniciar a conexão com o GitHub.' });
  }
};

// --------------------------------------------------------- OAuth: callback

// Páginas fixas: o callback é aberto no navegador (vindo do GitHub) e NUNCA
// reflete parâmetros da URL na resposta, então não há como injetar conteúdo.
function montarPagina(mensagem) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Fábrica de Software</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #f6f8fa; color: #1f2328; }
  main { max-width: 28rem; margin: 1rem; padding: 2rem; text-align: center; background: #ffffff; border: 1px solid #d0d7de; border-radius: 12px; }
  h1 { font-size: 1rem; font-weight: 600; margin: 0 0 0.75rem; color: #57606a; }
  p { font-size: 1.1rem; line-height: 1.5; margin: 0; }
  @media (prefers-color-scheme: dark) {
    body { background: #0d1117; color: #e6edf3; }
    main { background: #161b22; border-color: #30363d; }
    h1 { color: #8b949e; }
  }
</style>
</head>
<body>
<main>
<h1>Fábrica de Software</h1>
<p>${mensagem}</p>
</main>
</body>
</html>
`;
}

const PAGINA_SUCESSO = montarPagina('GitHub conectado! Você já pode fechar esta aba e voltar para o app.');
const PAGINA_FALHA = montarPagina('Não foi possível conectar o GitHub. Volte ao app e tente novamente.');

const CABECALHOS_PAGINA = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

function responderPagina(res, status, html) {
  return res.status(status).set(CABECALHOS_PAGINA).send(html);
}

// Rota SEM authenticateToken: quem chama é o navegador, redirecionado pelo
// GitHub. A proteção é o state (uso único, 10 min) criado em /oauth/iniciar e
// preso ao usuário autenticado naquela hora.
exports.callbackOAuth = async (req, res) => {
  const { code, state, error } = req.query || {};

  // Uso único: o state é consumido SEMPRE, qualquer que seja o resultado.
  const usuarioId = consumirState(state);

  if (!githubConfigurado()) return responderPagina(res, 503, PAGINA_FALHA);
  if (usuarioId === null) return responderPagina(res, 400, PAGINA_FALHA);
  // "error" é o que o GitHub manda quando a pessoa nega o acesso (access_denied).
  if (error || typeof code !== 'string' || !code || code.length > 200) {
    return responderPagina(res, 400, PAGINA_FALHA);
  }

  try {
    const { accessToken, scope } = await githubClient.trocarCodePorToken(code);
    const conta = await githubClient.buscarUsuarioAutenticado(accessToken);
    await conexaoRepository.salvarConexao(usuarioId, {
      githubUserId: conta.id,
      login: conta.login,
      accessToken,
      scope,
    });
    return responderPagina(res, 200, PAGINA_SUCESSO);
  } catch (erro) {
    console.error('Falha ao concluir a conexão com o GitHub:', descreverErro(erro));
    return responderPagina(res, 400, PAGINA_FALHA);
  }
};

// -------------------------------------------------------------- desconectar

// Idempotente: sem conexão também responde 200.
exports.desconectar = async (req, res) => {
  const usuarioId = exigirUsuario(req, res);
  if (usuarioId === null) return;

  try {
    const conexao = await conexaoRepository.buscarTokenDaConexao(usuarioId);
    // Revogar no GitHub é best-effort (nunca lança): o que importa é esquecer o token aqui.
    if (conexao) await githubClient.revogarAutorizacao(conexao.accessToken);
    await conexaoRepository.removerConexao(usuarioId);
    return res.json({ message: 'GitHub desconectado.' });
  } catch (error) {
    console.error('Erro ao desconectar o GitHub:', descreverErro(error));
    return res.status(500).json({ message: 'Não foi possível desconectar o GitHub.' });
  }
};

// ------------------------------------------------------- repositórios

// GET /api/github/repositorios - repositórios da conta conectada em que ela
// pode escrever, para a tela "Gerar Código com IA" escolher onde salvar.
exports.listarRepositorios = async (req, res) => {
  const usuarioId = exigirUsuario(req, res);
  if (usuarioId === null) return;

  if (!githubConfigurado()) {
    return res.status(503).json({ codigo: 'github_nao_configurado', message: MSG_NAO_CONFIGURADO });
  }

  try {
    const conexao = await conexaoRepository.buscarTokenDaConexao(usuarioId);
    if (!conexao) {
      return res.status(412).json({ codigo: 'github_nao_conectado', message: MSG_NAO_CONECTADO });
    }
    const repositorios = await githubClient.listarRepositorios(conexao.accessToken);
    return res.json({ login: conexao.login || null, repositorios });
  } catch (erro) {
    console.error('Erro ao listar os repositórios do GitHub:', descreverErro(erro));
    if (erro instanceof GithubError && erro.codigo === 'github_token_invalido') {
      await removerConexaoSemFalhar(usuarioId);
      return res.status(412).json({ codigo: 'github_token_invalido', message: MSG_TOKEN_INVALIDO });
    }
    if (erro instanceof GithubError) return res.status(502).json({ codigo: erro.codigo, message: erro.message });
    return res.status(500).json({ message: 'Não foi possível listar os repositórios do GitHub.' });
  }
};

// ----------------------------------------------------- publicar no GitHub

// Documentos com publicação em andamento (id normalizado como texto): a segunda
// chamada simultânea (duplo clique) é recusada em vez de criar dois repositórios.
// Em memória, como o state do OAuth.
const publicacoesEmAndamento = new Set();

function normalizarIdDocumento(valor) {
  // Só dígitos (cabe em bigint). "007" e "7" viram a mesma chave de trava.
  return typeof valor === 'string' && /^\d{1,18}$/.test(valor) ? BigInt(valor).toString() : null;
}

function validarCorpoPublicacao(corpo) {
  const dados = corpo === undefined || corpo === null ? {} : corpo;
  if (typeof dados !== 'object' || Array.isArray(dados)) {
    return { erro: 'O corpo da requisição deve ser um objeto JSON.' };
  }

  const nome = validarNomeRepo(dados.nomeRepo);
  if (!nome.ok) return { erro: `Nome do repositório inválido: ${nome.motivo}.` };

  let privado = true;
  if (dados.privado !== undefined && dados.privado !== null) {
    if (typeof dados.privado !== 'boolean') {
      return { erro: 'O campo "privado" deve ser verdadeiro ou falso.' };
    }
    privado = dados.privado;
  }

  let descricao = DESCRICAO_PADRAO;
  if (dados.descricao !== undefined && dados.descricao !== null) {
    if (typeof dados.descricao !== 'string') {
      return { erro: 'A descrição do repositório deve ser um texto.' };
    }
    // A descrição do GitHub é de uma linha só: quebras viram espaço.
    const limpa = dados.descricao.replace(/\s+/g, ' ').trim();
    if (limpa.length > MAX_DESCRICAO) {
      return { erro: `A descrição do repositório pode ter no máximo ${MAX_DESCRICAO} caracteres.` };
    }
    if (limpa) descricao = limpa;
  }

  const pedidoPages = lerPedidoDePages(dados.pages);
  if (pedidoPages.erro) return { erro: pedidoPages.erro };

  return { nomeRepo: nome.nome, privado, descricao, pages: pedidoPages.pages };
}

function branchValido(branch) {
  return (
    typeof branch === 'string' &&
    /^[A-Za-z0-9._/-]{1,255}$/.test(branch) &&
    !branch.includes('..') &&
    !branch.includes('//') &&
    !branch.startsWith('/') &&
    !branch.endsWith('/')
  );
}

// O repositório já salvo no documento só é reaproveitado se for da MESMA conta
// do GitHub conectada agora e tiver dados utilizáveis (o JSON pode ter sido
// editado à mão). Devolve o destino ou null.
function destinoSalvo(salvo, login) {
  if (!salvo || typeof salvo !== 'object' || Array.isArray(salvo)) return null;

  const { owner, nome, branch } = salvo;
  if (typeof owner !== 'string' || owner.toLowerCase() !== login.toLowerCase()) return null;
  if (!validarNomeRepo(nome).ok || !branchValido(branch)) return null;

  return {
    owner,
    nome,
    branch,
    url: `https://github.com/${owner}/${nome}`,
    // Visibilidade não é checada de novo; na dúvida, mostra como privado.
    privado: salvo.privado !== false,
    commit_sha: typeof salvo.commit_sha === 'string' && salvo.commit_sha ? salvo.commit_sha : null,
  };
}

async function removerConexaoSemFalhar(usuarioId) {
  try {
    await conexaoRepository.removerConexao(usuarioId);
  } catch (erro) {
    console.error('Não foi possível remover a conexão inválida do GitHub:', descreverErro(erro));
  }
}

// Traduz a falha de uma publicação em resposta HTTP.
// - Antes de o repositório existir no GitHub: token inválido vira 412 (e a
//   conexão salva é removida), nome em uso vira 409 e o resto 502.
// - Depois (repositório criado agora ou reaproveitado): sempre 502 com a URL do
//   repositório, que NUNCA é apagado - a pessoa pode tentar de novo.
async function responderFalhaDePublicacao(res, erro, { usuarioId, documentoId, repositorioUrl, criadoAgora }) {
  console.error(`Falha ao publicar o documento ${documentoId} no GitHub:`, descreverErro(erro));

  if (!(erro instanceof GithubError)) {
    const corpo = { message: 'Erro interno ao publicar o código no GitHub.' };
    if (repositorioUrl) corpo.repositorio_url = repositorioUrl;
    return res.status(500).json(corpo);
  }

  if (repositorioUrl) {
    const prefixo = criadoAgora
      ? 'O repositório foi criado no GitHub, mas o envio dos arquivos não foi concluído.'
      : 'Não foi possível enviar as alterações para o repositório no GitHub.';
    return res.status(502).json({
      codigo: 'github_erro',
      message: `${prefixo} ${erro.message} Tente publicar novamente.`,
      repositorio_url: repositorioUrl,
    });
  }

  if (erro.codigo === 'github_token_invalido') {
    await removerConexaoSemFalhar(usuarioId);
    return res.status(412).json({ codigo: 'github_token_invalido', message: MSG_TOKEN_INVALIDO });
  }
  if (erro.codigo === 'nome_em_uso') {
    return res.status(409).json({ codigo: 'nome_em_uso', message: MSG_NOME_EM_USO });
  }
  return res.status(502).json({ codigo: erro.codigo, message: erro.message });
}

// POST /api/documentos/:id/publicar-github  { nomeRepo, privado?, descricao?, pages? }
// `pages: true` liga o GitHub Pages depois do envio (só projeto do tipo Web).
exports.publicarDocumento = async (req, res) => {
  const usuarioId = exigirUsuario(req, res);
  if (usuarioId === null) return;

  if (!githubConfigurado()) {
    return res.status(503).json({ codigo: 'github_nao_configurado', message: MSG_NAO_CONFIGURADO });
  }

  const corpo = validarCorpoPublicacao(req.body);
  if (corpo.erro) return res.status(400).json({ message: corpo.erro });

  const documentoId = normalizarIdDocumento(req.params.id);
  if (!documentoId) return res.status(404).json({ message: 'Documento não encontrado.' });

  if (publicacoesEmAndamento.has(documentoId)) {
    return res.status(409).json({ codigo: 'publicacao_em_andamento', message: MSG_EM_ANDAMENTO });
  }
  publicacoesEmAndamento.add(documentoId);

  // Preenchida assim que o repositório existe no GitHub: daí em diante qualquer
  // falha precisa informar a URL dele.
  let repositorioUrl = null;
  let criadoAgora = false;

  try {
    const resultado = await pool.query(
      `SELECT d.id, d.tipo, d.arquivo_url, d.conteudo_json, p.tipo AS projeto_tipo
       FROM documentos d LEFT JOIN projetos p ON p.id = d.projeto_id
       WHERE d.id = $1`,
      [documentoId]
    );
    const documento = resultado.rows[0];
    if (!documento) return res.status(404).json({ message: 'Documento não encontrado.' });

    if (corpo.pages && !projetoEhWeb(documento.projeto_tipo)) {
      return res.status(400).json({ codigo: 'pages_so_web', message: MSG_SO_WEB });
    }

    const conteudo = documento.conteudo_json;
    if (!conteudo || typeof conteudo !== 'object' || conteudo.formato !== 'codigo') {
      return res.status(400).json({
        message: 'Só é possível publicar no GitHub documentos de código-fonte gerados pela IA.',
      });
    }

    const problema = validarConteudoDocumento(conteudo);
    if (problema) {
      return res.status(400).json({ message: `Conteúdo do documento inválido: ${problema}` });
    }

    const { publicaveis, ignorados } = separarArquivos(conteudo.arquivos);
    if (publicaveis.length === 0) {
      return res.status(400).json({
        message: 'Nenhum arquivo deste documento pode ser publicado (todos falharam na geração).',
        ignorados,
      });
    }
    const conflitos = detectarConflitos(publicaveis.map((arquivo) => arquivo.caminho));
    if (conflitos.length > 0) {
      return res.status(400).json({ message: `Conteúdo do documento inválido: ${conflitos[0]}` });
    }

    // Conexão do usuário AUTENTICADO (nunca de outro).
    const conexao = await conexaoRepository.buscarTokenDaConexao(usuarioId);
    if (!conexao) {
      return res.status(412).json({ codigo: 'github_nao_conectado', message: MSG_NAO_CONECTADO });
    }
    const token = conexao.accessToken;

    // Confirma que o token ainda vale (401 => conexão removida, em
    // responderFalhaDePublicacao) e pega o login ATUAL da conta.
    const { login } = await githubClient.buscarUsuarioAutenticado(token);

    // Já publicado antes? Se o repositório salvo é da mesma conta e ainda existe,
    // o novo código vai como mais um commit nele (o nome do corpo é ignorado).
    let destino = destinoSalvo(conteudo.repositorio, login);
    if (destino && !(await githubClient.repositorioExiste(token, destino.owner, destino.nome))) {
      destino = null; // o repositório sumiu: vale como primeira publicação
    }

    let mensagemCommit = MENSAGEM_COMMIT_INICIAL;
    if (destino) {
      repositorioUrl = destino.url;
      if (destino.commit_sha) mensagemCommit = MENSAGEM_COMMIT_ATUALIZACAO;
    } else {
      if (await githubClient.repositorioExiste(token, login, corpo.nomeRepo)) {
        return res.status(409).json({ codigo: 'nome_em_uso', message: MSG_NOME_EM_USO });
      }

      const criado = await githubClient.criarRepositorio(token, {
        nome: corpo.nomeRepo,
        descricao: corpo.descricao,
        privado: corpo.privado,
      });
      criadoAgora = true;
      destino = {
        owner: criado.owner,
        nome: criado.nome,
        url: criado.url,
        privado: criado.privado,
        branch: criado.branch,
        commit_sha: null,
      };
      repositorioUrl = destino.url;

      // Registra já o repositório criado (ainda sem commit nosso). Se o envio dos
      // arquivos falhar, a próxima tentativa o reaproveita em vez de bater em
      // "nome em uso". Best-effort: se este registro falhar, o envio segue.
      try {
        await gravarRepositorio(
          documentoId,
          { ...destino, publicado_em: null },
          { definirUrl: false }
        );
      } catch (erro) {
        console.error(`Não foi possível registrar o repositório criado (documento ${documentoId}):`, descreverErro(erro));
      }
    }

    const { commitSha, ci } = await enviarArquivosComCi(token, {
      owner: destino.owner,
      nome: destino.nome,
      branch: destino.branch,
      publicaveis,
      mensagem: mensagemCommit,
      scope: conexao.scope,
    });

    // Depois do envio (o Pages precisa do index.html já no branch). Uma falha
    // aqui não desfaz a publicação: vai explicada em `pages`.
    const pages = corpo.pages
      ? await ligarPages(token, {
          owner: destino.owner,
          nome: destino.nome,
          branch: destino.branch,
          privado: destino.privado,
          arquivos: publicaveis,
        })
      : undefined;

    // Pages já ligado numa publicação anterior continua valendo.
    const pagesUrl = pages?.ativado
      ? pages.url
      : typeof conteudo.repositorio?.pages_url === 'string' && destinoSalvo(conteudo.repositorio, login)
        ? conteudo.repositorio.pages_url
        : null;

    const repositorio = {
      url: destino.url,
      owner: destino.owner,
      nome: destino.nome,
      privado: destino.privado,
      branch: destino.branch,
      ...(pagesUrl ? { pages_url: pagesUrl } : {}),
      commit_sha: commitSha,
      publicado_em: new Date().toISOString(),
    };

    try {
      await gravarRepositorio(documentoId, repositorio, { definirUrl: true });
    } catch (erro) {
      console.error(`Não foi possível registrar a publicação (documento ${documentoId}):`, descreverErro(erro));
      return res.status(500).json({
        message:
          'O código foi enviado ao GitHub, mas não foi possível registrar o repositório no sistema. Tente publicar novamente.',
        repositorio_url: repositorio.url,
      });
    }

    return res.json({ repositorio, publicados: publicaveis.length, ignorados, ci, ...(pages ? { pages } : {}) });
  } catch (erro) {
    // await: o retorno só acontece depois de responder, para a trava não soltar antes.
    return await responderFalhaDePublicacao(res, erro, { usuarioId, documentoId, repositorioUrl, criadoAgora });
  } finally {
    publicacoesEmAndamento.delete(documentoId);
  }
};
