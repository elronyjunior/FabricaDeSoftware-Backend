// Refatoração de código com IA, de ponta a ponta pelas rotas: abrir a sessão,
// pedir, conflito com regra de negócio, aceitar tudo/parcial, edição manual e
// concluir com vários commits "vX.Y.Z" no GitHub.
// A IA (claudeService) é MOCKADA e o GitHub é um servidor falso em memória
// (globalThis.fetch trocado): nenhuma chamada real/paga é feita.
const crypto = require('crypto');

const TOKEN_GITHUB = 'gho_token_falso_para_testes_refatoracao';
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
const { chatText } = require('../../service/ai/claudeService');
const conexaoRepository = require('../../service/github/conexaoRepository');
const { limparSessoes } = require('../../service/refatoracao/sessaoStore');

// Com quebra de linha no fim, como o pós-processamento deixa os arquivos.
const REGRAS_JS = ['export function validar(email) {', '  return email.includes("@");', '}', '', 'export const LIMITE = 10;', ''].join(
  '\n'
);
const REGRAS_JS_NOVO = [
  'export function validar(email) {',
  '  return /^[^@]+@[^@]+$/.test(email);',
  '}',
  '',
  'export const LIMITE = 20;',
  '',
].join('\n');

const CONTEUDO_BASE = {
  formato: 'codigo',
  titulo: 'Código-Fonte - Loja',
  stack: ['JavaScript'],
  camadas: [{ nome: 'Base', arquivos: ['src/regras.js', 'index.html', 'velho.js'] }],
  arquivos: [
    { caminho: 'src/regras.js', linguagem: 'javascript', descricao: 'Regras', conteudo: REGRAS_JS, status: 'ok' },
    { caminho: 'index.html', linguagem: 'html', descricao: 'Página', conteudo: '<p>oi</p>', status: 'ok' },
    { caminho: 'velho.js', linguagem: 'javascript', descricao: 'Antigo', conteudo: 'velho', status: 'ok' },
  ],
  repositorio: null,
};

// <github-falso> - só o que a refatoração usa: conta, head do branch, árvore,
// commit e histórico de mensagens.
function criarGithubFalso() {
  const estado = { repos: new Map(), seq: 0, falharNoCommit: null };
  const json = (status, corpo) =>
    new Response(corpo === undefined ? null : JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });

  function criarRepo(owner, nome, mensagens = ['Código-fonte gerado pela Fábrica de Software']) {
    const commits = mensagens.map((message, i) => ({ sha: `antigo-${i}`, message, tree: null }));
    const repo = { owner, nome, head: commits[commits.length - 1]?.sha, commits, arvores: [] };
    estado.repos.set(`${owner}/${nome}`.toLowerCase(), repo);
    return repo;
  }

  async function fetchFalso(url, init = {}) {
    const metodo = (init.method || 'GET').toUpperCase();
    const { pathname, searchParams } = new URL(url);
    const corpo = init.body === undefined ? undefined : JSON.parse(init.body);
    const auth = String((init.headers || {}).Authorization || '');
    if (auth !== `Bearer ${TOKEN_GITHUB}`) return json(401, { message: 'Bad credentials' });
    if (metodo === 'GET' && pathname === '/user') return json(200, { id: 4242, login: 'octocat' });

    const m = pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    const repo = m && estado.repos.get(`${m[1]}/${m[2]}`.toLowerCase());
    if (!repo) return json(404, { message: 'Not Found' });
    const resto = m[3] || '';

    if (metodo === 'GET' && resto === '/commits') {
      expect(searchParams.get('sha')).toBe('main');
      return json(200, [...repo.commits].reverse().map((c) => ({ sha: c.sha, commit: { message: c.message } })));
    }
    if (resto === '/git/ref/heads/main' || resto === '/git/refs/heads/main') {
      if (metodo === 'GET') return json(200, { object: { sha: repo.head } });
      if (metodo === 'PATCH') {
        repo.head = corpo.sha;
        return json(200, {});
      }
    }
    const lido = resto.match(/^\/git\/commits\/([^/]+)$/);
    if (metodo === 'GET' && lido) return json(200, { sha: lido[1], tree: { sha: `arvore-${lido[1]}` } });
    if (metodo === 'POST' && resto === '/git/trees') {
      repo.arvores.push(corpo);
      return json(201, { sha: `arvore-nova-${(estado.seq += 1)}` });
    }
    if (metodo === 'POST' && resto === '/git/commits') {
      if (estado.falharNoCommit === repo.commits.length) return json(500, { message: 'Server Error' });
      const commit = { sha: `commit-${(estado.seq += 1)}`, message: corpo.message, tree: corpo.tree };
      repo.commits.push(commit);
      return json(201, { sha: commit.sha });
    }
    return json(404, { message: `Rota não simulada: ${metodo} ${pathname}` });
  }

  return { estado, fetch: fetchFalso, criarRepo };
}
// </github-falso>

