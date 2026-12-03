// Cliente mínimo da API do GitHub (só o que a integração usa), em cima do
// fetch global do Node - sem dependência nova.
//
// Regras que valem para tudo aqui:
// - O token do usuário (e o client secret) nunca entram em mensagem de erro,
//   log ou resposta. Os erros viram GithubError com texto em português e um
//   `codigo` estável, sem repetir o corpo cru devolvido pelo GitHub.
// - Toda chamada tem timeout (30s) para uma requisição travada não prender o
//   servidor.
// - globalThis.fetch é resolvido NA HORA de cada chamada, e a configuração é lida
//   de config/env a cada uso, para os testes poderem trocar os dois.

const { github } = require('../../config/env');

const API_URL = 'https://api.github.com';
const OAUTH_URL = 'https://github.com/login/oauth';
const VERSAO_API = '2022-11-28';
const USER_AGENT = 'fabrica-de-software';
const TIMEOUT_MS = 30_000;
// "workflow": publicar o .github/workflows/fabrica-ci.yml (ver workflowCi.js).
const ESCOPO_OAUTH = 'repo workflow';

class GithubError extends Error {
  // codigo: 'github_token_invalido' | 'github_sem_permissao' | 'nome_em_uso' |
  // 'github_nao_configurado' | 'github_erro'. status: HTTP devolvido pelo
  // GitHub (null quando nem houve resposta: rede/timeout).
  constructor(message, { status = null, codigo = 'github_erro' } = {}) {
    super(message);
    this.name = 'GithubError';
    this.status = status;
    this.codigo = codigo;
  }
}

function exigirConfiguracao() {
  const { clientId, clientSecret, redirectUri } = github;
  if (!clientId || !clientSecret) {
    throw new GithubError('A integração com o GitHub não está configurada neste servidor.', {
      codigo: 'github_nao_configurado',
    });
  }
  return { clientId, clientSecret, redirectUri };
}

function pausar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Segmentos de caminho (dono, repositório, branch) sempre codificados, mesmo
// já validados: defesa para nada "escapar" do caminho pretendido na URL.
const codificar = encodeURIComponent;

function caminhoDoBranch(branch) {
  if (typeof branch !== 'string' || !branch) {
    throw new Error('Branch do repositório não informado.');
  }
  // "feature/x" mantém a barra; cada trecho é codificado separadamente.
  return branch.split('/').map(codificar).join('/');
}

async function lerCorpo(resposta) {
  try {
    if (typeof resposta.text === 'function') {
      const texto = await resposta.text();
      return texto ? JSON.parse(texto) : null;
    }
    if (typeof resposta.json === 'function') return await resposta.json();
  } catch {
    // Corpo vazio ou que não é JSON: quem chama decide pelo status.
  }
  return null;
}

// Faz a requisição e devolve { status, ok, dados, resposta }. Só lança por falha
// de rede/timeout; respostas de erro HTTP voltam normalmente para quem chamou
// decidir (ex.: 404 em "o repositório existe?" não é erro).
async function enviar(url, { metodo, cabecalhos, corpo }) {
  const init = { method: metodo, headers: { ...cabecalhos }, signal: AbortSignal.timeout(TIMEOUT_MS) };
  if (corpo !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(corpo);
  }

  let resposta;
  try {
    resposta = await globalThis.fetch(url, init);
  } catch (erro) {
    const estourou = erro && (erro.name === 'TimeoutError' || erro.name === 'AbortError');
    throw new GithubError(
      estourou
        ? 'O GitHub demorou demais para responder. Tente novamente.'
        : 'Não foi possível se comunicar com o GitHub. Tente novamente.',
      { codigo: 'github_erro' }
    );
  }

  const dados = await lerCorpo(resposta);
  const status = resposta.status;
  return { status, ok: status >= 200 && status < 300, dados, resposta };
}

function chamarApi(token, metodo, caminho, corpo) {
  return enviar(`${API_URL}${caminho}`, {
    metodo,
    corpo,
    cabecalhos: cabecalhosDaApi(`Bearer ${token}`),
  });
}

function cabecalhosDaApi(autorizacao) {
  return {
    Authorization: autorizacao,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': VERSAO_API,
    'User-Agent': USER_AGENT,
  };
}

