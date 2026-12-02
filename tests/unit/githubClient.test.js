// Configuração falsa e fetch falso: nada aqui usa rede, banco ou .env. A
// configuração (config/env) e o globalThis.fetch são lidos pelo cliente na hora
// de cada chamada, então os testes conseguem trocar os dois.
jest.mock('../../config/env', () => ({
  github: {
    clientId: 'client-id-falso',
    clientSecret: 'client-secret-falso',
    redirectUri: 'http://localhost:3000/api/github/oauth/callback',
    tokenEncKey: null,
  },
}));

const client = require('../../service/github/githubClient');
const { github } = require('../../config/env');

const { GithubError } = client;

const API = 'https://api.github.com';
const URL_TOKEN_OAUTH = 'https://github.com/login/oauth/access_token';
const TOKEN = 'gho_token_falso_123';
const CONFIG_ORIGINAL = { ...github };

const rota = (metodo, caminho) => `${metodo} ${API}${caminho}`;

function json(status, corpo, cabecalhos = {}) {
  return new Response(corpo === undefined ? null : JSON.stringify(corpo), { status, headers: cabecalhos });
}

let fetchOriginal;
let inesperadas;

// roteiro: { 'METODO url-completa': fábrica | [fábrica, fábrica, ...] }. Uma
// fábrica devolve uma Response nova a cada chamada. Com uma lista, cada chamada
// usa a próxima; a última se repete. Devolve a lista de chamadas feitas.
function instalarFetch(roteiro) {
  const filas = new Map(
    Object.entries(roteiro).map(([chave, valor]) => [chave, Array.isArray(valor) ? [...valor] : [valor]])
  );
  const chamadas = [];

  globalThis.fetch = jest.fn(async (url, init = {}) => {
    const metodo = (init.method || 'GET').toUpperCase();
    const chave = `${metodo} ${url}`;
    chamadas.push({
      metodo,
      url,
      caminho: url.startsWith(API) ? url.slice(API.length) : url,
      corpo: init.body === undefined ? undefined : JSON.parse(init.body),
      cabecalhos: init.headers,
      signal: init.signal,
    });

    const fila = filas.get(chave);
    if (!fila) {
      inesperadas.push(chave);
      throw new Error(`fetch inesperado: ${chave}`);
    }
    const fabrica = fila.length > 1 ? fila.shift() : fila[0];
    return fabrica(init);
  });

  return chamadas;
}

beforeEach(() => {
  fetchOriginal = globalThis.fetch;
  inesperadas = [];
});

afterEach(() => {
  globalThis.fetch = fetchOriginal;
  Object.assign(github, CONFIG_ORIGINAL);
  expect(inesperadas).toEqual([]);
});

// Falha de transporte (sem resposta HTTP): rede caiu, DNS, timeout...
function erroDeRede(nome = 'TypeError', mensagem = 'fetch failed') {
  return Object.assign(new Error(mensagem), { name: nome });
}

describe('GithubError', () => {
  it('é um Error com status e codigo (padrão github_erro, sem status)', () => {
    const padrao = new GithubError('algo deu errado');
    expect(padrao).toBeInstanceOf(Error);
    expect(padrao.name).toBe('GithubError');
    expect(padrao.message).toBe('algo deu errado');
    expect(padrao.status).toBeNull();
    expect(padrao.codigo).toBe('github_erro');

    const completo = new GithubError('sem acesso', { status: 403, codigo: 'github_sem_permissao' });
    expect(completo.status).toBe(403);
    expect(completo.codigo).toBe('github_sem_permissao');
  });
});

describe('montarUrlAutorizacao', () => {
  it('monta a URL de autorização com client_id, redirect_uri, scope="repo workflow" e state', () => {
    const url = new URL(client.montarUrlAutorizacao('state-abc'));

    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client-id-falso',
      redirect_uri: 'http://localhost:3000/api/github/oauth/callback',
      scope: 'repo workflow',
      state: 'state-abc',
    });
  });

  it('codifica os parâmetros corretamente', () => {
    const state = 'a+b/c=d&e f';
    const bruta = client.montarUrlAutorizacao(state);

    expect(bruta).toContain('redirect_uri=http%3A%2F%2Flocalhost%3A3000%2Fapi%2Fgithub%2Foauth%2Fcallback');
    expect(new URL(bruta).searchParams.get('state')).toBe(state);
  });

  it('lê a configuração na hora da chamada', () => {
    github.clientId = 'outro-client-id';

    expect(new URL(client.montarUrlAutorizacao('s')).searchParams.get('client_id')).toBe('outro-client-id');
  });

  it('lança GithubError (github_nao_configurado) se faltar o client id', () => {
    github.clientId = null;

    expect(() => client.montarUrlAutorizacao('s')).toThrow(GithubError);
    expect(() => client.montarUrlAutorizacao('s')).toThrow(expect.objectContaining({ codigo: 'github_nao_configurado' }));
  });
});

