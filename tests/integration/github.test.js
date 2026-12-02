const crypto = require('crypto');

// A configuração do GitHub é lida de config/env, que lê o ambiente ao ser
// carregado (e tests/helpers/auth.js também o carrega). Por isso estas variáveis
// precisam existir ANTES de qualquer require do app ou dos helpers. Os valores
// são falsos: nenhuma chamada vai ao GitHub de verdade - o globalThis.fetch é
// trocado por um GitHub falso em memória (mais abaixo).
const CLIENT_ID = 'client-id-falso-para-testes';
const CLIENT_SECRET = 'client-secret-falso-para-testes';
const REDIRECT_URI = 'http://localhost:3000/api/github/oauth/callback';
const TOKEN_GITHUB = 'gho_token_falso_para_testes_0123456789';

process.env.GITHUB_CLIENT_ID = CLIENT_ID;
process.env.GITHUB_CLIENT_SECRET = CLIENT_SECRET;
process.env.GITHUB_OAUTH_REDIRECT_URI = REDIRECT_URI;
process.env.GITHUB_TOKEN_ENC_KEY = crypto.randomBytes(32).toString('base64');

// <banco> - tudo o que este arquivo faz direto no Postgres fica neste bloco.
const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

// usuario_github tem FK para usuarios: o id do token precisa existir na tabela.
async function criarUsuario(email) {
  const usuario = await pool.query(
    `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ($1, $2, $3, $4) RETURNING id`,
    ['Usuária Teste', email, 'senha123', 'USUARIO']
  );
  return usuario.rows[0].id;
}

async function criarProjeto(usuarioId) {
  const cliente = await pool.query(
    `INSERT INTO clientes (razao_social, cnpj, email) VALUES ($1, $2, $3) RETURNING id`,
    ['Cliente Teste LTDA', '11.111.111/0001-11', 'contato@clienteteste.com']
  );
  const projeto = await pool.query(
    `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
    ['Projeto Teste', cliente.rows[0].id, usuarioId]
  );
  return projeto.rows[0].id;
}

async function criarDocumento(projetoId, conteudo, { tipo = 'Código-Fonte', arquivoUrl = 'codigo-fonte://pendente' } = {}) {
  const documento = await pool.query(
    `INSERT INTO documentos (projeto_id, nome_do_arquivo, arquivo_url, tipo, conteudo_json)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [projetoId, 'Código-Fonte - Projeto Teste', arquivoUrl, tipo, conteudo === null ? null : JSON.stringify(conteudo)]
  );
  return documento.rows[0].id;
}

async function lerDocumento(documentoId) {
  const resultado = await pool.query('SELECT arquivo_url, conteudo_json FROM documentos WHERE id = $1', [documentoId]);
  return resultado.rows[0];
}

async function trocarConteudo(documentoId, conteudo) {
  await pool.query('UPDATE documentos SET conteudo_json = $1 WHERE id = $2', [JSON.stringify(conteudo), documentoId]);
}

async function lerConexoes() {
  const resultado = await pool.query(
    'SELECT usuario_id, github_user_id, github_login, access_token_enc, scope, conectado_em, atualizado_em FROM usuario_github ORDER BY usuario_id'
  );
  return resultado.rows;
}

async function inserirConexaoBruta(usuarioId, tokenCifrado) {
  await pool.query(
    `INSERT INTO usuario_github (usuario_id, github_user_id, github_login, access_token_enc) VALUES ($1, $2, $3, $4)`,
    [usuarioId, 4242, 'octocat', tokenCifrado]
  );
}

async function voltarConectadoEmParaOPassado(usuarioId) {
  await pool.query(
    `UPDATE usuario_github SET conectado_em = '2020-01-01T00:00:00Z' WHERE usuario_id = $1`,
    [usuarioId]
  );
}
// </banco>

const { github: configGithub } = require('../../config/env');
const conexaoRepository = require('../../service/github/conexaoRepository');
const { decifrar } = require('../../service/github/cripto');

