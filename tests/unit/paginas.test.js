// Regras do GitHub Pages que não dependem de rede: tipo do projeto, como a
// prévia é publicada (branch ou Actions), o workflow de build e a orquestração
// com o GitHub mockado.
jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../service/github/githubClient', () => {
  class GithubError extends Error {
    constructor(message, { status = null, codigo = 'github_erro' } = {}) {
      super(message);
      this.status = status;
      this.codigo = codigo;
    }
  }
  return { GithubError, ativarPages: jest.fn() };
});

const yaml = require('js-yaml');
const githubClient = require('../../service/github/githubClient');
const {
  CAMINHO_WORKFLOW_PAGES,
  projetoAceitaPages,
  planejarPages,
  pastaDoSite,
  lerPedidoDePages,
  montarWorkflowPages,
  prepararPages,
  concluirPages,
} = require('../../service/github/paginas');

const arq = (caminho, conteudo = '') => ({ caminho, conteudo });
const pacote = (dados) => JSON.stringify(dados);
const VITE = pacote({ scripts: { dev: 'vite', build: 'tsc -b && vite build' }, devDependencies: { vite: '^6.0.0' } });
const CRA = pacote({ scripts: { build: 'react-scripts build' }, dependencies: { 'react-scripts': '5.0.1' } });
const PUBSPEC = 'name: clinica_vet\nenvironment:\n  sdk: ">=3.4.0 <4.0.0"\ndependencies:\n  flutter:\n    sdk: flutter\n';

describe('projetoAceitaPages', () => {
  it.each(['Web', ' WEB ', 'Mobile', 'Desktop', 'Híbrido', 'hibrido', 'Web e  Mobile'])('"%s" tem tela', (tipo) =>
    expect(projetoAceitaPages(tipo)).toBe(true)
  );
  it.each(['API', 'api', '', 'Outro', null, undefined, 3])('%p não pode pedir o Pages', (tipo) =>
    expect(projetoAceitaPages(tipo)).toBe(false)
  );
});

describe('planejarPages', () => {
  it('site estático: index.html na raiz => branch "/"; só em docs/ => "/docs"', () => {
    expect(planejarPages([arq('index.html'), arq('css/estilo.css')])).toEqual({ modo: 'branch', pasta: '/' });
    expect(planejarPages([arq('docs/index.html'), arq('README.md')])).toEqual({ modo: 'branch', pasta: '/docs' });
  });

  it('package.json sem "build" (ou inválido) não atrapalha o site estático', () => {
    expect(planejarPages([arq('index.html'), arq('package.json', pacote({ scripts: { test: 'jest' } }))]).modo).toBe('branch');
    expect(planejarPages([arq('index.html'), arq('package.json', '{ quebrado')]).modo).toBe('branch');
  });

  it('React com Vite na raiz => Actions, saída dist (ou o outDir do vite.config)', () => {
    expect(planejarPages([arq('index.html'), arq('package.json', VITE)])).toEqual({
      modo: 'actions',
      app: { stack: 'vite', pasta: '', saida: 'dist' },
    });
    const outDir = planejarPages([arq('package.json', VITE), arq('vite.config.ts', "export default { build: { outDir: 'saida/web/' } }")]);
    expect(outDir.app.saida).toBe('saida/web');
    // outDir fora da pasta do projeto não é seguido.
    const fora = planejarPages([arq('package.json', VITE), arq('vite.config.js', "build: { outDir: '../x' }")]);
    expect(fora.app.saida).toBe('dist');
  });

  it('Create React App => Actions, saída build', () => {
    expect(planejarPages([arq('package.json', CRA), arq('public/index.html')]).app).toEqual({ stack: 'cra', pasta: '', saida: 'build' });
  });

  it('Flutter na raiz => Actions, saída build/web, com o nome do pubspec', () => {
    expect(planejarPages([arq('pubspec.yaml', PUBSPEC), arq('lib/main.dart')]).app).toEqual({
      stack: 'flutter',
      pasta: '',
      saida: 'build/web',
      nomeProjeto: 'clinica_vet',
    });
    const semNome = planejarPages([arq('pubspec.yaml', 'name: Clinica-Vet\ndependencies:\n  flutter:\n    sdk: flutter\n')]);
    expect(semNome.app.nomeProjeto).toBe('app');
  });

  it('Dart sem Flutter não compila para a web', () => {
    expect(planejarPages([arq('pubspec.yaml', 'name: cli\ndependencies:\n  args: ^2.0.0\n')]).motivo).toContain('index.html');
  });

  it('app numa pasta de primeiro nível (frontend/ antes das outras); backend sem build não atrapalha', () => {
    const plano = planejarPages([
      arq('backend/package.json', pacote({ scripts: { start: 'node server.js' } })),
      arq('mobile/pubspec.yaml', PUBSPEC),
      arq('frontend/package.json', VITE),
      arq('frontend/index.html'),
    ]);
    expect(plano).toEqual({ modo: 'actions', app: { stack: 'vite', pasta: 'frontend', saida: 'dist' } });

    const flutter = planejarPages([arq('server/package.json', pacote({ scripts: { build: 'tsc' } })), arq('app_vet/pubspec.yaml', PUBSPEC)]);
    expect(flutter.app).toMatchObject({ stack: 'flutter', pasta: 'app_vet' });
  });

  it('build de stack não suportada explica (Next.js tem mensagem própria)', () => {
    const next = planejarPages([arq('package.json', pacote({ scripts: { build: 'next build' }, dependencies: { next: '15' } }))]);
    expect(next.motivo).toContain('Next.js');
    const tsc = planejarPages([arq('index.html'), arq('package.json', pacote({ scripts: { build: 'tsc' } }))]);
    expect(tsc.modo).toBeUndefined();
    expect(tsc.motivo).toContain('compilado');
  });

  it('nada para publicar explica', () => {
    expect(planejarPages([arq('public/index.html')]).motivo).toContain('index.html');
    expect(planejarPages([]).motivo).toBeDefined();
  });

  it('pastaDoSite: só o site estático tem pasta', () => {
    expect(pastaDoSite([arq('index.html')])).toEqual({ pasta: '/' });
    expect(pastaDoSite([arq('package.json', VITE)]).motivo).toContain('Actions');
  });
});