// Limite de requisições também vem como 403 (ou 429); não é falta de permissão.
function estourouLimite({ status, dados, resposta }) {
  if (status === 429) return true;
  const restantes = resposta?.headers?.get?.('x-ratelimit-remaining');
  const tentarDepoisDe = resposta?.headers?.get?.('retry-after');
  return (
    restantes === '0' ||
    (tentarDepoisDe != null && tentarDepoisDe !== '') ||
    /rate limit/i.test(String(dados?.message ?? ''))
  );
}

// Traduz uma resposta de erro do GitHub. `acao` completa a frase genérica
// ("Não foi possível <acao> no GitHub").
function traduzirErro(resultado, acao) {
  const { status } = resultado;

  if (status === 401) {
    return new GithubError('O acesso ao GitHub é inválido ou foi revogado. Conecte o GitHub novamente.', {
      status,
      codigo: 'github_token_invalido',
    });
  }

  if (status === 403 || status === 429) {
    if (estourouLimite(resultado)) {
      return new GithubError(
        'O GitHub limitou temporariamente as requisições. Aguarde alguns minutos e tente novamente.',
        { status, codigo: 'github_erro' }
      );
    }
    return new GithubError(
      'O GitHub negou a operação: a conta conectada não tem permissão. Reconecte o GitHub e autorize o acesso aos repositórios.',
      { status, codigo: 'github_sem_permissao' }
    );
  }

  if (status >= 500) {
    return new GithubError('O GitHub está indisponível no momento. Tente novamente em instantes.', {
      status,
      codigo: 'github_erro',
    });
  }

  return new GithubError(`Não foi possível ${acao} no GitHub (resposta ${status}).`, {
    status,
    codigo: 'github_erro',
  });
}

function respostaInesperada(acao, status) {
  return new GithubError(`Resposta inesperada do GitHub ao ${acao}.`, { status, codigo: 'github_erro' });
}

// ---------------------------------------------------------------- OAuth

// URL da tela de autorização do GitHub para onde o app leva o usuário.
function montarUrlAutorizacao(state) {
  const { clientId, redirectUri } = exigirConfiguracao();
  const parametros = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: ESCOPO_OAUTH,
    state,
  });
  return `${OAUTH_URL}/authorize?${parametros.toString()}`;
}

// Troca o `code` devolvido no callback pelo token do usuário. O GitHub responde
// 200 mesmo quando falha (com { error, error_description }), então o corpo é
// checado também.
async function trocarCodePorToken(code) {
  const { clientId, clientSecret, redirectUri } = exigirConfiguracao();

  const resultado = await enviar(`${OAUTH_URL}/access_token`, {
    metodo: 'POST',
    cabecalhos: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    corpo: { client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri },
  });

  const { dados } = resultado;
  if (!resultado.ok) {
    throw new GithubError('Não foi possível concluir a autorização no GitHub.', {
      status: resultado.status,
      codigo: 'github_erro',
    });
  }
  if (!dados || dados.error || typeof dados.access_token !== 'string' || !dados.access_token) {
    throw new GithubError('O GitHub recusou o código de autorização. Conecte novamente.', {
      status: resultado.status,
      codigo: 'github_erro',
    });
  }

  return { accessToken: dados.access_token, scope: typeof dados.scope === 'string' ? dados.scope : '' };
}

// Quem é o dono do token. É também a verificação de que o token ainda vale.
async function buscarUsuarioAutenticado(token) {
  const resultado = await chamarApi(token, 'GET', '/user');
  if (!resultado.ok) throw traduzirErro(resultado, 'consultar a conta');

  const { id, login } = resultado.dados || {};
  if (!Number.isInteger(id) || typeof login !== 'string' || !login) {
    throw respostaInesperada('consultar a conta', resultado.status);
  }
  return { id, login };
}