// <github-falso> - o GitHub de mentira: só o trecho da API que a integração usa,
// com estado em memória. Toda chamada fica registrada em `chamadas`.
function criarGithubFalso() {
  const estado = {
    chamadas: [],
    // token -> conta dona dele. Apagar o token daqui equivale a revogá-lo no GitHub.
    contas: new Map([[TOKEN_GITHUB, { id: 4242, login: 'octocat' }]]),
    // 'dono/nome' (minúsculo) -> repositório
    repos: new Map(),
    // 'commit' | 'criarRepo' | 'criarRepoRace' | 'trocaCode' | 'revogacao'
    falhas: new Set(),
    // Promise que segura o GET /user até ser resolvida (teste de duplo clique).
    portao: null,
    sequencia: 0,
  };

  const json = (status, corpo) =>
    new Response(corpo === undefined ? null : JSON.stringify(corpo), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const proximo = (prefixo) => {
    estado.sequencia += 1;
    return `${prefixo}-${estado.sequencia}`;
  };

  async function fetchFalso(url, init = {}) {
    const metodo = (init.method || 'GET').toUpperCase();
    const { origin, pathname } = new URL(url);
    const corpo = init.body === undefined ? undefined : JSON.parse(init.body);
    const cabecalhos = init.headers || {};
    estado.chamadas.push({ metodo, origin, caminho: pathname, corpo, cabecalhos });

    // Troca do code por token (host github.com, sem Authorization).
    if (origin === 'https://github.com') {
      if (metodo === 'POST' && pathname === '/login/oauth/access_token') {
        if (estado.falhas.has('trocaCode')) {
          // O GitHub responde 200 mesmo quando a troca falha.
          return json(200, { error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' });
        }
        return json(200, { access_token: TOKEN_GITHUB, scope: 'repo', token_type: 'bearer' });
      }
      return json(404, { message: 'Not Found' });
    }
    if (origin !== 'https://api.github.com') return json(404, { message: 'Not Found' });

    // Revogação: Basic auth com client_id:client_secret (não é Bearer).
    if (metodo === 'DELETE' && /^\/applications\/[^/]+\/grant$/.test(pathname)) {
      if (estado.falhas.has('revogacao')) throw new TypeError('fetch failed');
      estado.contas.delete(corpo.access_token);
      return json(204);
    }

    const autorizacao = String(cabecalhos.Authorization || '');
    const conta = autorizacao.startsWith('Bearer ') ? estado.contas.get(autorizacao.slice('Bearer '.length)) : undefined;
    if (!conta) return json(401, { message: 'Bad credentials' });

    if (metodo === 'GET' && pathname === '/user') {
      if (estado.portao) await estado.portao;
      return json(200, { id: conta.id, login: conta.login, name: 'Octo Cat', email: 'octocat@exemplo.com' });
    }

    if (metodo === 'POST' && pathname === '/user/repos') {
      if (estado.falhas.has('criarRepo')) return json(500, { message: 'Server Error' });

      const chave = `${conta.login}/${corpo.name}`.toLowerCase();
      if (estado.repos.has(chave) || estado.falhas.has('criarRepoRace')) {
        return json(422, {
          message: 'Repository creation failed.',
          errors: [{ resource: 'Repository', code: 'custom', field: 'name', message: 'name already exists on this account' }],
        });
      }

      const commitInicial = proximo('commit-inicial');
      const repo = {
        owner: conta.login,
        nome: corpo.name,
        privado: corpo.private,
        descricao: corpo.description,
        autoInit: corpo.auto_init,
        branch: 'main',
        head: commitInicial,
        commitInicial,
        arvores: [],
        commits: [],
      };
      estado.repos.set(chave, repo);
      return json(201, {
        name: repo.nome,
        full_name: `${repo.owner}/${repo.nome}`,
        html_url: `https://github.com/${repo.owner}/${repo.nome}`,
        private: repo.privado,
        default_branch: repo.branch,
        owner: { login: repo.owner },
      });
    }

    const rotaDeRepo = pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (rotaDeRepo) {
      const [, dono, nome, resto = ''] = rotaDeRepo;
      const repo = estado.repos.get(`${dono}/${nome}`.toLowerCase());
      if (!repo) return json(404, { message: 'Not Found' });

      if (metodo === 'GET' && resto === '') {
        return json(200, { name: repo.nome, private: repo.privado, default_branch: repo.branch, owner: { login: repo.owner } });
      }

      const ref = resto.match(/^\/git\/refs?\/heads\/(.+)$/);
      if (ref) {
        if (decodeURIComponent(ref[1]) !== repo.branch) return json(404, { message: 'Not Found' });
        if (metodo === 'GET') return json(200, { ref: `refs/heads/${repo.branch}`, object: { sha: repo.head, type: 'commit' } });
        if (metodo === 'PATCH') {
          repo.head = corpo.sha;
          return json(200, { ref: `refs/heads/${repo.branch}`, object: { sha: repo.head, type: 'commit' } });
        }
      }

      const commitLido = resto.match(/^\/git\/commits\/([^/]+)$/);
      if (metodo === 'GET' && commitLido) {
        return json(200, { sha: commitLido[1], tree: { sha: `arvore-de-${commitLido[1]}` } });
      }

      if (metodo === 'POST' && resto === '/git/trees') {
        if (!corpo.base_tree) return json(422, { message: 'Validation Failed' });
        repo.arvores.push(corpo);
        return json(201, { sha: proximo('arvore') });
      }

      if (metodo === 'POST' && resto === '/git/commits') {
        if (estado.falhas.has('commit')) return json(500, { message: 'Server Error' });
        const commit = { sha: proximo('commit'), message: corpo.message, tree: corpo.tree, parents: corpo.parents };
        repo.commits.push(commit);
        return json(201, { sha: commit.sha });
      }
    }

    return json(404, { message: `Rota não simulada: ${metodo} ${pathname}` });
  }

  return {
    estado,
    fetch: fetchFalso,
    get chamadas() {
      return estado.chamadas;
    },
    get falhas() {
      return estado.falhas;
    },
    get repos() {
      return estado.repos;
    },
    // Chamadas feitas a uma rota (método + caminho exato).
    chamadasA(metodo, caminho) {
      return estado.chamadas.filter((c) => c.metodo === metodo && c.caminho === caminho);
    },
    repo(dono, nome) {
      return estado.repos.get(`${dono}/${nome}`.toLowerCase());
    },
    // Um repositório que já existe na conta (para o teste de "nome em uso").
    criarRepoExistente(dono, nome) {
      estado.repos.set(`${dono}/${nome}`.toLowerCase(), {
        owner: dono, nome, privado: true, branch: 'main', head: 'commit-antigo', commitInicial: 'commit-antigo', arvores: [], commits: [],
      });
    },
    // Equivale a o usuário revogar o app nas configurações do GitHub.
    revogarToken(token = TOKEN_GITHUB) {
      estado.contas.delete(token);
    },
  };
}
// </github-falso>

// Segura o teste até a condição ficar verdadeira (sem esperar mais que o limite).
async function esperarPor(condicao, limiteMs = 3000) {
  const inicio = Date.now();
  while (!condicao()) {
    if (Date.now() - inicio > limiteMs) throw new Error('Tempo esgotado esperando a condição do teste.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// Roda `fn` com a integração "não configurada" (sem chaves) e restaura depois.
async function semConfiguracao(fn) {
  const original = { ...configGithub };
  Object.assign(configGithub, { clientId: null, clientSecret: null, tokenEncKey: null });
  try {
    await fn();
  } finally {
    Object.assign(configGithub, original);
  }
}

// Todas as páginas do callback têm de sair com estes cabeçalhos.
function esperarPaginaSegura(res) {
  expect(res.headers['content-type']).toMatch(/^text\/html; charset=utf-8/);
  expect(res.headers['cache-control']).toBe('no-store');
  expect(res.headers['referrer-policy']).toBe('no-referrer');
  expect(res.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'");
}

const arquivoOk = (caminho, conteudo, extra = {}) => ({
  caminho,
  linguagem: 'text',
  descricao: `Arquivo ${caminho}`,
  conteudo,
  status: 'ok',
  ...extra,
});

// Documento "Código-Fonte" no formato salvo pela geração (ver service/codegen/persistencia.js).
function conteudoCodigo(extra = {}) {
  return {
    formato: 'codigo',
    titulo: 'Código-Fonte - Projeto Teste',
    stack: ['Node.js', 'Express'],
    resumo_arquitetura: 'API REST simples.',
    convencoes: ['camelCase'],
    camadas: [{ nome: 'API', arquivos: ['package.json', 'src/index.js', 'README.md'] }],
    arquivos: [
      arquivoOk('package.json', '{ "name": "app" }\n', { linguagem: 'json' }),
      arquivoOk('src/index.js', "console.log('oi');\n", { linguagem: 'javascript' }),
      // Vazio de propósito: o GitHub recusa conteúdo vazio, então vai como "\n".
      arquivoOk('README.md', '', { linguagem: 'markdown' }),
    ],
    repositorio: null,
    gerado_em: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

describe('Integração com o GitHub', () => {
  let usuarioId;
  let projetoId;
  let authHeader;
  let github;
  let fetchOriginal;

  const autorizacaoDe = (id) =>
    `Bearer ${gerarTokenTeste({ id, email: `usuario${id}@fabrica.com`, nivel: 'USUARIO' })}`;

  // Liga o usuário ao GitHub direto no banco (o que o callback faz no fluxo real).
  const conectarGithub = (id = usuarioId, token = TOKEN_GITHUB) =>
    conexaoRepository.salvarConexao(id, { githubUserId: 4242, login: 'octocat', accessToken: token, scope: 'repo' });

  const publicar = (documentoId, corpo, autorizacao = authHeader) =>
    request(app)
      .post(`/api/documentos/${documentoId}/publicar-github`)
      .set('Authorization', autorizacao)
      .send(corpo);

  const corpoPadrao = (extra = {}) => ({ nomeRepo: 'meu-projeto', ...extra });
  const criacoesDeRepo = () => github.chamadasA('POST', '/user/repos');

  beforeAll(() => {
    fetchOriginal = globalThis.fetch;
  });

  beforeEach(async () => {
    await limparBanco();
    usuarioId = await criarUsuario('usuaria@fabrica.com');
    projetoId = await criarProjeto(usuarioId);
    authHeader = autorizacaoDe(usuarioId);

    github = criarGithubFalso();
    globalThis.fetch = github.fetch;
  });

  afterEach(() => {
    globalThis.fetch = fetchOriginal;
  });

  afterAll(async () => {
    await limparBanco();
    await pool.end();
  });

  // -------------------------------------------------------------- status
  describe('GET /api/github/status', () => {
    it('rejeita requisições sem token e com token inválido', async () => {
      expect((await request(app).get('/api/github/status')).status).toBe(401);

      const invalido = await request(app).get('/api/github/status').set('Authorization', 'Bearer token-invalido');
      expect(invalido.status).toBe(403);
    });

    it('informa que o GitHub está configurado mas o usuário não conectou', async () => {
      const res = await request(app).get('/api/github/status').set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ configurado: true, conectado: false, login: null });
    });

    it('informa a conta conectada, sem expor o token e sem chamar o GitHub', async () => {
      await conectarGithub();

      const res = await request(app).get('/api/github/status').set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ configurado: true, conectado: true, login: 'octocat' });
      expect(JSON.stringify(res.body)).not.toContain(TOKEN_GITHUB);
      expect(github.chamadas).toHaveLength(0);
    });

    it('a conexão de um usuário não aparece para outro', async () => {
      await conectarGithub();
      const outroId = await criarUsuario('outra@fabrica.com');

      const res = await request(app).get('/api/github/status').set('Authorization', autorizacaoDe(outroId));

      expect(res.body).toEqual({ configurado: true, conectado: false, login: null });
    });

    it('sem as chaves no servidor responde configurado=false (mesmo com conexão salva)', async () => {
      await conectarGithub();

      await semConfiguracao(async () => {
        const res = await request(app).get('/api/github/status').set('Authorization', authHeader);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ configurado: false, conectado: false, login: null });
      });
    });

    it('erro inesperado vira 500 com mensagem genérica, sem vazar detalhes do banco', async () => {
      const consulta = jest
        .spyOn(pool, 'query')
        .mockRejectedValueOnce(new Error('connection to server at 10.0.0.5 failed: password=segredo-do-banco'));

      const res = await request(app).get('/api/github/status').set('Authorization', authHeader);
      consulta.mockRestore();

      expect(res.status).toBe(500);
      expect(res.body.message).toEqual(expect.any(String));
      expect(JSON.stringify(res.body)).not.toMatch(/segredo-do-banco|10\.0\.0\.5/);
    });
  });

  // ------------------------------------------------------- OAuth: iniciar
  describe('POST /api/github/oauth/iniciar', () => {
    it('rejeita requisições sem token', async () => {
      const res = await request(app).post('/api/github/oauth/iniciar');
      expect(res.status).toBe(401);
    });

    it('devolve a URL de autorização do GitHub com client_id, redirect_uri, scope="repo workflow" e state', async () => {
      const res = await request(app).post('/api/github/oauth/iniciar').set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body.expiraEmSegundos).toBe(600);

      const url = new URL(res.body.url);
      expect(`${url.origin}${url.pathname}`).toBe('https://github.com/login/oauth/authorize');
      expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
      expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
      expect(url.searchParams.get('scope')).toBe('repo workflow');
      expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43,}$/);
      // Nem o client secret nem o id do usuário vão para a URL.
      expect(res.body.url).not.toContain(CLIENT_SECRET);
    });

    it('gera um state diferente a cada chamada', async () => {
      const a = await request(app).post('/api/github/oauth/iniciar').set('Authorization', authHeader);
      const b = await request(app).post('/api/github/oauth/iniciar').set('Authorization', authHeader);

      expect(new URL(a.body.url).searchParams.get('state')).not.toBe(new URL(b.body.url).searchParams.get('state'));
    });

    it('responde 503 quando a integração não está configurada', async () => {
      await semConfiguracao(async () => {
        const res = await request(app).post('/api/github/oauth/iniciar').set('Authorization', authHeader);

        expect(res.status).toBe(503);
        expect(res.body.codigo).toBe('github_nao_configurado');
        expect(res.body.message).toEqual(expect.any(String));
      });
    });
  });

  // ------------------------------------------------------ OAuth: callback
  describe('GET /api/github/oauth/callback', () => {
    const iniciar = async (autorizacao = authHeader) => {
      const res = await request(app).post('/api/github/oauth/iniciar').set('Authorization', autorizacao);
      expect(res.status).toBe(200);
      return new URL(res.body.url).searchParams.get('state');
    };
    const callback = (query) => request(app).get('/api/github/oauth/callback').query(query);
    const trocasDeCode = () => github.chamadasA('POST', '/login/oauth/access_token');

    it('não exige Bearer, mas recusa state inválido com uma página HTML fixa (400)', async () => {
      const res = await callback({ code: 'code-qualquer', state: 'state-que-nao-existe' });

      expect(res.status).toBe(400);
      esperarPaginaSegura(res);
      expect(res.text).toContain('Não foi possível conectar o GitHub. Volte ao app e tente novamente.');
      expect(await lerConexoes()).toHaveLength(0);
      expect(github.chamadas).toHaveLength(0);
    });

    it('recusa chamada sem parâmetros', async () => {
      const res = await request(app).get('/api/github/oauth/callback');

      expect(res.status).toBe(400);
      esperarPaginaSegura(res);
      expect(github.chamadas).toHaveLength(0);
    });

    it('nunca reflete parâmetros da URL na página', async () => {
      const state = '<script>alert(1)</script>';
      const res = await callback({ code: '"><img src=x onerror=alert(2)>', state, error: '<b>xss</b>' });

      expect(res.status).toBe(400);
      expect(res.text).not.toContain('alert(');
      expect(res.text).not.toContain('<script>');
      expect(res.text).not.toContain('<img');
      expect(res.text).not.toContain('<b>xss</b>');
    });

    it('fluxo feliz: troca o code, grava a conexão do dono do state e NÃO guarda o token em texto puro', async () => {
      const outroId = await criarUsuario('outra@fabrica.com');
      const state = await iniciar();

      const res = await callback({ code: 'code-do-github', state });

      expect(res.status).toBe(200);
      esperarPaginaSegura(res);
      expect(res.text).toContain('GitHub conectado! Você já pode fechar esta aba e voltar para o app.');
      expect(res.text).not.toContain(TOKEN_GITHUB);

      // O backend (cliente confidencial) manda o code junto do client secret, só para o GitHub.
      expect(trocasDeCode()).toHaveLength(1);
      expect(trocasDeCode()[0].corpo).toEqual({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code: 'code-do-github',
        redirect_uri: REDIRECT_URI,
      });
      expect(trocasDeCode()[0].cabecalhos.Accept).toBe('application/json');

      const conexoes = await lerConexoes();
      expect(conexoes).toHaveLength(1); // só o dono do state; o outro usuário não ganha conexão
      expect(String(conexoes[0].usuario_id)).toBe(String(usuarioId));
      expect(String(conexoes[0].usuario_id)).not.toBe(String(outroId));
      expect(conexoes[0].github_login).toBe('octocat');
      expect(String(conexoes[0].github_user_id)).toBe('4242');
      expect(conexoes[0].scope).toBe('repo');

      // O token está cifrado no banco: formato v1:<iv>:<tag>:<cifrado>, nunca o texto original.
      expect(conexoes[0].access_token_enc).toMatch(/^v1:[^:]+:[^:]+:[^:]*$/);
      expect(conexoes[0].access_token_enc).not.toContain(TOKEN_GITHUB);
      expect(decifrar(conexoes[0].access_token_enc)).toBe(TOKEN_GITHUB);

      const status = await request(app).get('/api/github/status').set('Authorization', authHeader);
      expect(status.body).toEqual({ configurado: true, conectado: true, login: 'octocat' });
    });

    it('o state é de uso único: reutilizá-lo falha e não troca o code de novo', async () => {
      const state = await iniciar();

      const primeira = await callback({ code: 'code-1', state });
      const segunda = await callback({ code: 'code-2', state });

      expect(primeira.status).toBe(200);
      expect(segunda.status).toBe(400);
      esperarPaginaSegura(segunda);
      expect(trocasDeCode()).toHaveLength(1);
    });

    it('reconectar atualiza a conexão existente (uma linha por usuário)', async () => {
      await callback({ code: 'code-1', state: await iniciar() });
      const [antes] = await lerConexoes();

      const res = await callback({ code: 'code-2', state: await iniciar() });
      const depois = await lerConexoes();

      expect(res.status).toBe(200);
      expect(depois).toHaveLength(1);
      expect(depois[0].access_token_enc).not.toBe(antes.access_token_enc); // IV novo a cada cifragem
      expect(decifrar(depois[0].access_token_enc)).toBe(TOKEN_GITHUB);
    });

    it('reconectar a mesma conta mantém conectado_em; trocar de conta renova', async () => {
      await conectarGithub();
      await voltarConectadoEmParaOPassado(usuarioId);

      await callback({ code: 'code-1', state: await iniciar() });
      const [mesmaConta] = await lerConexoes();
      expect(new Date(mesmaConta.conectado_em).getUTCFullYear()).toBe(2020);

      github.estado.contas.set(TOKEN_GITHUB, { id: 9999, login: 'outra-conta' });
      await callback({ code: 'code-2', state: await iniciar() });
      const [outraConta] = await lerConexoes();
      expect(outraConta.github_login).toBe('outra-conta');
      expect(new Date(outraConta.conectado_em).getUTCFullYear()).toBeGreaterThan(2020);
    });

    it('quando a pessoa nega o acesso (error=access_denied) não conecta e o state é consumido', async () => {
      const state = await iniciar();

      const negado = await callback({ error: 'access_denied', error_description: 'The user has denied your application access.', state });
      const depois = await callback({ code: 'code-1', state });

      expect(negado.status).toBe(400);
      esperarPaginaSegura(negado);
      expect(negado.text).not.toContain('denied');
      expect(depois.status).toBe(400);
      expect(trocasDeCode()).toHaveLength(0);
      expect(await lerConexoes()).toHaveLength(0);
    });

    it('falha na troca do code (200 com { error }) responde a página de falha e não conecta', async () => {
      github.falhas.add('trocaCode');
      const state = await iniciar();

      const res = await callback({ code: 'code-vencido', state });

      expect(res.status).toBe(400);
      esperarPaginaSegura(res);
      expect(res.text).toContain('Não foi possível conectar o GitHub.');
      expect(res.text).not.toContain('bad_verification_code');
      expect(await lerConexoes()).toHaveLength(0);
    });

    it('token que o GitHub não reconhece logo depois da troca também não conecta', async () => {
      github.estado.contas.clear();
      const state = await iniciar();

      const res = await callback({ code: 'code-1', state });

      expect(res.status).toBe(400);
      expect(await lerConexoes()).toHaveLength(0);
    });

    it('sem as chaves no servidor responde a página de falha com 503', async () => {
      const state = await iniciar();

      await semConfiguracao(async () => {
        const res = await callback({ code: 'code-1', state });

        expect(res.status).toBe(503);
        esperarPaginaSegura(res);
      });
      expect(await lerConexoes()).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------- desconectar
  describe('DELETE /api/github/conexao', () => {
    const desconectar = (autorizacao = authHeader) =>
      request(app).delete('/api/github/conexao').set('Authorization', autorizacao);

    it('rejeita requisições sem token', async () => {
      const res = await request(app).delete('/api/github/conexao');
      expect(res.status).toBe(401);
    });

    it('é idempotente: sem conexão também responde 200, sem chamar o GitHub', async () => {
      const primeira = await desconectar();
      const segunda = await desconectar();

      expect(primeira.status).toBe(200);
      expect(segunda.status).toBe(200);
      expect(primeira.body.message).toEqual(expect.any(String));
      expect(github.chamadas).toHaveLength(0);
    });

    it('revoga no GitHub (Basic auth + token no corpo) e remove a conexão', async () => {
      await conectarGithub();

      const res = await desconectar();

      expect(res.status).toBe(200);
      expect(await lerConexoes()).toHaveLength(0);

      const revogacoes = github.chamadasA('DELETE', `/applications/${CLIENT_ID}/grant`);
      expect(revogacoes).toHaveLength(1);
      expect(revogacoes[0].corpo).toEqual({ access_token: TOKEN_GITHUB });
      expect(revogacoes[0].cabecalhos.Authorization).toBe(
        `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
      );

      const status = await request(app).get('/api/github/status').set('Authorization', authHeader);
      expect(status.body).toEqual({ configurado: true, conectado: false, login: null });

      // Repetir continua dando 200 e não revoga de novo.
      const repetida = await desconectar();
      expect(repetida.status).toBe(200);
      expect(github.chamadasA('DELETE', `/applications/${CLIENT_ID}/grant`)).toHaveLength(1);
    });

    it('mesmo que a revogação no GitHub falhe, a conexão é removida e responde 200', async () => {
      await conectarGithub();
      github.falhas.add('revogacao');

      const res = await desconectar();

      expect(res.status).toBe(200);
      expect(await lerConexoes()).toHaveLength(0);
    });

    it('só remove a conexão do usuário autenticado', async () => {
      const outroId = await criarUsuario('outra@fabrica.com');
      await conectarGithub(usuarioId);
      await conectarGithub(outroId);

      const res = await desconectar();

      expect(res.status).toBe(200);
      const restantes = await lerConexoes();
      expect(restantes).toHaveLength(1);
      expect(String(restantes[0].usuario_id)).toBe(String(outroId));
    });
  });

  // ---------------------------------------------- publicar no GitHub
  describe('POST /api/documentos/:id/publicar-github', () => {
    it('rejeita requisições sem token', async () => {
      const res = await request(app).post('/api/documentos/1/publicar-github').send(corpoPadrao());
      expect(res.status).toBe(401);
    });

    describe('validação do corpo (antes de qualquer acesso ao GitHub)', () => {
      let documentoId;

      beforeEach(async () => {
        await conectarGithub();
        documentoId = await criarDocumento(projetoId, conteudoCodigo());
      });

      it('exige nomeRepo e recusa nomes inválidos', async () => {
        for (const corpo of [{}, { nomeRepo: '' }, { nomeRepo: 'meu repo' }, { nomeRepo: '..' }, { nomeRepo: 'repo.git' }, { nomeRepo: 'a'.repeat(101) }, { nomeRepo: 42 }]) {
          const res = await publicar(documentoId, corpo);

          expect(res.status).toBe(400);
          expect(res.body.message).toMatch(/Nome do repositório inválido/);
        }
        expect(github.chamadas).toHaveLength(0);
      });

      it('exige que "privado" seja booleano', async () => {
        for (const privado of ['sim', 'true', 1, {}]) {
          const res = await publicar(documentoId, corpoPadrao({ privado }));

          expect(res.status).toBe(400);
          expect(res.body.message).toMatch(/privado/);
        }
        expect(github.chamadas).toHaveLength(0);
      });

      it('limita a descrição a 350 caracteres e exige que seja texto', async () => {
        const longa = await publicar(documentoId, corpoPadrao({ descricao: 'x'.repeat(351) }));
        expect(longa.status).toBe(400);
        expect(longa.body.message).toMatch(/350/);

        const naoTexto = await publicar(documentoId, corpoPadrao({ descricao: 123 }));
        expect(naoTexto.status).toBe(400);

        expect(github.chamadas).toHaveLength(0);
      });

      it('responde 503 quando a integração não está configurada', async () => {
        await semConfiguracao(async () => {
          const res = await publicar(documentoId, corpoPadrao());

          expect(res.status).toBe(503);
          expect(res.body.codigo).toBe('github_nao_configurado');
          expect(res.body.message).toEqual(expect.any(String));
        });
        expect(github.chamadas).toHaveLength(0);
      });
    });

    describe('documento', () => {
      beforeEach(async () => {
        await conectarGithub();
      });

      it('retorna 404 para documento inexistente ou id que não é número', async () => {
        const inexistente = await publicar(999999, corpoPadrao());
        expect(inexistente.status).toBe(404);

        const naoNumerico = await publicar('abc', corpoPadrao());
        expect(naoNumerico.status).toBe(404);

        expect(github.chamadas).toHaveLength(0);
      });

      it('retorna 400 para documento que não é código-fonte', async () => {
        const mermaid = await criarDocumento(
          projetoId,
          { formato: 'mermaid', titulo: 'Diagrama', mermaid: 'flowchart LR\n  A --> B' },
          { tipo: 'Casos de Uso', arquivoUrl: 'https://mermaid.ink/img/abc' }
        );
        const semConteudo = await criarDocumento(projetoId, null, { tipo: 'Requisitos', arquivoUrl: 'https://exemplo.com/doc' });

        for (const id of [mermaid, semConteudo]) {
          const res = await publicar(id, corpoPadrao());
          expect(res.status).toBe(400);
        }
        expect(github.chamadas).toHaveLength(0);
      });

      it('retorna 400 quando o conteúdo salvo é inválido (caminho que escapa do repositório)', async () => {
        const id = await criarDocumento(
          projetoId,
          conteudoCodigo({ arquivos: [arquivoOk('../fora.js', 'x'), arquivoOk('src/index.js', 'y')] })
        );

        const res = await publicar(id, corpoPadrao());

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/Conteúdo do documento inválido/);
        expect(github.chamadas).toHaveLength(0);
      });

      it('retorna 400 quando todos os arquivos falharam na geração', async () => {
        const id = await criarDocumento(
          projetoId,
          conteudoCodigo({
            arquivos: [
              arquivoOk('src/a.js', '', { status: 'falhou', erro: 'A IA não conseguiu gerar este arquivo.' }),
              arquivoOk('src/b.js', '', { status: 'falhou' }),
            ],
          })
        );

        const res = await publicar(id, corpoPadrao());

        expect(res.status).toBe(400);
        expect(res.body.ignorados.map((i) => i.caminho)).toEqual(['src/a.js', 'src/b.js']);
        expect(github.chamadas).toHaveLength(0);
      });
    });

    describe('conexão com o GitHub', () => {
      let documentoId;

      beforeEach(async () => {
        documentoId = await criarDocumento(projetoId, conteudoCodigo());
      });

      it('retorna 412 github_nao_conectado quando o usuário não conectou o GitHub', async () => {
        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(412);
        expect(res.body.codigo).toBe('github_nao_conectado');
        expect(res.body.message).toEqual(expect.any(String));
        expect(github.chamadas).toHaveLength(0);
      });

      it('usa a conexão do usuário autenticado, nunca a de outro (nem a do corpo)', async () => {
        const outroId = await criarUsuario('outra@fabrica.com');
        await conectarGithub(outroId);

        const res = await publicar(documentoId, corpoPadrao({ usuarioId: outroId }));

        expect(res.status).toBe(412);
        expect(res.body.codigo).toBe('github_nao_conectado');
        expect(github.chamadas).toHaveLength(0);
      });

      it('trata como não conectado um token que não dá mais para decifrar (chave trocada/corrompido)', async () => {
        await inserirConexaoBruta(usuarioId, 'v1:aaaa:bbbb:cccc');

        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(412);
        expect(res.body.codigo).toBe('github_nao_conectado');
        expect(github.chamadas).toHaveLength(0);
      });

      it('retorna 412 github_token_invalido e remove a conexão quando o GitHub recusa o token', async () => {
        await conectarGithub();
        github.revogarToken();

        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(412);
        expect(res.body.codigo).toBe('github_token_invalido');
        expect(await lerConexoes()).toHaveLength(0);

        const status = await request(app).get('/api/github/status').set('Authorization', authHeader);
        expect(status.body.conectado).toBe(false);
        expect(criacoesDeRepo()).toHaveLength(0);
      });
    });

    describe('primeira publicação', () => {
      let documentoId;

      beforeEach(async () => {
        await conectarGithub();
        documentoId = await criarDocumento(projetoId, conteudoCodigo());
      });

      it('cria o repositório, envia os arquivos num único commit e registra o repositório no documento', async () => {
        const antes = await lerDocumento(documentoId);
        expect(antes.arquivo_url).toBe('codigo-fonte://pendente');

        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(200);
        expect(res.body.publicados).toBe(3);
        expect(res.body.ignorados).toEqual([]);
        expect(res.body.repositorio).toMatchObject({
          url: 'https://github.com/octocat/meu-projeto',
          owner: 'octocat',
          nome: 'meu-projeto',
          privado: true,
          branch: 'main',
        });
        expect(res.body.repositorio.commit_sha).toEqual(expect.any(String));
        expect(new Date(res.body.repositorio.publicado_em).toISOString()).toBe(res.body.repositorio.publicado_em);
        // O token nunca volta para o cliente.
        expect(JSON.stringify(res.body)).not.toContain(TOKEN_GITHUB);

        // O que foi pedido ao GitHub: repo novo, privado por padrão, com commit inicial (auto_init).
        expect(criacoesDeRepo()).toHaveLength(1);
        expect(criacoesDeRepo()[0].corpo).toEqual({
          name: 'meu-projeto',
          description: 'Gerado pela Fábrica de Software (IA)',
          private: true,
          auto_init: true,
        });
        expect(criacoesDeRepo()[0].cabecalhos.Authorization).toBe(`Bearer ${TOKEN_GITHUB}`);

        // Um único commit com todos os arquivos, por cima do commit inicial do auto_init.
        const repo = github.repo('octocat', 'meu-projeto');
        expect(repo.commits).toHaveLength(1);
        expect(repo.commits[0].message).toBe('Código inicial gerado pela Fábrica de Software');
        expect(repo.commits[0].parents).toEqual([repo.commitInicial]);
        expect(repo.head).toBe(repo.commits[0].sha);
        expect(res.body.repositorio.commit_sha).toBe(repo.commits[0].sha);
        expect(repo.arvores).toHaveLength(1);
        expect(repo.arvores[0].base_tree).toBe(`arvore-de-${repo.commitInicial}`);
        expect(repo.arvores[0].tree).toEqual([
          { path: 'package.json', mode: '100644', type: 'blob', content: '{ "name": "app" }\n' },
          { path: 'src/index.js', mode: '100644', type: 'blob', content: "console.log('oi');\n" },
          { path: 'README.md', mode: '100644', type: 'blob', content: '\n' }, // vazio vira "\n"
        ]);

        // Nunca apaga nada no GitHub.
        expect(github.chamadas.filter((c) => c.metodo === 'DELETE')).toHaveLength(0);

        // Persistência: repositorio no JSON e arquivo_url trocado pela URL do repositório.
        const depois = await lerDocumento(documentoId);
        expect(depois.arquivo_url).toBe('https://github.com/octocat/meu-projeto');
        expect(depois.conteudo_json.repositorio).toEqual(res.body.repositorio);
        // O resto do conteúdo continua intacto.
        expect(depois.conteudo_json.arquivos).toEqual(conteudoCodigo().arquivos);
        expect(depois.conteudo_json.formato).toBe('codigo');
      });

      it('respeita privado=false e a descrição informada (até 350 caracteres)', async () => {
        const descricao = 'd'.repeat(350);

        const res = await publicar(documentoId, corpoPadrao({ privado: false, descricao }));

        expect(res.status).toBe(200);
        expect(res.body.repositorio.privado).toBe(false);
        expect(criacoesDeRepo()[0].corpo.private).toBe(false);
        expect(criacoesDeRepo()[0].corpo.description).toBe(descricao);
      });

      it('normaliza o corpo: tira espaços do nome, junta quebras de linha da descrição e usa a descrição padrão se vier vazia', async () => {
        const comQuebras = await publicar(documentoId, corpoPadrao({ nomeRepo: '  meu-projeto  ', descricao: 'linha 1\n\n  linha 2 ' }));
        expect(comQuebras.status).toBe(200);
        expect(comQuebras.body.repositorio.nome).toBe('meu-projeto');
        expect(criacoesDeRepo()[0].corpo.name).toBe('meu-projeto');
        expect(criacoesDeRepo()[0].corpo.description).toBe('linha 1 linha 2');

        const outroId = await criarDocumento(projetoId, conteudoCodigo());
        const vazia = await publicar(outroId, corpoPadrao({ nomeRepo: 'outro-projeto', descricao: '   ' }));
        expect(vazia.status).toBe(200);
        expect(criacoesDeRepo()[1].corpo.description).toBe('Gerado pela Fábrica de Software (IA)');
      });

      it('não publica arquivos que falharam na geração e os devolve em "ignorados"', async () => {
        const id = await criarDocumento(
          projetoId,
          conteudoCodigo({
            arquivos: [
              arquivoOk('package.json', '{}\n'),
              arquivoOk('src/quebrado.js', '', { status: 'falhou', erro: 'A IA não conseguiu gerar este arquivo.' }),
              arquivoOk('src/truncado.js', 'function a() {', { status: 'truncado', aviso: 'Resposta cortada.' }),
            ],
          })
        );

        const res = await publicar(id, corpoPadrao());

        expect(res.status).toBe(200);
        expect(res.body.publicados).toBe(2);
        expect(res.body.ignorados).toEqual([
          { caminho: 'src/quebrado.js', motivo: 'A IA não conseguiu gerar este arquivo.' },
        ]);
        const caminhos = github.repo('octocat', 'meu-projeto').arvores[0].tree.map((e) => e.path);
        expect(caminhos).toEqual(['package.json', 'src/truncado.js']);
      });

      it('retorna 409 nome_em_uso quando já existe um repositório com esse nome na conta', async () => {
        github.criarRepoExistente('octocat', 'Meu-Projeto');

        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(409);
        expect(res.body.codigo).toBe('nome_em_uso');
        expect(criacoesDeRepo()).toHaveLength(0);

        const doc = await lerDocumento(documentoId);
        expect(doc.arquivo_url).toBe('codigo-fonte://pendente');
        expect(doc.conteudo_json.repositorio).toBeNull();
      });

      it('retorna 409 nome_em_uso também quando o nome é tomado entre a checagem e a criação (422)', async () => {
        github.falhas.add('criarRepoRace');

        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(409);
        expect(res.body.codigo).toBe('nome_em_uso');
        expect(criacoesDeRepo()).toHaveLength(1);
        expect(github.repos.size).toBe(0);
      });

      it('falha do GitHub ao criar o repositório vira 502 (sem repositorio_url)', async () => {
        github.falhas.add('criarRepo');

        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(502);
        expect(res.body.codigo).toBe('github_erro');
        expect(res.body.repositorio_url).toBeUndefined();
        expect(res.body.message).not.toContain('Server Error'); // não repassa o corpo cru do GitHub

        const doc = await lerDocumento(documentoId);
        expect(doc.conteudo_json.repositorio).toBeNull();
        expect(doc.arquivo_url).toBe('codigo-fonte://pendente');
      });

      it('falha no commit depois de criar o repositório: 502 com repositorio_url, sem apagar o repositório, e dá para reenviar', async () => {
        github.falhas.add('commit');

        const falha = await publicar(documentoId, corpoPadrao());

        expect(falha.status).toBe(502);
        expect(falha.body.codigo).toBe('github_erro');
        expect(falha.body.repositorio_url).toBe('https://github.com/octocat/meu-projeto');
        expect(falha.body.message).toEqual(expect.any(String));
        expect(JSON.stringify(falha.body)).not.toContain(TOKEN_GITHUB);

        // O repositório continua lá: nenhuma chamada de exclusão.
        expect(github.chamadas.filter((c) => c.metodo === 'DELETE')).toHaveLength(0);
        expect(github.repo('octocat', 'meu-projeto')).toBeDefined();

        // Ficou registrado no documento (ainda sem commit nosso) e arquivo_url continua pendente.
        const parcial = await lerDocumento(documentoId);
        expect(parcial.arquivo_url).toBe('codigo-fonte://pendente');
        expect(parcial.conteudo_json.repositorio).toMatchObject({
          url: 'https://github.com/octocat/meu-projeto',
          owner: 'octocat',
          nome: 'meu-projeto',
          branch: 'main',
          commit_sha: null,
          publicado_em: null,
        });

        // Reenviar reaproveita o MESMO repositório (não bate em "nome em uso").
        github.falhas.delete('commit');
        const retentativa = await publicar(documentoId, corpoPadrao());

        expect(retentativa.status).toBe(200);
        expect(criacoesDeRepo()).toHaveLength(1);
        expect(retentativa.body.repositorio.commit_sha).toEqual(expect.any(String));
        expect(github.repo('octocat', 'meu-projeto').commits).toHaveLength(1);
        expect(github.repo('octocat', 'meu-projeto').commits[0].message).toBe('Código inicial gerado pela Fábrica de Software');
        const final = await lerDocumento(documentoId);
        expect(final.arquivo_url).toBe('https://github.com/octocat/meu-projeto');
      });

      it('recusa a segunda chamada simultânea para o mesmo documento (duplo clique) e libera a trava depois', async () => {
        let liberar;
        github.estado.portao = new Promise((resolve) => {
          liberar = resolve;
        });

        // A primeira fica parada no GET /user (já com a trava do documento).
        const primeira = publicar(documentoId, corpoPadrao()).then((res) => res);
        let segunda;
        try {
          await esperarPor(() => github.chamadasA('GET', '/user').length > 0);
          segunda = await publicar(documentoId, corpoPadrao());
        } finally {
          liberar(); // mesmo se algo falhar acima, a primeira não pode ficar presa com a trava
        }

        expect(segunda.status).toBe(409);
        expect(segunda.body.codigo).toBe('publicacao_em_andamento');

        const resposta = await primeira;
        expect(resposta.status).toBe(200);
        expect(criacoesDeRepo()).toHaveLength(1);

        // Terminou: a trava foi solta e uma nova publicação volta a ser aceita.
        const terceira = await publicar(documentoId, corpoPadrao());
        expect(terceira.status).toBe(200);
      });

      it('a trava também é solta quando a publicação falha', async () => {
        github.falhas.add('criarRepo');
        const falha = await publicar(documentoId, corpoPadrao());
        expect(falha.status).toBe(502);

        github.falhas.delete('criarRepo');
        const retentativa = await publicar(documentoId, corpoPadrao());
        expect(retentativa.status).toBe(200);
      });

      it('erro inesperado (ex.: banco fora do ar) vira 500 genérico, sem vazar detalhes, e solta a trava', async () => {
        const consulta = jest
          .spyOn(pool, 'query')
          .mockRejectedValueOnce(new Error('connection to server at 10.0.0.5 failed: password=segredo-do-banco'));

        const res = await publicar(documentoId, corpoPadrao());
        consulta.mockRestore();

        expect(res.status).toBe(500);
        expect(res.body.message).toEqual(expect.any(String));
        expect(JSON.stringify(res.body)).not.toMatch(/segredo-do-banco|10\.0\.0\.5/);
        expect(res.body.repositorio_url).toBeUndefined();
        expect(github.chamadas).toHaveLength(0);

        const retentativa = await publicar(documentoId, corpoPadrao());
        expect(retentativa.status).toBe(200);
      });

      it('se o envio funcionou mas o registro no banco falha: 500 com repositorio_url, e reenviar reaproveita o repositório', async () => {
        const original = pool.query.bind(pool);
        const consulta = jest.spyOn(pool, 'query').mockImplementation((sql, params) =>
          /jsonb_set.*arquivo_url/s.test(sql) ? Promise.reject(new Error('falha simulada ao gravar')) : original(sql, params)
        );

        const falha = await publicar(documentoId, corpoPadrao());
        consulta.mockRestore();

        expect(falha.status).toBe(500);
        expect(falha.body.repositorio_url).toBe('https://github.com/octocat/meu-projeto');
        expect(falha.body.message).toMatch(/enviado ao GitHub/);
        expect(JSON.stringify(falha.body)).not.toContain('falha simulada');

        const retentativa = await publicar(documentoId, corpoPadrao());
        expect(retentativa.status).toBe(200);
        expect(criacoesDeRepo()).toHaveLength(1);
        expect(github.repo('octocat', 'meu-projeto').commits).toHaveLength(2);
      });
    });

    describe('republicação', () => {
      let documentoId;

      beforeEach(async () => {
        await conectarGithub();
        documentoId = await criarDocumento(projetoId, conteudoCodigo());
      });

      it('reaproveita o repositório já criado: novo commit por cima, sem criar outro repositório', async () => {
        const primeira = await publicar(documentoId, corpoPadrao());
        expect(primeira.status).toBe(200);

        // O código mudou (ex.: foi editado) - mesmo documento, outro conteúdo.
        await trocarConteudo(
          documentoId,
          conteudoCodigo({
            repositorio: primeira.body.repositorio,
            arquivos: [arquivoOk('package.json', '{ "name": "app-v2" }\n'), arquivoOk('src/novo.js', 'export {};\n')],
          })
        );

        // O nomeRepo do corpo é ignorado quando o repositório já existe.
        const segunda = await publicar(documentoId, corpoPadrao({ nomeRepo: 'outro-nome', privado: false }));

        expect(segunda.status).toBe(200);
        expect(criacoesDeRepo()).toHaveLength(1);
        expect(segunda.body.publicados).toBe(2);
        expect(segunda.body.repositorio).toMatchObject({
          url: 'https://github.com/octocat/meu-projeto',
          nome: 'meu-projeto',
          privado: true, // não muda a visibilidade do repositório existente
        });
        expect(segunda.body.repositorio.commit_sha).not.toBe(primeira.body.repositorio.commit_sha);

        const repo = github.repo('octocat', 'meu-projeto');
        expect(repo.commits).toHaveLength(2);
        expect(repo.commits[1].message).toBe('Atualização do código gerado pela Fábrica de Software');
        expect(repo.commits[1].parents).toEqual([repo.commits[0].sha]);
        expect(repo.head).toBe(repo.commits[1].sha);
        // Só adiciona/atualiza: a árvore parte do commit anterior e só traz arquivos com conteúdo.
        expect(repo.arvores[1].base_tree).toBe(`arvore-de-${repo.commits[0].sha}`);
        expect(repo.arvores[1].tree.map((e) => e.path)).toEqual(['package.json', 'src/novo.js']);
        expect(github.repo('octocat', 'outro-nome')).toBeUndefined();

        const doc = await lerDocumento(documentoId);
        expect(doc.arquivo_url).toBe('https://github.com/octocat/meu-projeto');
        expect(doc.conteudo_json.repositorio.commit_sha).toBe(segunda.body.repositorio.commit_sha);
        expect(github.chamadas.filter((c) => c.metodo === 'DELETE')).toHaveLength(0);
      });

      it('se o repositório salvo foi apagado no GitHub, vale como primeira publicação', async () => {
        const primeira = await publicar(documentoId, corpoPadrao());
        expect(primeira.status).toBe(200);
        github.repos.clear(); // a pessoa apagou o repositório direto no GitHub

        const segunda = await publicar(documentoId, corpoPadrao({ nomeRepo: 'projeto-novo' }));

        expect(segunda.status).toBe(200);
        expect(criacoesDeRepo()).toHaveLength(2);
        expect(segunda.body.repositorio).toMatchObject({
          url: 'https://github.com/octocat/projeto-novo',
          nome: 'projeto-novo',
        });
        const doc = await lerDocumento(documentoId);
        expect(doc.arquivo_url).toBe('https://github.com/octocat/projeto-novo');
        expect(doc.conteudo_json.repositorio.nome).toBe('projeto-novo');
      });

      it('se o repositório salvo é de outra conta do GitHub, não o reaproveita (primeira publicação na conta atual)', async () => {
        await trocarConteudo(
          documentoId,
          conteudoCodigo({
            repositorio: {
              url: 'https://github.com/outra-pessoa/projeto-dela',
              owner: 'outra-pessoa',
              nome: 'projeto-dela',
              privado: true,
              branch: 'main',
              commit_sha: 'abc123',
              publicado_em: '2026-01-01T00:00:00.000Z',
            },
          })
        );

        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(200);
        expect(res.body.repositorio).toMatchObject({ owner: 'octocat', nome: 'meu-projeto' });
        expect(criacoesDeRepo()).toHaveLength(1);
        // Nada é enviado para o repositório da outra conta.
        expect(github.chamadas.some((c) => c.caminho.startsWith('/repos/outra-pessoa'))).toBe(false);
      });

      it('com dados de repositório inválidos no JSON (editado à mão), trata como primeira publicação', async () => {
        await trocarConteudo(
          documentoId,
          conteudoCodigo({ repositorio: { url: 'https://github.com/octocat/x', owner: 'octocat', nome: '../x', branch: 'main' } })
        );

        const res = await publicar(documentoId, corpoPadrao());

        expect(res.status).toBe(200);
        expect(res.body.repositorio.nome).toBe('meu-projeto');
        expect(criacoesDeRepo()).toHaveLength(1);
      });

      it('falha no commit ao republicar: 502 com repositorio_url e o repositório continua existindo', async () => {
        const primeira = await publicar(documentoId, corpoPadrao());
        expect(primeira.status).toBe(200);
        github.falhas.add('commit');

        const falha = await publicar(documentoId, corpoPadrao());

        expect(falha.status).toBe(502);
        expect(falha.body.codigo).toBe('github_erro');
        expect(falha.body.repositorio_url).toBe('https://github.com/octocat/meu-projeto');
        expect(github.chamadas.filter((c) => c.metodo === 'DELETE')).toHaveLength(0);
        expect(github.repo('octocat', 'meu-projeto')).toBeDefined();

        // O registro anterior (commit_sha do primeiro envio) não é perdido.
        const doc = await lerDocumento(documentoId);
        expect(doc.conteudo_json.repositorio.commit_sha).toBe(primeira.body.repositorio.commit_sha);
      });
    });
  });
});
