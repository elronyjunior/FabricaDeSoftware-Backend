// Regras do GitHub Pages que não dependem de rede: tipo do projeto, de onde o
// site é servido e leitura do pedido.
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

const githubClient = require('../../service/github/githubClient');
const { projetoEhWeb, pastaDoSite, lerPedidoDePages, ligarPages } = require('../../service/github/paginas');

describe('projetoEhWeb', () => {
  it.each(['Web', 'web', ' WEB ', 'Wéb'])('"%s" é Web', (tipo) => expect(projetoEhWeb(tipo)).toBe(true));
  it.each(['Mobile', 'API', 'Híbrido', 'Web e Mobile', '', null, undefined, 3])('%p não é Web', (tipo) =>
    expect(projetoEhWeb(tipo)).toBe(false)
  );
});

describe('pastaDoSite', () => {
  const arq = (caminho, conteudo = '') => ({ caminho, conteudo });

  it('index.html na raiz => "/"', () => {
    expect(pastaDoSite([arq('index.html'), arq('css/estilo.css')])).toEqual({ pasta: '/' });
  });

  it('só em docs/ => "/docs"', () => {
    expect(pastaDoSite([arq('docs/index.html'), arq('README.md')])).toEqual({ pasta: '/docs' });
  });

  it('sem index.html (raiz ou docs) explica', () => {
    expect(pastaDoSite([arq('public/index.html')]).motivo).toContain('index.html');
  });

  it('package.json com "build" não é site pronto', () => {
    const r = pastaDoSite([arq('index.html'), arq('package.json', JSON.stringify({ scripts: { build: 'vite build' } }))]);
    expect(r.pasta).toBeUndefined();
    expect(r.motivo).toContain('build');
  });

  it('package.json só com testes (ou inválido) não atrapalha', () => {
    expect(pastaDoSite([arq('index.html'), arq('package.json', JSON.stringify({ scripts: { test: 'jest' } }))])).toEqual({ pasta: '/' });
    expect(pastaDoSite([arq('index.html'), arq('package.json', '{ quebrado')])).toEqual({ pasta: '/' });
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

describe('ligarPages', () => {
  const alvo = { owner: 'maria', nome: 'site', branch: 'main', arquivos: [{ caminho: 'index.html', conteudo: '' }] };

  beforeEach(() => githubClient.ativarPages.mockReset());

  it('liga e devolve a URL', async () => {
    githubClient.ativarPages.mockResolvedValue({ url: 'https://maria.github.io/site/' });
    await expect(ligarPages('t', { ...alvo, privado: false })).resolves.toEqual({
      ativado: true,
      url: 'https://maria.github.io/site/',
      pasta: '/',
    });
    expect(githubClient.ativarPages).toHaveBeenCalledWith('t', { owner: 'maria', nome: 'site', branch: 'main', pasta: '/' });
  });

  it('recusa do GitHub em repositório privado fala do plano/privado', async () => {
    githubClient.ativarPages.mockRejectedValue(new githubClient.GithubError('x', { status: 422, codigo: 'pages_indisponivel' }));
    const r = await ligarPages('t', { ...alvo, privado: true });
    expect(r.ativado).toBe(false);
    expect(r.motivo).toContain('privado');
  });

  it('recusa em repositório público não fala de privado', async () => {
    githubClient.ativarPages.mockRejectedValue(new githubClient.GithubError('x', { status: 422, codigo: 'pages_indisponivel' }));
    const r = await ligarPages('t', { ...alvo, privado: false });
    expect(r.motivo).not.toContain('privado');
    expect(r.motivo).toContain('Settings');
  });

  it('erro de rede ou interno nunca lança', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    githubClient.ativarPages.mockRejectedValue(new Error('boom'));
    await expect(ligarPages('t', { ...alvo, privado: false })).resolves.toMatchObject({ ativado: false });
    console.error.mockRestore();
  });

  it('sem index.html nem chama o GitHub', async () => {
    const r = await ligarPages('t', { ...alvo, privado: false, arquivos: [{ caminho: 'app.py', conteudo: '' }] });
    expect(r.ativado).toBe(false);
    expect(githubClient.ativarPages).not.toHaveBeenCalled();
  });
});