describe('Refatoração de código com IA', () => {
  let usuarioId;
  let outroAuth;
  let projetoId;
  let outroProjetoId;
  let authHeader;
  let github;
  let fetchOriginal;
  let analise; // o que a IA "responde" na análise
  let reescritas; // caminho -> conteúdo novo

  const post = (url, corpo, auth = authHeader) => request(app).post(url).set('Authorization', auth).send(corpo);
  const get = (url, auth = authHeader) => request(app).get(url).set('Authorization', auth);
  const conectarGithub = () =>
    conexaoRepository.salvarConexao(usuarioId, { githubUserId: 4242, login: 'octocat', accessToken: TOKEN_GITHUB, scope: 'repo' });

  async function criarDocumento(conteudo = CONTEUDO_BASE) {
    const r = await pool.query(
      `INSERT INTO documentos (projeto_id, nome_do_arquivo, arquivo_url, tipo, descricao, data_criacao, conteudo_json)
       VALUES ($1, 'Código', 'codigo-fonte://pendente', 'Código-Fonte', 'x', NOW(), $2) RETURNING id`,
      [projetoId, JSON.stringify(conteudo)]
    );
    return r.rows[0].id;
  }

  async function criarRequisito(descricao, codigo, projetos) {
    const r = await pool.query(`INSERT INTO requisitos (tipo, descricao) VALUES ('Funcional', $1) RETURNING id`, [descricao]);
    for (const [i, projeto] of projetos.entries()) {
      await pool.query(
        `INSERT INTO requisitos_projeto (requisito_id, projeto_id, codigo_requisito, prioridade) VALUES ($1, $2, $3, 'alta')`,
        [r.rows[0].id, projeto, i === 0 ? codigo : `${codigo}-B`]
      );
    }
    return Number(r.rows[0].id);
  }

  async function abrir(documentoId) {
    const res = await post(`/api/codigo/${documentoId}/refatoracao`, {});
    expect(res.status).toBe(201);
    return res.body;
  }

  async function esperarPedido(sessaoId, pedidoId, timeoutMs = 10000) {
    const inicio = Date.now();
    for (;;) {
      const res = await get(`/api/refatoracao/${sessaoId}/pedidos/${pedidoId}`);
      expect(res.status).toBe(200);
      if (!['analisando', 'reescrevendo', 'aplicando_regras'].includes(res.body.status)) return res.body;
      if (Date.now() - inicio > timeoutMs) throw new Error('pedido não terminou');
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async function pedir(sessaoId, texto) {
    const res = await post(`/api/refatoracao/${sessaoId}/pedidos`, { texto });
    expect(res.status).toBe(202);
    return esperarPedido(sessaoId, res.body.id);
  }

  beforeAll(() => {
    fetchOriginal = globalThis.fetch;
  });

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    limparSessoes();

    analise = {
      pode_fazer: true,
      entendimento: 'Validar melhor o e-mail e subir o limite',
      arquivos: [{ caminho: 'src/regras.js', acao: 'alterar', o_que_mudar: 'Regex de e-mail e limite 20' }],
      regras: [],
      titulo_commit: 'Valida e-mail com regex',
      descricao_commit: 'A validação de e-mail passou a usar uma expressão regular',
    };
    reescritas = { 'src/regras.js': REGRAS_JS_NOVO, 'src/novo.js': 'export const NOVO = true;' };
    chatText.mockReset();
    chatText.mockImplementation(async ({ rotulo }) => {
      if (rotulo === 'refatoracao:analise') return { texto: JSON.stringify(analise), stopReason: 'end_turn' };
      return { texto: reescritas[rotulo], stopReason: 'end_turn' };
    });

    await limparBanco();
    const usuario = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ('Usuária', 'usuaria@fabrica.com', 'x', 'USUARIO') RETURNING id`
    );
    usuarioId = usuario.rows[0].id;
    const outro = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ('Outra', 'outra@fabrica.com', 'x', 'USUARIO') RETURNING id`
    );
    const cliente = await pool.query(
      `INSERT INTO clientes (razao_social, cnpj, email) VALUES ('Cliente', '11.111.111/0001-11', 'c@c.com') RETURNING id`
    );
    const projeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ('Loja', $1, $2) RETURNING id`,
      [cliente.rows[0].id, usuarioId]
    );
    projetoId = projeto.rows[0].id;
    const outroProjeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ('Outra loja', $1, $2) RETURNING id`,
      [cliente.rows[0].id, usuarioId]
    );
    outroProjetoId = outroProjeto.rows[0].id;
    authHeader = `Bearer ${gerarTokenTeste({ id: usuarioId, email: 'usuaria@fabrica.com', nivel: 'USUARIO' })}`;
    outroAuth = `Bearer ${gerarTokenTeste({ id: outro.rows[0].id, email: 'outra@fabrica.com', nivel: 'USUARIO' })}`;

    github = criarGithubFalso();
    globalThis.fetch = github.fetch;
  });

  afterEach(() => {
    globalThis.fetch = fetchOriginal;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    limparSessoes();
    await limparBanco();
    await pool.end();
  });

  it('abre a sessão só para documento de código', async () => {
    const outro = await pool.query(
      `INSERT INTO documentos (projeto_id, nome_do_arquivo, arquivo_url, tipo, descricao, data_criacao)
       VALUES ($1, 'Doc', 'http://x', 'Documento de Requisitos', 'x', NOW()) RETURNING id`,
      [projetoId]
    );
    expect((await post(`/api/codigo/${outro.rows[0].id}/refatoracao`, {})).status).toBe(400);
    expect((await post('/api/codigo/999999/refatoracao', {})).status).toBe(404);

    const sessao = await abrir(await criarDocumento());
    expect(sessao.arquivos.map((a) => a.caminho)).toEqual(['src/regras.js', 'index.html', 'velho.js']);
    expect(sessao.github).toEqual({ repositorio: null, pode_publicar: false });

    const arquivo = await get(`/api/refatoracao/${sessao.sessao_id}/arquivo?caminho=index.html`);
    expect(arquivo.body.conteudo).toBe('<p>oi</p>');
  });

  it('a sessão é só de quem abriu', async () => {
    const { sessao_id: id } = await abrir(await criarDocumento());

    expect((await get(`/api/refatoracao/${id}`, outroAuth)).status).toBe(404);
    expect((await post(`/api/refatoracao/${id}/pedidos`, { texto: 'x' }, outroAuth)).status).toBe(404);
    expect((await get('/api/refatoracao/nao-existe')).status).toBe(404);
  });

  it('proposta com trechos, aceite parcial por trecho e versão nova sem GitHub', async () => {
    const documentoId = await criarDocumento();
    const { sessao_id: id } = await abrir(documentoId);

    const pedido = await pedir(id, 'Valide o e-mail com regex e suba o limite para 20');
    expect(pedido.status).toBe('pronto');
    const [arquivo] = pedido.proposta.arquivos;
    expect(arquivo).toMatchObject({ caminho: 'src/regras.js', acao: 'alterar', linhas: { adicionadas: 2, removidas: 2 } });
    expect(arquivo.trechos).toHaveLength(2);

    // Só o primeiro trecho (o e-mail); o limite continua 10.
    const aplicado = await post(`/api/refatoracao/${id}/propostas/${pedido.proposta.id}/aplicar`, {
      selecao: { 'src/regras.js': [0] },
    });
    expect(aplicado.status).toBe(200);
    expect(aplicado.body.mudancas).toHaveLength(1);
    expect(aplicado.body.mudanca.descricao).toContain('aplicado em parte');

    const lido = await get(`/api/refatoracao/${id}/arquivo?caminho=src/regras.js`);
    expect(lido.body.conteudo).toContain('test(email)');
    expect(lido.body.conteudo).toContain('LIMITE = 10');

    // Aplicar de novo a mesma proposta não vale.
    const repetido = await post(`/api/refatoracao/${id}/propostas/${pedido.proposta.id}/aplicar`, { selecao: 'tudo' });
    expect(repetido.status).toBe(409);

    const fim = await post(`/api/refatoracao/${id}/concluir`, { publicar: true });
    expect(fim.status).toBe(201);
    expect(fim.body.github).toMatchObject({ publicado: false, commits: [], repositorio: null });

    const novo = await pool.query('SELECT tipo, conteudo_json FROM documentos WHERE id = $1', [fim.body.documento.id]);
    expect(novo.rows[0].tipo).toBe('Código-Fonte');
    expect(novo.rows[0].conteudo_json.origem).toMatchObject({ tipo: 'refatoracao', documento_base_id: Number(documentoId) });
    expect(novo.rows[0].conteudo_json.arquivos.find((a) => a.caminho === 'src/regras.js').conteudo).toContain('LIMITE = 10');

    // A versão base não muda e a sessão acaba.
    const base = await pool.query('SELECT conteudo_json FROM documentos WHERE id = $1', [documentoId]);
    expect(base.rows[0].conteudo_json.arquivos[0].conteudo).toBe(REGRAS_JS);
    expect((await get(`/api/refatoracao/${id}`)).status).toBe(404);
  });

  it('um pedido por vez e proposta recusada não vira mudança', async () => {
    const { sessao_id: id } = await abrir(await criarDocumento());
    let liberar;
    chatText.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          liberar = () => resolve({ texto: JSON.stringify(analise), stopReason: 'end_turn' });
        })
    );

    const primeiro = await post(`/api/refatoracao/${id}/pedidos`, { texto: 'Primeiro' });
    const segundo = await post(`/api/refatoracao/${id}/pedidos`, { texto: 'Segundo' });
    expect(segundo.status).toBe(409);
    expect(segundo.body.codigo).toBe('pedido_em_andamento');

    // A análise roda em segundo plano: sob carga, pode ainda não ter chegado à IA.
    for (let i = 0; !liberar && i < 400; i += 1) await new Promise((r) => setTimeout(r, 25));
    liberar();
    const pronto = await esperarPedido(id, primeiro.body.id);
    const recusada = await post(`/api/refatoracao/${id}/propostas/${pronto.proposta.id}/recusar`, {});
    expect(recusada.body.proposta.status).toBe('recusada');

    const semMudancas = await post(`/api/refatoracao/${id}/concluir`, { publicar: false });
    expect(semMudancas.status).toBe(400);
    expect(semMudancas.body.codigo).toBe('sem_mudancas');
  });

  it('conflito com regra de negócio: mostra a regra e só refatora depois de confirmar', async () => {
    const exclusivo = await criarRequisito('O limite de itens é 10', 'RF-001', [projetoId]);
    const compartilhado = await criarRequisito('E-mail precisa ter @', 'RF-002', [projetoId, outroProjetoId]);
    analise.regras = [
      { tipo: 'alterar', requisito_id: exclusivo, texto_proposto: 'O limite de itens é 20', motivo: 'Pedido' },
      { tipo: 'alterar', requisito_id: compartilhado, texto_proposto: 'E-mail validado por regex', motivo: 'Pedido' },
      { tipo: 'novo', tipo_requisito: 'Funcional', texto_proposto: 'Mostrar erro de e-mail inválido', motivo: 'Novo' },
    ];
    const { sessao_id: id } = await abrir(await criarDocumento());

    const pedido = await pedir(id, 'Limite 20 e regex no e-mail');
    expect(pedido.status).toBe('conflito');
    expect(pedido.regras[0]).toMatchObject({ codigo: 'RF-001', texto_atual: 'O limite de itens é 10', texto_proposto: 'O limite de itens é 20' });
    expect(pedido.proposta).toBeNull();
    // Nada foi reescrito ainda: só a análise chamou a IA.
    expect(chatText).toHaveBeenCalledTimes(1);

    // Enquanto espera a confirmação, não aceita outro pedido.
    expect((await post(`/api/refatoracao/${id}/pedidos`, { texto: 'Outro' })).status).toBe(409);

    const confirmado = await post(`/api/refatoracao/${id}/pedidos/${pedido.id}/confirmar-regras`, {});
    expect(confirmado.status).toBe(202);
    const pronto = await esperarPedido(id, pedido.id);
    expect(pronto.status).toBe('pronto');
    expect(pronto.regras_aplicadas.map((r) => r.tipo)).toEqual(['alterado', 'separado', 'criado']);

    // Exclusivo: texto trocado no lugar.
    const r1 = await pool.query('SELECT descricao FROM requisitos WHERE id = $1', [exclusivo]);
    expect(r1.rows[0].descricao).toBe('O limite de itens é 20');
    // Compartilhado: o outro projeto continua com o texto antigo.
    const r2 = await pool.query(
      `SELECT rp.projeto_id, r.descricao FROM requisitos_projeto rp JOIN requisitos r ON r.id = rp.requisito_id
       WHERE rp.codigo_requisito IN ('RF-002', 'RF-002-B') ORDER BY rp.projeto_id`
    );
    expect(r2.rows.map((l) => [Number(l.projeto_id), l.descricao])).toEqual([
      [Number(projetoId), 'E-mail validado por regex'],
      [Number(outroProjetoId), 'E-mail precisa ter @'],
    ]);
    // Novo: próximo código livre.
    const r3 = await pool.query(
      `SELECT rp.codigo_requisito FROM requisitos_projeto rp JOIN requisitos r ON r.id = rp.requisito_id
       WHERE r.descricao = 'Mostrar erro de e-mail inválido'`
    );
    expect(r3.rows[0].codigo_requisito).toBe('RF-003');
  });

  it('cancelar o conflito não mexe nos requisitos', async () => {
    const exclusivo = await criarRequisito('O limite de itens é 10', 'RF-001', [projetoId]);
    analise.regras = [{ tipo: 'alterar', requisito_id: exclusivo, texto_proposto: 'O limite é 20' }];
    const { sessao_id: id } = await abrir(await criarDocumento());

    const pedido = await pedir(id, 'Limite 20');
    const cancelado = await post(`/api/refatoracao/${id}/pedidos/${pedido.id}/cancelar`, {});
    expect(cancelado.body.status).toBe('cancelado');

    const r = await pool.query('SELECT descricao FROM requisitos WHERE id = $1', [exclusivo]);
    expect(r.rows[0].descricao).toBe('O limite de itens é 10');
    // Livre para outro pedido.
    analise.regras = [];
    expect((await pedir(id, 'Só a regex')).status).toBe('pronto');
  });

  it('vários commits vX.Y.Z no repositório da versão base, com remoção', async () => {
    await conectarGithub();
    const repo = github.criarRepo('octocat', 'loja', ['Código-fonte gerado', 'v0.1.4\n\nAjuste anterior']);
    const documentoId = await criarDocumento({
      ...CONTEUDO_BASE,
      repositorio: {
        url: 'https://github.com/octocat/loja',
        owner: 'octocat',
        nome: 'loja',
        privado: true,
        branch: 'main',
        commit_sha: 'antigo-1',
        publicado_em: '2026-11-30T00:00:00Z',
      },
    });
    const sessao = await abrir(documentoId);
    const id = sessao.sessao_id;
    expect(sessao.github.pode_publicar).toBe(true);

    // 1) proposta da IA com um arquivo alterado e um criado, aceita toda
    analise.arquivos.push({ caminho: 'src/novo.js', acao: 'criar', o_que_mudar: 'Novo módulo' });
    const pedido = await pedir(id, 'Regex no e-mail e um módulo novo');
    expect(pedido.proposta.arquivos.map((a) => a.acao)).toEqual(['alterar', 'criar']);
    await post(`/api/refatoracao/${id}/propostas/${pedido.proposta.id}/aplicar`, { selecao: 'tudo' });
    // 2) edição manual
    await post(`/api/refatoracao/${id}/edicao-manual`, { caminho: 'index.html', conteudo: '<p>olá</p>', titulo: 'Corrige saudação' });
    // 3) remoção
    const removido = await post(`/api/refatoracao/${id}/edicao-manual`, { caminho: 'velho.js', remover: true });
    expect(removido.body.arquivos.map((a) => a.caminho)).not.toContain('velho.js');

    const fim = await post(`/api/refatoracao/${id}/concluir`, { publicar: true });

    expect(fim.status).toBe(201);
    expect(fim.body.github.erro).toBeNull();
    expect(fim.body.github.commits.map((c) => c.versao)).toEqual(['v0.1.5', 'v0.1.6', 'v0.1.7']);
    const novos = repo.commits.slice(2);
    expect(novos.map((c) => c.message)).toEqual([
      'v0.1.5\n\nValida e-mail com regex. A validação de e-mail passou a usar uma expressão regular.',
      'v0.1.6\n\nCorrige saudação. O arquivo index.html foi editado à mão.',
      'v0.1.7\n\nRemoção de velho.js. O arquivo velho.js foi removido à mão.',
    ]);
    expect(repo.arvores[0].tree.map((e) => e.path)).toEqual(['src/regras.js', 'src/novo.js']);
    expect(repo.arvores[2].tree).toEqual([{ path: 'velho.js', mode: '100644', type: 'blob', sha: null }]);

    const doc = await pool.query('SELECT arquivo_url, conteudo_json FROM documentos WHERE id = $1', [fim.body.documento.id]);
    expect(doc.rows[0].arquivo_url).toBe('https://github.com/octocat/loja');
    expect(doc.rows[0].conteudo_json.repositorio).toMatchObject({ owner: 'octocat', nome: 'loja', commit_sha: repo.head });
    expect(doc.rows[0].conteudo_json.arquivos.map((a) => a.caminho)).toEqual(['src/regras.js', 'index.html', 'src/novo.js']);
  });

  it('falha no meio do envio: versão salva e marcada como envio não concluído', async () => {
    await conectarGithub();
    const repo = github.criarRepo('octocat', 'loja');
    github.estado.falharNoCommit = 2; // o segundo commit novo falha
    const documentoId = await criarDocumento({
      ...CONTEUDO_BASE,
      repositorio: { url: 'https://github.com/octocat/loja', owner: 'octocat', nome: 'loja', branch: 'main', commit_sha: 'antigo-0' },
    });
    const { sessao_id: id } = await abrir(documentoId);
    await post(`/api/refatoracao/${id}/edicao-manual`, { caminho: 'index.html', conteudo: '<p>1</p>' });
    await post(`/api/refatoracao/${id}/edicao-manual`, { caminho: 'velho.js', conteudo: 'novo' });

    const fim = await post(`/api/refatoracao/${id}/concluir`, { publicar: true });

    expect(fim.status).toBe(201);
    expect(fim.body.github.publicado).toBe(false);
    expect(fim.body.github.erro).toBeTruthy();
    expect(repo.commits.map((c) => c.message.split('\n')[0])).toEqual(['Código-fonte gerado pela Fábrica de Software', 'v0.1.1']);
    const doc = await pool.query('SELECT conteudo_json FROM documentos WHERE id = $1', [fim.body.documento.id]);
    expect(doc.rows[0].conteudo_json.repositorio).toMatchObject({ commit_sha: null, publicado_em: null });
  });

  it('versão com prévia no GitHub Pages: a IA recebe o endereço e a orientação para não quebrá-la', async () => {
    const documentoId = await criarDocumento({
      ...CONTEUDO_BASE,
      repositorio: {
        url: 'https://github.com/octocat/loja',
        owner: 'octocat',
        nome: 'loja',
        branch: 'main',
        commit_sha: 'x',
        pages_url: 'https://octocat.github.io/loja/',
      },
    });
    const { sessao_id: id } = await abrir(documentoId);
    const pedido = await post(`/api/refatoracao/${id}/pedidos`, { texto: 'Valide o e-mail' });
    await esperarPedido(id, pedido.body.id);

    const prompts = chatText.mock.calls.map(([p]) => [p.rotulo, `${p.user || ''}${p.userFixo || ''}`]);
    const daAnalise = prompts.find(([rotulo]) => rotulo === 'refatoracao:analise')[1];
    expect(daAnalise).toContain('PRÉVIA NO GITHUB PAGES');
    expect(daAnalise).toContain('https://octocat.github.io/loja/');
    // Cada arquivo reescrito também.
    expect(prompts.filter(([rotulo]) => rotulo !== 'refatoracao:analise').every(([, texto]) => texto.includes('PRÉVIA NO GITHUB PAGES'))).toBe(true);
  });

  it('sem conta do GitHub conectada a versão é salva e o erro explica', async () => {
    const documentoId = await criarDocumento({
      ...CONTEUDO_BASE,
      repositorio: { url: 'https://github.com/octocat/loja', owner: 'octocat', nome: 'loja', branch: 'main', commit_sha: 'x' },
    });
    const { sessao_id: id } = await abrir(documentoId);
    await post(`/api/refatoracao/${id}/edicao-manual`, { caminho: 'index.html', conteudo: '<p>1</p>' });

    const fim = await post(`/api/refatoracao/${id}/concluir`, { publicar: true });

    expect(fim.status).toBe(201);
    expect(fim.body.github.erro).toContain('Conecte sua conta do GitHub');
    expect(fim.body.documento.id).toBeTruthy();
  });

  it('descartar a sessão apaga tudo', async () => {
    const { sessao_id: id } = await abrir(await criarDocumento());
    await post(`/api/refatoracao/${id}/edicao-manual`, { caminho: 'index.html', conteudo: '<p>1</p>' });

    expect((await request(app).delete(`/api/refatoracao/${id}`).set('Authorization', authHeader)).status).toBe(204);
    expect((await get(`/api/refatoracao/${id}`)).status).toBe(404);
  });
});