describe('lerPedidoDePages', () => {
  it('ausente vale falso; booleano passa; o resto é erro', () => {
    expect(lerPedidoDePages(undefined)).toEqual({ pages: false });
    expect(lerPedidoDePages(null)).toEqual({ pages: false });
    expect(lerPedidoDePages(true)).toEqual({ pages: true });
    expect(lerPedidoDePages('true').erro).toBeDefined();
  });
});

describe('montarWorkflowPages', () => {
  const passos = (wf) => wf.jobs.build.steps;
  const comandos = (wf) => passos(wf).filter((p) => p.run).map((p) => p.run).join('\n');

  it('Vite na raiz: YAML válido, compila com o base do repositório e publica dist', () => {
    const { caminho, conteudo } = montarWorkflowPages({ stack: 'vite', pasta: '', saida: 'dist' }, { branch: 'main' });
    expect(caminho).toBe(CAMINHO_WORKFLOW_PAGES);
    const wf = yaml.load(conteudo);

    expect(wf.on.push.branches).toEqual(['main']);
    expect(wf.on).toHaveProperty('workflow_dispatch');
    expect(wf.permissions).toEqual({ contents: 'read', pages: 'write', 'id-token': 'write' });
    expect(wf.jobs.build.env.BASE_PATH).toBe('/${{ github.event.repository.name }}/');
    expect(wf.jobs.build.defaults).toBeUndefined();
    expect(comandos(wf)).toContain('npx vite build --base="$BASE_PATH"');
    expect(comandos(wf)).toContain('cp dist/index.html dist/404.html');
    expect(passos(wf).at(-1)).toEqual({ uses: 'actions/upload-pages-artifact@v3', with: { path: 'dist' } });
    expect(wf.jobs.deploy.needs).toBe('build');
    expect(wf.jobs.deploy.environment.name).toBe('github-pages');
    expect(wf.jobs.deploy.steps).toEqual([{ id: 'deployment', uses: 'actions/deploy-pages@v4' }]);
  });

  it('Create React App: PUBLIC_URL e saída build', () => {
    const wf = yaml.load(montarWorkflowPages({ stack: 'cra', pasta: '', saida: 'build' }, { branch: 'main' }).conteudo);
    expect(comandos(wf)).toContain('PUBLIC_URL="$BASE_PATH" CI=false npm run build');
    expect(passos(wf).at(-1).with.path).toBe('build');
  });

  it('Flutter numa pasta: working-directory, esqueleto web, base-href e artefato com a pasta', () => {
    const app = { stack: 'flutter', pasta: 'app_vet', saida: 'build/web', nomeProjeto: 'clinica_vet' };
    const wf = yaml.load(montarWorkflowPages(app, { branch: 'fabrica-de-software/codigo-1' }).conteudo);

    expect(wf.on.push.branches).toEqual(['fabrica-de-software/codigo-1']);
    expect(wf.jobs.build.defaults.run['working-directory']).toBe('app_vet');
    expect(passos(wf)[1]).toEqual({ uses: 'subosito/flutter-action@v2', with: { channel: 'stable' } });
    expect(comandos(wf)).toContain('flutter create . --platforms=web --project-name clinica_vet');
    expect(comandos(wf)).toContain('flutter build web --release --base-href "$BASE_PATH"');
    expect(comandos(wf)).toContain('cp build/web/index.html build/web/404.html');
    expect(passos(wf).at(-1).with.path).toBe('app_vet/build/web');
  });
});