describe('trocarCodePorToken', () => {
  it('troca o code pelo token e devolve { accessToken, scope }', async () => {
    const chamadas = instalarFetch({
      [`POST ${URL_TOKEN_OAUTH}`]: () => json(200, { access_token: TOKEN, scope: 'repo', token_type: 'bearer' }),
    });

    const resultado = await client.trocarCodePorToken('code-abc');

    expect(resultado).toEqual({ accessToken: TOKEN, scope: 'repo' });
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0].corpo).toEqual({
      client_id: 'client-id-falso',
      client_secret: 'client-secret-falso',
      code: 'code-abc',
      redirect_uri: 'http://localhost:3000/api/github/oauth/callback',
    });
    expect(chamadas[0].cabecalhos.Accept).toBe('application/json');
    expect(chamadas[0].cabecalhos['Content-Type']).toBe('application/json');
    expect(chamadas[0].cabecalhos['User-Agent']).toBe('fabrica-de-software');
    expect(chamadas[0].signal).toBeInstanceOf(AbortSignal);
  });

  it('aceita resposta sem scope', async () => {
    instalarFetch({ [`POST ${URL_TOKEN_OAUTH}`]: () => json(200, { access_token: TOKEN }) });

    await expect(client.trocarCodePorToken('code-abc')).resolves.toEqual({ accessToken: TOKEN, scope: '' });
  });

  it('transforma { error } em corpo 200 (falha do GitHub) em GithubError', async () => {
    instalarFetch({
      [`POST ${URL_TOKEN_OAUTH}`]: () =>
        json(200, {
          error: 'bad_verification_code',
          error_description: 'The code passed is incorrect or expired.',
        }),
    });

    const erro = await client.trocarCodePorToken('code-vencido').catch((e) => e);

    expect(erro).toBeInstanceOf(GithubError);
    expect(erro.codigo).toBe('github_erro');
    // A mensagem é nossa, em português: não repassa o corpo cru do GitHub nem o code.
    expect(erro.message).not.toMatch(/bad_verification_code|incorrect or expired/);
    expect(erro.message).not.toContain('code-vencido');
  });

  it('falha quando a resposta não traz access_token', async () => {
    instalarFetch({ [`POST ${URL_TOKEN_OAUTH}`]: () => json(200, { token_type: 'bearer' }) });

    await expect(client.trocarCodePorToken('code-abc')).rejects.toBeInstanceOf(GithubError);
  });

  it('falha quando o GitHub responde com erro HTTP', async () => {
    instalarFetch({ [`POST ${URL_TOKEN_OAUTH}`]: () => json(503, { message: 'indisponível' }) });

    const erro = await client.trocarCodePorToken('code-abc').catch((e) => e);

    expect(erro).toBeInstanceOf(GithubError);
    expect(erro.status).toBe(503);
  });

  it('falha com GithubError quando a rede cai e não vaza o client secret', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(erroDeRede('TypeError', 'fetch failed client-secret-falso'));

    const erro = await client.trocarCodePorToken('code-abc').catch((e) => e);

    expect(erro).toBeInstanceOf(GithubError);
    expect(erro.status).toBeNull();
    expect(erro.message).not.toContain('client-secret-falso');
  });

  it('lança github_nao_configurado sem client id/secret, sem chamar o GitHub', async () => {
    github.clientSecret = null;
    globalThis.fetch = jest.fn();

    await expect(client.trocarCodePorToken('code-abc')).rejects.toMatchObject({ codigo: 'github_nao_configurado' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('buscarUsuarioAutenticado', () => {
  it('devolve { id, login } e manda os cabeçalhos padrão da API', async () => {
    const chamadas = instalarFetch({
      [rota('GET', '/user')]: () => json(200, { id: 4242, login: 'octocat', email: 'segredo@exemplo.com' }),
    });

    const usuario = await client.buscarUsuarioAutenticado(TOKEN);

    expect(usuario).toEqual({ id: 4242, login: 'octocat' });
    expect(chamadas[0].metodo).toBe('GET');
    expect(chamadas[0].cabecalhos).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'fabrica-de-software',
    });
    expect(chamadas[0].signal).toBeInstanceOf(AbortSignal);
    expect(chamadas[0].signal.aborted).toBe(false);
  });

  it('traduz 401 em github_token_invalido', async () => {
    instalarFetch({ [rota('GET', '/user')]: () => json(401, { message: 'Bad credentials' }) });

    const erro = await client.buscarUsuarioAutenticado(TOKEN).catch((e) => e);

    expect(erro).toBeInstanceOf(GithubError);
    expect(erro.codigo).toBe('github_token_invalido');
    expect(erro.status).toBe(401);
    expect(erro.message).not.toContain(TOKEN);
    expect(erro.message).not.toContain('Bad credentials');
  });

  it('traduz 403 em github_sem_permissao', async () => {
    instalarFetch({ [rota('GET', '/user')]: () => json(403, { message: 'Forbidden' }) });

    await expect(client.buscarUsuarioAutenticado(TOKEN)).rejects.toMatchObject({
      codigo: 'github_sem_permissao',
      status: 403,
    });
  });

  it('não confunde limite de requisições (403/429) com falta de permissão', async () => {
    instalarFetch({
      [rota('GET', '/user')]: [
        () => json(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' }),
        () => json(403, { message: 'You have exceeded a secondary rate limit.' }),
        () => json(429, { message: 'Too Many Requests' }),
      ],
    });

    for (const status of [403, 403, 429]) {
      const erro = await client.buscarUsuarioAutenticado(TOKEN).catch((e) => e);
      expect(erro.codigo).toBe('github_erro');
      expect(erro.status).toBe(status);
      expect(erro.message).toMatch(/limitou/);
    }
  });

  it('traduz erros 5xx em github_erro com mensagem de indisponibilidade', async () => {
    instalarFetch({ [rota('GET', '/user')]: () => json(502, '<html>Bad Gateway</html>') });

    const erro = await client.buscarUsuarioAutenticado(TOKEN).catch((e) => e);

    expect(erro).toMatchObject({ codigo: 'github_erro', status: 502 });
    expect(erro.message).toMatch(/indisponível/);
  });

  it('falha com GithubError quando a resposta não tem id/login', async () => {
    instalarFetch({ [rota('GET', '/user')]: () => json(200, { name: 'sem id' }) });

    await expect(client.buscarUsuarioAutenticado(TOKEN)).rejects.toBeInstanceOf(GithubError);
  });

  it('trata corpo que não é JSON como vazio, sem quebrar', async () => {
    instalarFetch({ [rota('GET', '/user')]: () => new Response('<html>oops</html>', { status: 500 }) });

    await expect(client.buscarUsuarioAutenticado(TOKEN)).rejects.toMatchObject({ codigo: 'github_erro', status: 500 });
  });

  it('traduz falha de rede e timeout em GithubError sem status', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(erroDeRede('TypeError', `fetch failed ${TOKEN}`));
    const rede = await client.buscarUsuarioAutenticado(TOKEN).catch((e) => e);
    expect(rede).toBeInstanceOf(GithubError);
    expect(rede.status).toBeNull();
    expect(rede.codigo).toBe('github_erro');
    expect(rede.message).not.toContain(TOKEN);

    globalThis.fetch = jest.fn().mockRejectedValue(erroDeRede('TimeoutError', 'The operation timed out'));
    const timeout = await client.buscarUsuarioAutenticado(TOKEN).catch((e) => e);
    expect(timeout).toBeInstanceOf(GithubError);
    expect(timeout.message).toMatch(/demorou demais/);
  });

  it('resolve o fetch na hora da chamada (usa o que estiver em globalThis.fetch)', async () => {
    const primeiro = jest.fn().mockResolvedValue(json(200, { id: 1, login: 'um' }));
    const segundo = jest.fn().mockResolvedValue(json(200, { id: 2, login: 'dois' }));

    globalThis.fetch = primeiro;
    expect((await client.buscarUsuarioAutenticado(TOKEN)).login).toBe('um');

    globalThis.fetch = segundo;
    expect((await client.buscarUsuarioAutenticado(TOKEN)).login).toBe('dois');
  });
});

describe('revogarAutorizacao', () => {
  it('chama DELETE /applications/{client_id}/grant com Basic auth e o token no corpo', async () => {
    const chamadas = instalarFetch({
      [rota('DELETE', '/applications/client-id-falso/grant')]: () => json(204),
    });

    const revogou = await client.revogarAutorizacao(TOKEN);

    expect(revogou).toBe(true);
    expect(chamadas).toHaveLength(1);
    const esperado = Buffer.from('client-id-falso:client-secret-falso').toString('base64');
    expect(chamadas[0].cabecalhos.Authorization).toBe(`Basic ${esperado}`);
    expect(chamadas[0].cabecalhos.Accept).toBe('application/vnd.github+json');
    expect(chamadas[0].corpo).toEqual({ access_token: TOKEN });
  });

  it('NUNCA lança: se o fetch falha, devolve false', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(erroDeRede());

    await expect(client.revogarAutorizacao(TOKEN)).resolves.toBe(false);
  });

  it('NUNCA lança: se o GitHub responde com erro, devolve false', async () => {
    instalarFetch({
      [rota('DELETE', '/applications/client-id-falso/grant')]: [
        () => json(404, { message: 'Not Found' }),
        () => json(401, { message: 'Bad credentials' }),
        () => json(500, { message: 'erro' }),
      ],
    });

    for (let i = 0; i < 3; i += 1) {
      await expect(client.revogarAutorizacao(TOKEN)).resolves.toBe(false);
    }
  });

  it('NUNCA lança nem para entradas estranhas, e sem configuração nem chama o GitHub', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue(json(204));

    await expect(client.revogarAutorizacao(undefined)).resolves.toBe(false);
    await expect(client.revogarAutorizacao('')).resolves.toBe(false);

    github.clientSecret = null;
    await expect(client.revogarAutorizacao(TOKEN)).resolves.toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('repositorioExiste', () => {
  it('devolve true quando o repositório existe (200) e false quando não existe (404)', async () => {
    const chamadas = instalarFetch({
      [rota('GET', '/repos/octocat/existe')]: () => json(200, { name: 'existe' }),
      [rota('GET', '/repos/octocat/nao-existe')]: () => json(404, { message: 'Not Found' }),
    });

    await expect(client.repositorioExiste(TOKEN, 'octocat', 'existe')).resolves.toBe(true);
    await expect(client.repositorioExiste(TOKEN, 'octocat', 'nao-existe')).resolves.toBe(false);
    expect(chamadas.map((c) => c.metodo)).toEqual(['GET', 'GET']);
    expect(chamadas[0].cabecalhos.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('codifica dono e nome no caminho', async () => {
    const chamadas = instalarFetch({
      [rota('GET', '/repos/dono%2Fx/nome%20estranho')]: () => json(404),
    });

    await client.repositorioExiste(TOKEN, 'dono/x', 'nome estranho');

    expect(chamadas[0].caminho).toBe('/repos/dono%2Fx/nome%20estranho');
  });

  it('lança para erros que não são 404 (401, 403, 500)', async () => {
    instalarFetch({
      [rota('GET', '/repos/octocat/a')]: () => json(401, {}),
      [rota('GET', '/repos/octocat/b')]: () => json(403, {}),
      [rota('GET', '/repos/octocat/c')]: () => json(500, {}),
    });

    await expect(client.repositorioExiste(TOKEN, 'octocat', 'a')).rejects.toMatchObject({ codigo: 'github_token_invalido' });
    await expect(client.repositorioExiste(TOKEN, 'octocat', 'b')).rejects.toMatchObject({ codigo: 'github_sem_permissao' });
    await expect(client.repositorioExiste(TOKEN, 'octocat', 'c')).rejects.toMatchObject({ codigo: 'github_erro' });
  });
});

describe('criarRepositorio', () => {
  const respostaCriado = () =>
    json(201, {
      name: 'meu-repo',
      full_name: 'octocat/meu-repo',
      html_url: 'https://github.com/octocat/meu-repo',
      private: true,
      default_branch: 'main',
      owner: { login: 'octocat' },
    });

  it('cria com auto_init e devolve { owner, nome, url, privado, branch }', async () => {
    const chamadas = instalarFetch({ [rota('POST', '/user/repos')]: respostaCriado });

    const repo = await client.criarRepositorio(TOKEN, { nome: 'meu-repo', descricao: 'Minha descrição', privado: true });

    expect(repo).toEqual({
      owner: 'octocat',
      nome: 'meu-repo',
      url: 'https://github.com/octocat/meu-repo',
      privado: true,
      branch: 'main',
    });
    expect(chamadas[0].corpo).toEqual({
      name: 'meu-repo',
      description: 'Minha descrição',
      private: true,
      auto_init: true,
    });
    expect(chamadas[0].cabecalhos['Content-Type']).toBe('application/json');
  });

  it('respeita privado=false e omite a descrição quando vazia', async () => {
    const chamadas = instalarFetch({
      [rota('POST', '/user/repos')]: () =>
        json(201, {
          name: 'meu-repo',
          html_url: 'https://github.com/octocat/meu-repo',
          private: false,
          default_branch: 'master',
          owner: { login: 'octocat' },
        }),
    });

    const repo = await client.criarRepositorio(TOKEN, { nome: 'meu-repo', descricao: '', privado: false });

    expect(chamadas[0].corpo).toEqual({ name: 'meu-repo', private: false, auto_init: true });
    expect(repo.privado).toBe(false);
    expect(repo.branch).toBe('master');
  });

  it('traduz 422 de nome já existente em nome_em_uso', async () => {
    instalarFetch({
      [rota('POST', '/user/repos')]: () =>
        json(422, {
          message: 'Repository creation failed.',
          errors: [
            { resource: 'Repository', code: 'custom', field: 'name', message: 'name already exists on this account' },
          ],
          documentation_url: 'https://docs.github.com/rest/repos/repos#create-a-repository-for-the-authenticated-user',
        }),
    });

    const erro = await client.criarRepositorio(TOKEN, { nome: 'meu-repo', privado: true }).catch((e) => e);

    expect(erro).toBeInstanceOf(GithubError);
    expect(erro.codigo).toBe('nome_em_uso');
    expect(erro.status).toBe(422);
    expect(erro.message).not.toMatch(/already exists|documentation/);
  });

  it('um 422 que não é de nome vira github_erro', async () => {
    instalarFetch({
      [rota('POST', '/user/repos')]: () =>
        json(422, { message: 'Validation Failed', errors: [{ resource: 'Repository', field: 'description', code: 'invalid' }] }),
    });

    await expect(client.criarRepositorio(TOKEN, { nome: 'meu-repo', privado: true })).rejects.toMatchObject({
      codigo: 'github_erro',
      status: 422,
    });
  });

  it('traduz 401, 403 e 5xx', async () => {
    instalarFetch({
      [rota('POST', '/user/repos')]: [() => json(401, {}), () => json(403, {}), () => json(500, {})],
    });

    const codigos = [];
    for (let i = 0; i < 3; i += 1) {
      const erro = await client.criarRepositorio(TOKEN, { nome: 'x', privado: true }).catch((e) => e);
      codigos.push(erro.codigo);
    }

    expect(codigos).toEqual(['github_token_invalido', 'github_sem_permissao', 'github_erro']);
  });

  it('falha com GithubError se a resposta de sucesso vier incompleta', async () => {
    instalarFetch({ [rota('POST', '/user/repos')]: () => json(201, { name: 'meu-repo' }) });

    await expect(client.criarRepositorio(TOKEN, { nome: 'meu-repo', privado: true })).rejects.toBeInstanceOf(GithubError);
  });
});

describe('publicarArquivos', () => {
  const BASE = '/repos/octocat/meu-repo';
  const arquivos = [
    { caminho: 'package.json', conteudo: '{ "name": "app" }\n' },
    { caminho: 'src/index.js', conteudo: "console.log('oi');\n" },
  ];

  function roteiroFeliz(extra = {}) {
    return {
      [rota('GET', `${BASE}/git/ref/heads/main`)]: () =>
        json(200, { ref: 'refs/heads/main', object: { sha: 'head-sha', type: 'commit' } }),
      [rota('GET', `${BASE}/git/commits/head-sha`)]: () => json(200, { sha: 'head-sha', tree: { sha: 'arvore-base' } }),
      [rota('POST', `${BASE}/git/trees`)]: () => json(201, { sha: 'arvore-nova' }),
      [rota('POST', `${BASE}/git/commits`)]: () => json(201, { sha: 'commit-novo' }),
      [rota('PATCH', `${BASE}/git/refs/heads/main`)]: () =>
        json(200, { ref: 'refs/heads/main', object: { sha: 'commit-novo' } }),
      ...extra,
    };
  }

  const dados = (extra = {}) => ({
    owner: 'octocat',
    nome: 'meu-repo',
    branch: 'main',
    arquivos,
    mensagem: 'Código inicial gerado pela Fábrica de Software',
    ...extra,
  });

  const semEspera = () => ({ esperar: jest.fn().mockResolvedValue(undefined) });

  it('lê o HEAD, monta a árvore, cria o commit e move o branch, nessa ordem e com os corpos certos', async () => {
    const chamadas = instalarFetch(roteiroFeliz());

    const resultado = await client.publicarArquivos(TOKEN, dados(), semEspera());

    expect(resultado).toEqual({ commitSha: 'commit-novo' });
    expect(chamadas.map((c) => `${c.metodo} ${c.caminho}`)).toEqual([
      `GET ${BASE}/git/ref/heads/main`,
      `GET ${BASE}/git/commits/head-sha`,
      `POST ${BASE}/git/trees`,
      `POST ${BASE}/git/commits`,
      `PATCH ${BASE}/git/refs/heads/main`,
    ]);

    expect(chamadas[2].corpo).toEqual({
      base_tree: 'arvore-base',
      tree: [
        { path: 'package.json', mode: '100644', type: 'blob', content: '{ "name": "app" }\n' },
        { path: 'src/index.js', mode: '100644', type: 'blob', content: "console.log('oi');\n" },
      ],
    });
    expect(chamadas[3].corpo).toEqual({
      message: 'Código inicial gerado pela Fábrica de Software',
      tree: 'arvore-nova',
      parents: ['head-sha'],
    });
    expect(chamadas[4].corpo).toEqual({ sha: 'commit-novo' });
    for (const chamada of chamadas) {
      expect(chamada.cabecalhos.Authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  it('só adiciona/atualiza: toda entrada da árvore tem conteúdo e nenhuma remove arquivo', async () => {
    const chamadas = instalarFetch(roteiroFeliz());

    await client.publicarArquivos(TOKEN, dados(), semEspera());

    const entradas = chamadas.find((c) => c.caminho === `${BASE}/git/trees`).corpo.tree;
    expect(entradas).toHaveLength(2);
    for (const entrada of entradas) {
      expect(Object.keys(entrada).sort()).toEqual(['content', 'mode', 'path', 'type']);
      expect(entrada.content).toEqual(expect.any(String));
    }
  });

  it('conteúdo vazio vira "\\n" (o GitHub recusa conteúdo vazio); o resto fica como está', async () => {
    const chamadas = instalarFetch(roteiroFeliz());

    await client.publicarArquivos(
      TOKEN,
      dados({
        arquivos: [
          { caminho: 'vazio.txt', conteudo: '' },
          { caminho: 'sem-conteudo.txt', conteudo: undefined },
          { caminho: 'espacos.txt', conteudo: '  ' },
          { caminho: 'normal.txt', conteudo: 'oi' },
        ],
      }),
      semEspera()
    );

    const entradas = chamadas.find((c) => c.caminho === `${BASE}/git/trees`).corpo.tree;
    expect(entradas.map((e) => e.content)).toEqual(['\n', '\n', '  ', 'oi']);
  });

  it('tenta de novo enquanto o branch responde 404/409 (repositório recém-criado)', async () => {
    const chamadas = instalarFetch(
      roteiroFeliz({
        [rota('GET', `${BASE}/git/ref/heads/main`)]: [
          () => json(404, { message: 'Not Found' }),
          () => json(409, { message: 'Git Repository is empty.' }),
          () => json(200, { ref: 'refs/heads/main', object: { sha: 'head-sha', type: 'commit' } }),
        ],
      })
    );
    const opcoes = semEspera();

    const resultado = await client.publicarArquivos(TOKEN, dados(), opcoes);

    expect(resultado).toEqual({ commitSha: 'commit-novo' });
    expect(chamadas.filter((c) => c.caminho === `${BASE}/git/ref/heads/main`)).toHaveLength(3);
    // Backoff crescente entre as tentativas (padrão: 300ms, depois dobra).
    expect(opcoes.esperar.mock.calls.map(([ms]) => ms)).toEqual([300, 600]);
  });

  it('desiste depois de 8 tentativas (padrão), com espera crescente limitada', async () => {
    const chamadas = instalarFetch({
      [rota('GET', `${BASE}/git/ref/heads/main`)]: () => json(404, { message: 'Not Found' }),
    });
    const opcoes = semEspera();

    const erro = await client.publicarArquivos(TOKEN, dados(), opcoes).catch((e) => e);

    expect(erro).toBeInstanceOf(GithubError);
    expect(erro.codigo).toBe('github_erro');
    expect(erro.message).toMatch(/ainda não ficou pronto/);
    expect(chamadas).toHaveLength(8);
    expect(opcoes.esperar.mock.calls.map(([ms]) => ms)).toEqual([300, 600, 1200, 2400, 3000, 3000, 3000]);
  });

  it('o número de tentativas e os atrasos podem ser injetados', async () => {
    const chamadas = instalarFetch({
      [rota('GET', `${BASE}/git/ref/heads/main`)]: () => json(409, { message: 'Git Repository is empty.' }),
    });
    const esperar = jest.fn().mockResolvedValue(undefined);

    await expect(
      client.publicarArquivos(TOKEN, dados(), { tentativas: 3, atrasoBaseMs: 10, atrasoMaxMs: 15, esperar })
    ).rejects.toMatchObject({ codigo: 'github_erro', status: 409 });

    expect(chamadas).toHaveLength(3);
    expect(esperar.mock.calls.map(([ms]) => ms)).toEqual([10, 15]);
  });

  it('não repete em erro que não é 404/409 (ex.: 401, 403, 500)', async () => {
    for (const [status, codigo] of [
      [401, 'github_token_invalido'],
      [403, 'github_sem_permissao'],
      [500, 'github_erro'],
    ]) {
      const chamadas = instalarFetch({ [rota('GET', `${BASE}/git/ref/heads/main`)]: () => json(status, {}) });
      const opcoes = semEspera();

      await expect(client.publicarArquivos(TOKEN, dados(), opcoes)).rejects.toMatchObject({ codigo, status });

      expect(chamadas).toHaveLength(1);
      expect(opcoes.esperar).not.toHaveBeenCalled();
    }
  });

  it('cada passo que falha vira GithubError e interrompe o resto', async () => {
    const passos = [
      ['GET', `${BASE}/git/commits/head-sha`, 1],
      ['POST', `${BASE}/git/trees`, 2],
      ['POST', `${BASE}/git/commits`, 3],
      ['PATCH', `${BASE}/git/refs/heads/main`, 4],
    ];

    for (const [metodo, caminho, chamadasEsperadas] of passos) {
      const chamadas = instalarFetch(
        roteiroFeliz({ [rota(metodo, caminho)]: () => json(500, { message: 'segredo-interno' }) })
      );

      const erro = await client.publicarArquivos(TOKEN, dados(), semEspera()).catch((e) => e);

      expect(erro).toBeInstanceOf(GithubError);
      expect(erro.codigo).toBe('github_erro');
      expect(erro.status).toBe(500);
      expect(erro.message).not.toContain('segredo-interno');
      expect(erro.message).not.toContain(TOKEN);
      // 1 (ref) + os passos até o que falhou.
      expect(chamadas).toHaveLength(1 + chamadasEsperadas);
    }
  });

  it('não é fast-forward (422 no PATCH) vira github_erro', async () => {
    instalarFetch(
      roteiroFeliz({
        [rota('PATCH', `${BASE}/git/refs/heads/main`)]: () => json(422, { message: 'Update is not a fast forward' }),
      })
    );

    await expect(client.publicarArquivos(TOKEN, dados(), semEspera())).rejects.toMatchObject({
      codigo: 'github_erro',
      status: 422,
    });
  });

  it('branch com barra mantém a barra no caminho e codifica cada trecho', async () => {
    const chamadas = instalarFetch({
      [rota('GET', `${BASE}/git/ref/heads/feature/x%20y`)]: () => json(200, { object: { sha: 'head-sha' } }),
      [rota('GET', `${BASE}/git/commits/head-sha`)]: () => json(200, { tree: { sha: 'arvore-base' } }),
      [rota('POST', `${BASE}/git/trees`)]: () => json(201, { sha: 'arvore-nova' }),
      [rota('POST', `${BASE}/git/commits`)]: () => json(201, { sha: 'commit-novo' }),
      [rota('PATCH', `${BASE}/git/refs/heads/feature/x%20y`)]: () => json(200, {}),
    });

    await client.publicarArquivos(TOKEN, dados({ branch: 'feature/x y' }), semEspera());

    expect(chamadas[0].caminho).toBe(`${BASE}/git/ref/heads/feature/x%20y`);
    expect(chamadas[4].caminho).toBe(`${BASE}/git/refs/heads/feature/x%20y`);
  });

  it('recusa lista de arquivos vazia sem chamar o GitHub', async () => {
    globalThis.fetch = jest.fn();

    await expect(client.publicarArquivos(TOKEN, dados({ arquivos: [] }), semEspera())).rejects.toThrow(/Nenhum arquivo/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('fluxo completo: criarRepositorio + publicarArquivos', () => {
  it('segue a sequência criar repo -> ref -> commit base -> árvore -> commit -> PATCH', async () => {
    const BASE = '/repos/octocat/meu-repo';
    const chamadas = instalarFetch({
      [rota('POST', '/user/repos')]: () =>
        json(201, {
          name: 'meu-repo',
          html_url: 'https://github.com/octocat/meu-repo',
          private: true,
          default_branch: 'main',
          owner: { login: 'octocat' },
        }),
      // O repositório recém-criado ainda não tem o branch nas duas primeiras leituras.
      [rota('GET', `${BASE}/git/ref/heads/main`)]: [
        () => json(404, { message: 'Not Found' }),
        () => json(409, { message: 'Git Repository is empty.' }),
        () => json(200, { object: { sha: 'commit-inicial' } }),
      ],
      [rota('GET', `${BASE}/git/commits/commit-inicial`)]: () => json(200, { tree: { sha: 'arvore-inicial' } }),
      [rota('POST', `${BASE}/git/trees`)]: () => json(201, { sha: 'arvore-nova' }),
      [rota('POST', `${BASE}/git/commits`)]: () => json(201, { sha: 'commit-novo' }),
      [rota('PATCH', `${BASE}/git/refs/heads/main`)]: () => json(200, {}),
    });

    const repo = await client.criarRepositorio(TOKEN, { nome: 'meu-repo', descricao: 'Desc', privado: true });
    const { commitSha } = await client.publicarArquivos(
      TOKEN,
      {
        ...repo,
        arquivos: [{ caminho: 'README.md', conteudo: '# App' }],
        mensagem: 'Código inicial',
      },
      { esperar: jest.fn().mockResolvedValue(undefined) }
    );

    expect(commitSha).toBe('commit-novo');
    expect(chamadas.map((c) => `${c.metodo} ${c.caminho}`)).toEqual([
      'POST /user/repos',
      `GET ${BASE}/git/ref/heads/main`,
      `GET ${BASE}/git/ref/heads/main`,
      `GET ${BASE}/git/ref/heads/main`,
      `GET ${BASE}/git/commits/commit-inicial`,
      `POST ${BASE}/git/trees`,
      `POST ${BASE}/git/commits`,
      `PATCH ${BASE}/git/refs/heads/main`,
    ]);
    expect(chamadas[0].corpo).toEqual({ name: 'meu-repo', description: 'Desc', private: true, auto_init: true });
    expect(chamadas[5].corpo).toEqual({
      base_tree: 'arvore-inicial',
      tree: [{ path: 'README.md', mode: '100644', type: 'blob', content: '# App' }],
    });
    expect(chamadas[6].corpo).toEqual({ message: 'Código inicial', tree: 'arvore-nova', parents: ['commit-inicial'] });
    expect(chamadas[7].corpo).toEqual({ sha: 'commit-novo' });
    // Nenhuma chamada apaga nada.
    expect(chamadas.some((c) => c.metodo === 'DELETE')).toBe(false);
  });
});
