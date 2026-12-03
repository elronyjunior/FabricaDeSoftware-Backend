// A IA sabe que o código vai para o GitHub Pages: o bloco de orientação entra
// no contexto da geração (quando o usuário pediu o Pages) e da refatoração
// (quando a versão já tem um site no ar), e só nesses casos.
const { urlDaPrevia, textoPreviaPages } = require('../../service/codegen/previaPages');
const { buildPromptPlano, buildPromptArquivo } = require('../../service/codegen/prompts');
const { buildPromptAnalise, buildPromptReescrita } = require('../../service/refatoracao/prompts');

const TITULO = 'PRÉVIA NO GITHUB PAGES';

function ctx(publicacao) {
  return {
    projeto: { nome_projeto: 'Clínica', tipo: 'Mobile', escopo: 'Agenda de consultas' },
    tecnologias: [{ nome: 'Flutter', categoria: 'Frontend' }],
    requisitos: [],
    documentos: [],
    ...(publicacao === undefined ? {} : { publicacao }),
  };
}

const PLANO = {
  resumo_arquitetura: 'App Flutter',
  stack: ['Flutter'],
  convencoes: [],
  camadas: [{ nome: 'App', arquivos: [{ caminho: 'lib/main.dart', descricao: 'Entrada', depende_de: [] }] }],
};

describe('urlDaPrevia', () => {
  it('monta o endereço do Pages do repositório (dono em minúsculas)', () => {
    expect(urlDaPrevia('Maria', 'clinica-vet')).toBe('https://maria.github.io/clinica-vet/');
    expect(urlDaPrevia(undefined, 'x')).toBeNull();
  });
});

describe('textoPreviaPages', () => {
  it('geração: explica as stacks publicáveis, o subcaminho, o backend fora e pede o link no README', () => {
    const texto = textoPreviaPages({ url: 'https://maria.github.io/clinica/' });
    expect(texto).toContain(TITULO);
    expect(texto).toContain('https://maria.github.io/clinica/');
    expect(texto).toContain('SUBCAMINHO');
    expect(texto).toContain('Vite');
    expect(texto).toContain('$FLUTTER_BASE_HREF');
    expect(texto).toContain('backend NÃO roda no Pages');
    expect(texto).toContain('import.meta.env.BASE_URL');
    expect(texto).toContain('Não crie o workflow');
    expect(texto).toContain('No README, inclua o endereço da prévia (https://maria.github.io/clinica/)');
  });

  it('sem endereço usa um genérico; refatoração fala em manter a prévia funcionando', () => {
    expect(textoPreviaPages()).toContain('https://<usuario>.github.io/<repositorio>/');
    const refatoracao = textoPreviaPages({ url: 'https://maria.github.io/clinica/', jaPublicada: true });
    expect(refatoracao).toContain('já tem uma prévia publicada');
    expect(refatoracao).toContain('manter a prévia funcionando');
    expect(refatoracao).not.toContain('No README, inclua');
  });
});

describe('geração: o bloco só entra com o Pages pedido', () => {
  const opcoes = { maxArquivos: 20, maxCamadas: 5 };
  const pages = { pages: true, url: 'https://maria.github.io/clinica/' };

  it('plano e arquivos levam a orientação (na parte fixa do arquivo, que vai para o cache)', () => {
    expect(buildPromptPlano(ctx(pages), opcoes).user).toContain('https://maria.github.io/clinica/');
    const arquivo = buildPromptArquivo({
      ctx: ctx(pages),
      plano: PLANO,
      camadaIndice: 0,
      arquivo: PLANO.camadas[0].arquivos[0],
      dependencias: {},
    });
    expect(arquivo.userFixo).toContain(TITULO);
    expect(arquivo.userVariavel).not.toContain(TITULO);
  });

  it('sem o Pages, nada muda', () => {
    expect(buildPromptPlano(ctx(), opcoes).user).not.toContain(TITULO);
    expect(buildPromptPlano(ctx(null), opcoes).user).not.toContain(TITULO);
  });
});

describe('refatoração: o bloco entra quando a versão já tem prévia', () => {
  const base = { titulo: 'Código - Clínica', stack: ['Flutter'] };
  const arquivos = new Map([['lib/main.dart', { caminho: 'lib/main.dart', conteudo: 'void main() {}' }]]);
  const analise = {
    entendimento: 'Trocar o título',
    arquivos: [{ caminho: 'lib/main.dart', acao: 'alterar', o_que_mudar: 'Título' }],
  };

  it('com pagesUrl, análise e reescrita avisam para manter o site', () => {
    const projeto = { nome: 'Clínica', tipo: 'Mobile', pagesUrl: 'https://maria.github.io/clinica/' };
    const prompt = buildPromptAnalise({ base, projeto, regras: [], arquivos, pedido: 'Trocar o título' });
    expect(prompt.user).toContain('já tem uma prévia publicada no GitHub Pages, em https://maria.github.io/clinica/');

    const reescrita = buildPromptReescrita({
      base,
      projeto,
      regras: [],
      pedido: 'Trocar o título',
      analise,
      arquivo: analise.arquivos[0],
      atual: 'void main() {}',
    });
    expect(reescrita.userFixo).toContain(TITULO);
  });

  it('sem prévia no ar, o prompt não fala do Pages', () => {
    const prompt = buildPromptAnalise({ base, projeto: { nome: 'Clínica' }, regras: [], arquivos, pedido: 'x' });
    expect(prompt.user).not.toContain(TITULO);
  });
});