describe('prepararPages + concluirPages', () => {
  const alvo = { owner: 'maria', nome: 'site', branch: 'main', privado: false };
  const app = [arq('package.json', VITE), arq('index.html')];

  beforeEach(() => githubClient.ativarPages.mockReset());

  it('site estático: nada antes; depois liga no branch e devolve a URL', async () => {
    githubClient.ativarPages.mockResolvedValue({ url: 'https://maria.github.io/site/' });
    const plano = await prepararPages('t', { ...alvo, arquivos: [arq('index.html')], scope: 'repo' });
    expect(plano).toEqual({ modo: 'branch', pasta: '/' });
    expect(githubClient.ativarPages).not.toHaveBeenCalled();

    await expect(concluirPages('t', plano, alvo)).resolves.toEqual({
      ativado: true,
      url: 'https://maria.github.io/site/',
      pasta: '/',
    });
    expect(githubClient.ativarPages).toHaveBeenCalledWith('t', { owner: 'maria', nome: 'site', branch: 'main', pasta: '/' });
  });

  it('app com build: liga o Pages em modo workflow ANTES e devolve o workflow', async () => {
    githubClient.ativarPages.mockResolvedValue({ url: 'https://maria.github.io/site/' });
    const plano = await prepararPages('t', { ...alvo, arquivos: app, scope: 'repo,workflow' });

    expect(githubClient.ativarPages).toHaveBeenCalledWith('t', { owner: 'maria', nome: 'site', modo: 'workflow' });
    expect(plano.workflow.caminho).toBe(CAMINHO_WORKFLOW_PAGES);
    expect(plano.workflow.conteudo).toContain('vite build');

    await expect(concluirPages('t', plano, { ...alvo, workflowEnviado: true })).resolves.toEqual({
      ativado: true,
      url: 'https://maria.github.io/site/',
      modo: 'actions',
      stack: 'vite',
      workflow: CAMINHO_WORKFLOW_PAGES,
    });
    // Depois do envio não há outra chamada: o push dispara o workflow.
    expect(githubClient.ativarPages).toHaveBeenCalledTimes(1);
  });

  it('workflow recusado no envio: não ativado e explica', async () => {
    githubClient.ativarPages.mockResolvedValue({ url: 'https://maria.github.io/site/' });
    const plano = await prepararPages('t', { ...alvo, arquivos: app, scope: 'repo,workflow' });
    const r = await concluirPages('t', plano, { ...alvo, workflowEnviado: false });
    expect(r.ativado).toBe(false);
    expect(r.motivo).toContain('workflow');
  });

  it('app com build sem o escopo "workflow": não chama o GitHub e pede para reconectar', async () => {
    const plano = await prepararPages('t', { ...alvo, arquivos: app, scope: 'repo' });
    expect(plano.workflow).toBeUndefined();
    expect(githubClient.ativarPages).not.toHaveBeenCalled();
    const r = await concluirPages('t', plano, alvo);
    expect(r).toMatchObject({ ativado: false });
    expect(r.motivo).toContain('conecte o GitHub de novo');
  });

  it('recusa do GitHub: privado fala do plano/privado; público aponta Settings', async () => {
    githubClient.ativarPages.mockRejectedValue(new githubClient.GithubError('x', { status: 422, codigo: 'pages_indisponivel' }));
    const privado = await prepararPages('t', { ...alvo, privado: true, arquivos: app, scope: 'workflow' });
    expect(privado.workflow).toBeUndefined();
    expect((await concluirPages('t', privado, alvo)).motivo).toContain('privado');

    const publico = await concluirPages('t', { modo: 'branch', pasta: '/' }, alvo);
    expect(publico.ativado).toBe(false);
    expect(publico.motivo).not.toContain('privado');
    expect(publico.motivo).toContain('Settings');
  });

  it('erro de rede ou interno nunca lança', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    githubClient.ativarPages.mockRejectedValue(new Error('boom'));
    await expect(prepararPages('t', { ...alvo, arquivos: app, scope: 'workflow' })).resolves.toMatchObject({
      resultado: { ativado: false },
    });
    await expect(concluirPages('t', { modo: 'branch', pasta: '/' }, alvo)).resolves.toMatchObject({ ativado: false });
    console.error.mockRestore();
  });

  it('sem nada para publicar nem chama o GitHub', async () => {
    const plano = await prepararPages('t', { ...alvo, arquivos: [arq('app.py')], scope: 'workflow' });
    expect((await concluirPages('t', plano, alvo)).ativado).toBe(false);
    expect(githubClient.ativarPages).not.toHaveBeenCalled();
  });
});