// Revoga a autorização do app para o usuário (o token deixa de valer no GitHub).
// Best-effort: serve para limpar o lado do GitHub ao desconectar, então qualquer
// falha (sem config, rede, GitHub fora do ar) é engolida - NUNCA lança. Devolve
// true só se o GitHub confirmou a revogação.
async function revogarAutorizacao(token) {
  try {
    const { clientId, clientSecret } = github;
    if (!clientId || !clientSecret || !token) return false;

    const basico = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const resultado = await enviar(`${API_URL}/applications/${codificar(clientId)}/grant`, {
      metodo: 'DELETE',
      cabecalhos: cabecalhosDaApi(`Basic ${basico}`),
      corpo: { access_token: token },
    });
    return resultado.status === 204;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------- Repositórios

async function repositorioExiste(token, owner, nome) {
  const resultado = await chamarApi(token, 'GET', `/repos/${codificar(owner)}/${codificar(nome)}`);
  if (resultado.ok) return true;
  if (resultado.status === 404) return false;
  throw traduzirErro(resultado, 'consultar o repositório');
}

// Dados de um repositório existente, ou null se não existe / não é visível
// para o token. `podeEscrever` vem das permissões do próprio usuário nele.
async function buscarRepositorio(token, owner, nome) {
  const resultado = await chamarApi(token, 'GET', `/repos/${codificar(owner)}/${codificar(nome)}`);
  if (resultado.status === 404) return null;
  if (!resultado.ok) throw traduzirErro(resultado, 'consultar o repositório');

  const dados = resultado.dados || {};
  if (!dados.name || !dados.owner?.login || !dados.html_url) {
    throw respostaInesperada('consultar o repositório', resultado.status);
  }
  return {
    owner: dados.owner.login,
    nome: dados.name,
    url: dados.html_url,
    privado: Boolean(dados.private),
    branchPadrao: dados.default_branch || 'main',
    vazio: dados.size === 0,
    podeEscrever: Boolean(dados.permissions?.push || dados.permissions?.admin),
  };
}

// Repositórios da conta conectada em que ela pode escrever (os 100 mais
// recentes), para a tela escolher onde o código vai ficar.
async function listarRepositorios(token) {
  const resultado = await chamarApi(
    token,
    'GET',
    '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member'
  );
  if (!resultado.ok) throw traduzirErro(resultado, 'listar os repositórios');
  if (!Array.isArray(resultado.dados)) throw respostaInesperada('listar os repositórios', resultado.status);

  return resultado.dados
    .filter((r) => r && r.name && r.owner?.login && (r.permissions?.push || r.permissions?.admin))
    .map((r) => ({
      owner: r.owner.login,
      nome: r.name,
      nome_completo: `${r.owner.login}/${r.name}`,
      url: r.html_url,
      privado: Boolean(r.private),
      branch_padrao: r.default_branch || 'main',
      atualizado_em: r.updated_at || null,
    }));
}

// Mensagens dos commits mais recentes de um branch (do mais novo para o mais
// antigo). A refatoração lê os títulos "vX.Y.Z" para numerar os próximos.
async function listarMensagensDeCommits(token, { owner, nome, branch, limite = 30 }) {
  const consulta = `sha=${encodeURIComponent(branch)}&per_page=${Math.min(Math.max(limite, 1), 100)}`;
  const resultado = await chamarApi(token, 'GET', `/repos/${codificar(owner)}/${codificar(nome)}/commits?${consulta}`);
  // Branch sem commits (repositório vazio) responde 409.
  if (resultado.status === 409) return [];
  if (!resultado.ok) throw traduzirErro(resultado, 'ler o histórico de commits');
  if (!Array.isArray(resultado.dados)) throw respostaInesperada('ler o histórico de commits', resultado.status);
  return resultado.dados.map((c) => (typeof c?.commit?.message === 'string' ? c.commit.message : ''));
}

// Cria `novoBranch` a partir do HEAD de `aPartirDe` (usado para publicar num
// repositório que já existe sem mexer no branch principal dele).
async function criarBranch(token, { owner, nome, novoBranch, aPartirDe }, opcoes = {}) {
  const espera = {
    tentativas: opcoes.tentativas ?? 3,
    atrasoBaseMs: opcoes.atrasoBaseMs ?? 300,
    atrasoMaxMs: opcoes.atrasoMaxMs ?? 3000,
    esperar: opcoes.esperar ?? pausar,
  };
  const base = `/repos/${codificar(owner)}/${codificar(nome)}`;
  caminhoDoBranch(novoBranch); // valida

  const shaBase = await lerHeadDoBranch(token, base, aPartirDe, espera);
  const resultado = await chamarApi(token, 'POST', `${base}/git/refs`, {
    ref: `refs/heads/${novoBranch}`,
    sha: shaBase,
  });
  if (!resultado.ok) throw traduzirErro(resultado, 'criar o branch');
  return { branch: novoBranch, shaBase };
}

function erroDeNomeDoRepositorio(dados) {
  const erros = Array.isArray(dados?.errors) ? dados.errors : [];
  return erros.some(
    (erro) => erro && (erro.field === 'name' || /already exists/i.test(String(erro.message ?? '')))
  );
}

// Cria o repositório NOVO na conta do usuário. `auto_init: true` já cria o
// commit inicial (README): a API de Git Data responde 409 em repositório vazio,
// então sem ele não conseguiríamos criar o nosso commit em cima.
async function criarRepositorio(token, { nome, descricao, privado }) {
  const corpo = { name: nome, private: Boolean(privado), auto_init: true };
  if (descricao) corpo.description = descricao;

  const resultado = await chamarApi(token, 'POST', '/user/repos', corpo);

  if (!resultado.ok) {
    if (resultado.status === 422 && erroDeNomeDoRepositorio(resultado.dados)) {
      throw new GithubError(
        'Já existe um repositório com esse nome na sua conta do GitHub (ou o nome foi recusado). Escolha outro nome.',
        { status: 422, codigo: 'nome_em_uso' }
      );
    }
    throw traduzirErro(resultado, 'criar o repositório');
  }

  const dados = resultado.dados || {};
  if (!dados.name || !dados.html_url || !dados.owner?.login) {
    throw respostaInesperada('criar o repositório', resultado.status);
  }

  return {
    owner: dados.owner.login,
    nome: dados.name,
    url: dados.html_url,
    privado: Boolean(dados.private),
    branch: dados.default_branch || 'main',
  };
}

// Liga (ou reaponta) o GitHub Pages do repositório. Devolve { url } do site.
// - modo 'branch' (padrão): serve `pasta` ('/' ou '/docs') do `branch`;
// - modo 'workflow': o site vem de um workflow do Actions (deploy-pages).
// Já ligado (409) => só troca a origem. 422/400 é o GitHub recusando o Pages
// ali (ex.: repositório privado num plano sem Pages, Pages desligado pela
// organização): vira 'pages_indisponivel'.
async function ativarPages(token, { owner, nome, branch, pasta, modo = 'branch' }) {
  const base = `/repos/${codificar(owner)}/${codificar(nome)}/pages`;
  const corpo =
    modo === 'workflow' ? { build_type: 'workflow' } : { build_type: 'legacy', source: { branch, path: pasta } };
  const urlPadrao = `https://${owner.toLowerCase()}.github.io/${nome}/`;

  const criado = await chamarApi(token, 'POST', base, corpo);
  if (criado.ok) return { url: criado.dados?.html_url || urlPadrao };

  if (criado.status === 409) {
    const atualizado = await chamarApi(token, 'PUT', base, corpo);
    if (!atualizado.ok) throw erroDoPages(atualizado);
    const lido = await chamarApi(token, 'GET', base);
    return { url: (lido.ok && lido.dados?.html_url) || urlPadrao };
  }
  throw erroDoPages(criado);
}

function erroDoPages(resultado) {
  if (resultado.status === 422 || resultado.status === 400) {
    return new GithubError('O GitHub não permitiu ligar o Pages neste repositório.', {
      status: resultado.status,
      codigo: 'pages_indisponivel',
    });
  }
  return traduzirErro(resultado, 'ligar o GitHub Pages');
}

// Lê o commit atual (HEAD) do branch. Repositório recém-criado pode responder
// 404/409 por alguns instantes até o commit inicial do auto_init aparecer, então
// tenta de novo com espera crescente; qualquer outro erro sai na hora.
async function lerHeadDoBranch(token, base, branch, { tentativas, atrasoBaseMs, atrasoMaxMs, esperar }) {
  for (let tentativa = 1; ; tentativa += 1) {
    const resultado = await chamarApi(token, 'GET', `${base}/git/ref/heads/${caminhoDoBranch(branch)}`);

    if (resultado.ok) {
      const sha = resultado.dados?.object?.sha;
      if (!sha) throw respostaInesperada('ler o branch do repositório', resultado.status);
      return sha;
    }

    const provisorio = resultado.status === 404 || resultado.status === 409;
    if (!provisorio) throw traduzirErro(resultado, 'ler o branch do repositório');
    if (tentativa >= tentativas) {
      throw new GithubError('O repositório ainda não ficou pronto no GitHub. Tente novamente em instantes.', {
        status: resultado.status,
        codigo: 'github_erro',
      });
    }

    await esperar(Math.min(atrasoBaseMs * 2 ** (tentativa - 1), atrasoMaxMs));
  }
}

// Publica os arquivos num ÚNICO commit por cima do branch (Git Data API):
// lê o HEAD -> árvore base -> nova árvore (conteúdo inline) -> commit -> move o
// branch. Serve tanto para o repositório recém-criado quanto para republicar num
// existente: só adiciona/atualiza arquivos, nunca remove os que já estão lá.
//
// opcoes (para testes não esperarem de verdade): tentativas, atrasoBaseMs,
// atrasoMaxMs, esperar(ms).
async function publicarArquivos(token, { owner, nome, branch, arquivos, mensagem }, opcoes = {}) {
  if (!Array.isArray(arquivos) || arquivos.length === 0) {
    throw new Error('Nenhum arquivo para publicar.');
  }

  const espera = {
    tentativas: opcoes.tentativas ?? 8,
    atrasoBaseMs: opcoes.atrasoBaseMs ?? 300,
    atrasoMaxMs: opcoes.atrasoMaxMs ?? 3000,
    esperar: opcoes.esperar ?? pausar,
  };

  const base = `/repos/${codificar(owner)}/${codificar(nome)}`;
  const refDoBranch = caminhoDoBranch(branch);

  const headSha = await lerHeadDoBranch(token, base, branch, espera);

  const commitBase = await chamarApi(token, 'GET', `${base}/git/commits/${codificar(headSha)}`);
  if (!commitBase.ok) throw traduzirErro(commitBase, 'ler o commit atual');
  const arvoreBase = commitBase.dados?.tree?.sha;
  if (!arvoreBase) throw respostaInesperada('ler o commit atual', commitBase.status);

  const entradas = arquivos.map(({ caminho, conteudo, remover }) =>
    remover
      ? // sha null sobre a árvore base apaga o arquivo no novo commit.
        { path: caminho, mode: '100644', type: 'blob', sha: null }
      : {
          path: caminho,
          mode: '100644',
          type: 'blob',
          // O GitHub recusa conteúdo vazio na criação da árvore: arquivo vazio vira só uma quebra de linha.
          content: typeof conteudo === 'string' && conteudo !== '' ? conteudo : '\n',
        }
  );

  const arvore = await chamarApi(token, 'POST', `${base}/git/trees`, { base_tree: arvoreBase, tree: entradas });
  if (!arvore.ok) throw traduzirErro(arvore, 'montar a árvore de arquivos');
  if (!arvore.dados?.sha) throw respostaInesperada('montar a árvore de arquivos', arvore.status);

  const commit = await chamarApi(token, 'POST', `${base}/git/commits`, {
    message: mensagem,
    tree: arvore.dados.sha,
    parents: [headSha],
  });
  if (!commit.ok) throw traduzirErro(commit, 'criar o commit');
  if (!commit.dados?.sha) throw respostaInesperada('criar o commit', commit.status);

  const commitSha = commit.dados.sha;
  const ref = await chamarApi(token, 'PATCH', `${base}/git/refs/heads/${refDoBranch}`, { sha: commitSha });
  if (!ref.ok) throw traduzirErro(ref, 'atualizar o branch');

  return { commitSha };
}

module.exports = {
  GithubError,
  montarUrlAutorizacao,
  trocarCodePorToken,
  buscarUsuarioAutenticado,
  revogarAutorizacao,
  repositorioExiste,
  buscarRepositorio,
  listarRepositorios,
  criarRepositorio,
  criarBranch,
  publicarArquivos,
  listarMensagensDeCommits,
  ativarPages,
};
