// Geração de código com destino no GitHub do usuário: o repositório é escolhido
// ANTES de gastar com a IA e o código é publicado nele ao final.
// A IA (claudeService) é MOCKADA e o GitHub é um servidor falso em memória
// (globalThis.fetch trocado): nenhuma chamada real/paga é feita.
const crypto = require('crypto');

const TOKEN_GITHUB = 'gho_token_falso_para_testes_codigo';
process.env.GITHUB_CLIENT_ID = 'client-id-falso-para-testes';
process.env.GITHUB_CLIENT_SECRET = 'client-secret-falso-para-testes';
process.env.GITHUB_OAUTH_REDIRECT_URI = 'http://localhost:3000/api/github/oauth/callback';
process.env.GITHUB_TOKEN_ENC_KEY = crypto.randomBytes(32).toString('base64');

jest.mock('../../service/ai/claudeService', () => ({
  chatJson: jest.fn(),
  chatJsonConversation: jest.fn(),
  chatText: jest.fn(),
}));

const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');
const { chatJson, chatText } = require('../../service/ai/claudeService');
const conexaoRepository = require('../../service/github/conexaoRepository');
const { PREFIXO_BRANCH } = require('../../service/github/publicacao');

const PLANO = {
  titulo: 'Código-Fonte - Jogo',
  resumo_arquitetura: 'Site estático.',
  stack: ['HTML', 'JavaScript'],
  convencoes: ['Português'],
  camadas: [
    { nome: 'Base', arquivos: [{ caminho: 'src/regras.js', descricao: 'Regras', depende_de: [] }] },
    { nome: 'Tela', arquivos: [{ caminho: 'index.html', descricao: 'Página', depende_de: ['src/regras.js'] }] },
  ],
};
const CONTEUDOS = {
  'src/regras.js': 'export function jogar() {}',
  'index.html': '<!doctype html><script type="module" src="src/regras.js"></script>',
};

// <github-falso> - só o que a geração usa, com estado em memória.
function criarGithubFalso() {
  const estado = { chamadas: [], repos: new Map(), falhas: new Set(), seq: 0 };
  const contas = new Map([[TOKEN_GITHUB, { id: 4242, login: 'octocat' }]]);
  const json = (status, corpo) =>
    new Response(corpo === undefined ? null : JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
  const proximo = (p) => `${p}-${(estado.seq += 1)}`;
  const dadosDoRepo = (r) => ({
    name: r.nome,
    owner: { login: r.owner },
    html_url: `https://github.com/${r.owner}/${r.nome}`,
    private: r.privado,
    default_branch: 'main',
    size: r.vazio ? 0 : 10,
    permissions: { push: r.push !== false, admin: false },
    updated_at: '2026-11-30T00:00:00Z',
  });

  function criarRepo(owner, nome, extra = {}) {
    const repo = { owner, nome, privado: true, branches: new Map([['main', 'commit-inicial']]), arvores: [], commits: [], ...extra };
    estado.repos.set(`${owner}/${nome}`.toLowerCase(), repo);
    return repo;
  }

  async function fetchFalso(url, init = {}) {
    const metodo = (init.method || 'GET').toUpperCase();
    const { origin, pathname } = new URL(url);
    const corpo = init.body === undefined ? undefined : JSON.parse(init.body);
    estado.chamadas.push({ metodo, caminho: pathname, corpo });
    if (origin !== 'https://api.github.com') return json(404, {});

    const auth = String((init.headers || {}).Authorization || '');
    const conta = contas.get(auth.replace(/^Bearer /, ''));
    if (!conta) return json(401, { message: 'Bad credentials' });

    if (metodo === 'GET' && pathname === '/user') return json(200, { id: conta.id, login: conta.login });
    if (metodo === 'GET' && pathname === '/user/repos') return json(200, [...estado.repos.values()].map(dadosDoRepo));
    if (metodo === 'POST' && pathname === '/user/repos') {
      if (estado.repos.has(`${conta.login}/${corpo.name}`.toLowerCase())) {
        return json(422, { errors: [{ field: 'name', message: 'name already exists on this account' }] });
      }
      const repo = criarRepo(conta.login, corpo.name, { privado: corpo.private });
      return json(201, dadosDoRepo(repo));
    }

    const m = pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (!m) return json(404, {});
    const [, dono, nome, resto = ''] = m;
    const repo = estado.repos.get(`${dono}/${nome}`.toLowerCase());
    if (!repo) return json(404, { message: 'Not Found' });
    if (metodo === 'GET' && resto === '') return json(200, dadosDoRepo(repo));

    const ref = resto.match(/^\/git\/refs?\/heads\/(.+)$/);
    if (ref) {
      const branch = decodeURIComponent(ref[1]);
      if (!repo.branches.has(branch)) return json(404, {});
      if (metodo === 'GET') return json(200, { object: { sha: repo.branches.get(branch) } });
      if (metodo === 'PATCH') {
        repo.branches.set(branch, corpo.sha);
        return json(200, {});
      }
    }
    if (metodo === 'POST' && resto === '/git/refs') {
      repo.branches.set(corpo.ref.replace('refs/heads/', ''), corpo.sha);
      return json(201, {});
    }
    const commitLido = resto.match(/^\/git\/commits\/([^/]+)$/);
    if (metodo === 'GET' && commitLido) return json(200, { sha: commitLido[1], tree: { sha: `arvore-${commitLido[1]}` } });
    if (metodo === 'POST' && resto === '/git/trees') {
      // Como o GitHub faz com token sem o escopo "workflow" (ou política da organização).
      if (estado.falhas.has('workflow') && corpo.tree.some((e) => e.path.startsWith('.github/workflows/'))) {
        return json(422, { message: 'refusing to allow an OAuth App to create or update workflow without `workflow` scope' });
      }
      repo.arvores.push(corpo);
      return json(201, { sha: proximo('arvore') });
    }
    if (metodo === 'POST' && resto === '/git/commits') {
      if (estado.falhas.has('commit')) return json(500, { message: 'Server Error' });
      const commit = { sha: proximo('commit'), ...corpo };
      repo.commits.push(commit);
      return json(201, { sha: commit.sha });
    }
    return json(404, { message: `Rota não simulada: ${metodo} ${pathname}` });
  }

  return { estado, fetch: fetchFalso, criarRepo, repo: (d, n) => estado.repos.get(`${d}/${n}`.toLowerCase()) };
}
// </github-falso>

describe('Geração de código com destino no GitHub', () => {
  let usuarioId;
  let projetoId;
  let authHeader;
  let github;
  let fetchOriginal;

  const post = (url, corpo) => request(app).post(url).set('Authorization', authHeader).send(corpo);
  const get = (url) => request(app).get(url).set('Authorization', authHeader);
  const conectarGithub = (scope = 'repo') =>
    conexaoRepository.salvarConexao(usuarioId, { githubUserId: 4242, login: 'octocat', accessToken: TOKEN_GITHUB, scope });

  async function esperarJob(jobId, timeoutMs = 15000) {
    const inicio = Date.now();
    for (;;) {
      const res = await get(`/api/ai/gerar-codigo/status/${jobId}`);
      if (res.body.status !== 'processing') return res.body;
      if (Date.now() - inicio > timeoutMs) throw new Error(`job ${jobId} não terminou`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  async function lerDocumento(id) {
    const r = await pool.query('SELECT arquivo_url, conteudo_json FROM documentos WHERE id = $1', [id]);
    return r.rows[0];
  }

  beforeAll(() => {
    fetchOriginal = globalThis.fetch;
  });

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    chatJson.mockReset();
    chatText.mockReset();
    chatJson.mockResolvedValue(PLANO);
    chatText.mockImplementation(async ({ user, onUso }) => {
      if (onUso) onUso({ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 80 }, 1);
      return { texto: CONTEUDOS[/- Caminho: (.+)\n/.exec(user)[1].trim()], stopReason: 'end_turn' };
    });

    await limparBanco();
    const usuario = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ('Usuária', 'usuaria@fabrica.com', 'x', 'USUARIO') RETURNING id`
    );
    usuarioId = usuario.rows[0].id;
    const cliente = await pool.query(
      `INSERT INTO clientes (razao_social, cnpj, email) VALUES ('Cliente', '11.111.111/0001-11', 'c@c.com') RETURNING id`
    );
    const projeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ('Jogo da Velha', $1, $2) RETURNING id`,
      [cliente.rows[0].id, usuarioId]
    );
    projetoId = projeto.rows[0].id;
    authHeader = `Bearer ${gerarTokenTeste({ id: usuarioId, email: 'usuaria@fabrica.com', nivel: 'USUARIO' })}`;

    github = criarGithubFalso();
    globalThis.fetch = github.fetch;
  });

  afterEach(() => {
    globalThis.fetch = fetchOriginal;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await limparBanco();
    await pool.end();
  });

  describe('validação antes de gastar com a IA', () => {
    it('sem GitHub conectado responde 412 e não chama a IA', async () => {
      const res = await post('/api/ai/gerar-codigo', { projetoId, repositorio: { tipo: 'novo', nome: 'jogo' } });

      expect(res.status).toBe(412);
      expect(res.body.codigo).toBe('github_nao_conectado');
      expect(chatJson).not.toHaveBeenCalled();
    });

    it.each([
      [{ tipo: 'outro' }, 'novo" ou "existente'],
      [{ tipo: 'novo', nome: 'nome com espaço' }, 'Nome do repositório inválido'],
      [{ tipo: 'novo', nome: 'ok', privado: 'sim' }, '"privado"'],
      [{ tipo: 'existente', nome_completo: 'sem-barra' }, 'dono/repositorio'],
      ['texto', 'deve ser um objeto'],
    ])('repositorio inválido (%j) responde 400', async (repositorio, trecho) => {
      await conectarGithub();
      const res = await post('/api/ai/gerar-codigo', { projetoId, repositorio });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain(trecho);
      expect(chatJson).not.toHaveBeenCalled();
    });

    it('nome de repositório novo já em uso responde 409', async () => {
      await conectarGithub();
      github.criarRepo('octocat', 'jogo');

      const res = await post('/api/ai/gerar-codigo', { projetoId, repositorio: { tipo: 'novo', nome: 'jogo' } });

      expect(res.status).toBe(409);
      expect(res.body.codigo).toBe('nome_em_uso');
      expect(chatJson).not.toHaveBeenCalled();
    });

    it('repositório existente: de outra conta, inexistente, sem escrita ou vazio são recusados', async () => {
      await conectarGithub();
      github.criarRepo('octocat', 'sem-push', { push: false });
      github.criarRepo('octocat', 'vazio', { vazio: true });

      const casos = [
        ['outra-pessoa/repo', 400, 'repositorio_de_outra_conta'],
        ['octocat/nao-existe', 404, 'repositorio_nao_encontrado'],
        ['octocat/sem-push', 403, 'github_sem_permissao'],
        ['octocat/vazio', 400, 'repositorio_vazio'],
      ];
      for (const [nomeCompleto, status, codigo] of casos) {
        const res = await post('/api/ai/gerar-codigo', { projetoId, repositorio: { tipo: 'existente', nome_completo: nomeCompleto } });
        expect([nomeCompleto, res.status, res.body.codigo]).toEqual([nomeCompleto, status, codigo]);
      }
      expect(chatJson).not.toHaveBeenCalled();
    });

    it('token revogado no GitHub responde 412 e remove a conexão salva', async () => {
      await conectarGithub();
      globalThis.fetch = async () => new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });

      const res = await post('/api/ai/gerar-codigo', { projetoId, repositorio: { tipo: 'novo', nome: 'jogo' } });

      expect(res.status).toBe(412);
      expect(res.body.codigo).toBe('github_token_invalido');
      expect(await conexaoRepository.buscarTokenDaConexao(usuarioId)).toBeNull();
    });
  });

  describe('publicação ao final da geração', () => {
    it('repositório NOVO: cria, publica os arquivos num commit e registra no documento', async () => {
      await conectarGithub();

      const inicio = await post('/api/ai/gerar-codigo', {
        projetoId,
        repositorio: { tipo: 'novo', nome: 'jogo-da-velha', privado: false },
      });
      expect(inicio.status).toBe(202);
      expect(inicio.body.repositorio).toEqual({ tipo: 'novo', nome_completo: 'octocat/jogo-da-velha', privado: false });

      const job = await esperarJob(inicio.body.jobId);
      expect(job.status).toBe('done');
      expect(job.result.github).toMatchObject({ ok: true, publicados: 2, ignorados: [] });
      expect(job.result.github.repositorio).toMatchObject({
        url: 'https://github.com/octocat/jogo-da-velha',
        branch: 'main',
        privado: false,
      });

      const repo = github.repo('octocat', 'jogo-da-velha');
      expect(repo.commits).toHaveLength(1);
      expect(repo.arvores[0].tree.map((e) => e.path).sort()).toEqual(['index.html', 'src/regras.js']);
      expect(repo.branches.get('main')).toBe(repo.commits[0].sha);

      const doc = await lerDocumento(job.result.documento.id);
      expect(doc.arquivo_url).toBe('https://github.com/octocat/jogo-da-velha');
      expect(doc.conteudo_json.repositorio.commit_sha).toBe(repo.commits[0].sha);
    });

    it('repositório EXISTENTE: publica num branch novo e não mexe no main', async () => {
      await conectarGithub();
      const repo = github.criarRepo('octocat', 'meu-site');

      const inicio = await post('/api/ai/gerar-codigo', {
        projetoId,
        repositorio: { tipo: 'existente', nome_completo: 'octocat/meu-site' },
      });
      expect(inicio.status).toBe(202);
      const branch = inicio.body.repositorio.branch;
      expect(branch.startsWith(PREFIXO_BRANCH)).toBe(true);

      const job = await esperarJob(inicio.body.jobId);
      expect(job.result.github.ok).toBe(true);
      expect(job.result.github.repositorio.branch).toBe(branch);
      expect(job.result.github.repositorio.branch_url).toBe(`https://github.com/octocat/meu-site/tree/${branch}`);

      expect(repo.branches.get('main')).toBe('commit-inicial'); // intacto
      expect(repo.branches.get(branch)).toBe(repo.commits[0].sha);
      expect(repo.commits[0].parents).toEqual(['commit-inicial']);
    });

    it('falha no envio NÃO derruba o job: o código fica salvo e o erro vai em result.github', async () => {
      await conectarGithub();
      github.estado.falhas.add('commit');

      const inicio = await post('/api/ai/gerar-codigo', { projetoId, repositorio: { tipo: 'novo', nome: 'jogo' } });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('done');
      expect(job.result.github.ok).toBe(false);
      expect(job.result.github.message).toContain('Publicar no GitHub');
      expect(job.result.github.repositorio_url).toBe('https://github.com/octocat/jogo');

      const doc = await lerDocumento(job.result.documento.id);
      expect(doc.arquivo_url).toBe('codigo-fonte://pendente');
      // O repositório criado fica registrado para o botão reaproveitar.
      expect(doc.conteudo_json.repositorio).toMatchObject({ owner: 'octocat', nome: 'jogo', commit_sha: null });
    });

    it('sem `repositorio` continua como antes (só salva no sistema) e registra o uso de tokens', async () => {
      const inicio = await post('/api/ai/gerar-codigo', { projetoId });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('done');
      expect(job.result.github).toBeNull();
      expect(job.result.uso).toMatchObject({ chamadas: 2, input_tokens: 200, output_tokens: 100, cache_read_input_tokens: 160 });
      expect(github.estado.chamadas).toHaveLength(0);

      const doc = await lerDocumento(job.result.documento.id);
      expect(doc.conteudo_json.uso_ia).toMatchObject({ chamadas: 2, leituras: 0 });
    });
  });

  describe('workflow do GitHub Actions (CI)', () => {
    const PLANO_NODE = {
      ...PLANO,
      stack: ['Node.js', 'Jest'],
      camadas: [
        { nome: 'Base', arquivos: [{ caminho: 'src/regras.js', descricao: 'Regras', depende_de: [] }] },
        {
          nome: 'Projeto',
          arquivos: [
            { caminho: 'package.json', descricao: 'Manifesto', depende_de: [] },
            { caminho: 'tests/regras.test.js', descricao: 'Testes', depende_de: ['src/regras.js'] },
          ],
        },
      ],
    };
    const CONTEUDOS_NODE = {
      'src/regras.js': 'module.exports = { jogar() { return 1; } };',
      'package.json': JSON.stringify({ name: 'jogo', scripts: { start: 'node src/regras.js', test: 'jest' } }, null, 2),
      'tests/regras.test.js': "test('joga', () => expect(require('../src/regras').jogar()).toBe(1));",
    };

    beforeEach(() => {
      chatJson.mockResolvedValue(PLANO_NODE);
      chatText.mockImplementation(async ({ user }) => ({
        texto: CONTEUDOS_NODE[/- Caminho: (.+)\n/.exec(user)[1].trim()],
        stopReason: 'end_turn',
      }));
    });

    const CAMINHO_CI = '.github/workflows/fabrica-ci.yml';

    it('com o escopo "workflow", publica o fabrica-ci.yml junto, sem ele entrar no documento', async () => {
      await conectarGithub('repo,workflow');

      const inicio = await post('/api/ai/gerar-codigo', { projetoId, repositorio: { tipo: 'novo', nome: 'jogo-ci' } });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.result.github).toMatchObject({
        ok: true,
        publicados: 3,
        ci: { incluido: true, caminho: CAMINHO_CI, projetos: [{ pasta: '.', stack: 'node' }] },
      });
      const arvore = github.repo('octocat', 'jogo-ci').arvores[0].tree;
      const ci = arvore.find((e) => e.path === CAMINHO_CI);
      expect(ci.content).toContain('npm install');
      expect(ci.content).toContain('run: npm test');

      const doc = await lerDocumento(job.result.documento.id);
      expect(doc.conteudo_json.arquivos.map((a) => a.caminho)).not.toContain(CAMINHO_CI);
    });

    it('conexão antiga (só "repo"): publica sem o workflow e explica como incluir', async () => {
      await conectarGithub('repo');

      const inicio = await post('/api/ai/gerar-codigo', { projetoId, repositorio: { tipo: 'novo', nome: 'jogo-sem-ci' } });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.result.github.ok).toBe(true);
      expect(job.result.github.ci.incluido).toBe(false);
      expect(job.result.github.ci.motivo).toContain('conecte o GitHub de novo');
      const caminhos = github.repo('octocat', 'jogo-sem-ci').arvores[0].tree.map((e) => e.path);
      expect(caminhos).not.toContain(CAMINHO_CI);
    });

    it('GitHub recusa o workflow mesmo com o escopo: envia o código sem ele e não falha', async () => {
      await conectarGithub('repo,workflow');
      github.estado.falhas.add('workflow');

      const inicio = await post('/api/ai/gerar-codigo', { projetoId, repositorio: { tipo: 'novo', nome: 'jogo-recusado' } });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.result.github.ok).toBe(true);
      expect(job.result.github.ci).toMatchObject({ incluido: false });
      const repo = github.repo('octocat', 'jogo-recusado');
      expect(repo.commits).toHaveLength(1);
      expect(repo.arvores[0].tree.map((e) => e.path).sort()).toEqual(['package.json', 'src/regras.js', 'tests/regras.test.js']);
    });

    it('"Publicar no GitHub" de um documento também leva o workflow', async () => {
      const gerado = await esperarJob((await post('/api/ai/gerar-codigo', { projetoId })).body.jobId);
      await conectarGithub('repo,workflow');

      const res = await post(`/api/documentos/${gerado.result.documento.id}/publicar-github`, { nomeRepo: 'jogo-botao' });

      expect(res.status).toBe(200);
      expect(res.body.ci).toMatchObject({ incluido: true, caminho: CAMINHO_CI });
      const caminhos = github.repo('octocat', 'jogo-botao').arvores[0].tree.map((e) => e.path);
      expect(caminhos).toContain(CAMINHO_CI);
    });
  });

  describe('GET /api/github/repositorios', () => {
    it('lista só os repositórios em que a conta pode escrever', async () => {
      await conectarGithub();
      github.criarRepo('octocat', 'pode');
      github.criarRepo('octocat', 'so-leitura', { push: false });

      const res = await get('/api/github/repositorios');

      expect(res.status).toBe(200);
      expect(res.body.login).toBe('octocat');
      expect(res.body.repositorios.map((r) => r.nome_completo)).toEqual(['octocat/pode']);
    });

    it('sem conexão responde 412', async () => {
      const res = await get('/api/github/repositorios');
      expect(res.status).toBe(412);
    });
  });
});
