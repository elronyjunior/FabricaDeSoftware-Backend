const { validarConteudoDocumento } = require('../../service/documentos/validarConteudoDocumento');

function conteudoValido() {
  return {
    formato: 'codigo',
    titulo: 'Código-Fonte - Projeto',
    stack: ['Node.js'],
    resumo_arquitetura: 'API em camadas.',
    convencoes: ['CommonJS'],
    camadas: [{ nome: 'Banco', arquivos: ['db/schema.sql'] }],
    arquivos: [
      {
        caminho: 'db/schema.sql',
        linguagem: 'sql',
        descricao: 'Esquema',
        conteudo: 'CREATE TABLE a (id int);\n',
        status: 'ok',
      },
      { caminho: 'src/app.js', conteudo: '', status: 'falhou', erro: 'timeout' },
    ],
    repositorio: null,
    gerado_em: '2026-11-02T00:00:00.000Z',
  };
}

describe('validarConteudoDocumento - formato "codigo"', () => {
  it('aceita um conteúdo válido (inclusive arquivo que falhou e campos extras)', () => {
    const conteudo = conteudoValido();
    conteudo.documentos_usados = [{ id: 1, tipo: 'API', titulo: 'x' }];

    expect(validarConteudoDocumento(conteudo)).toBeNull();
  });

  it('aceita repositório publicado', () => {
    const conteudo = conteudoValido();
    conteudo.repositorio = { url: 'https://github.com/u/r', owner: 'u', nome: 'r', privado: true };

    expect(validarConteudoDocumento(conteudo)).toBeNull();
  });

  it('não exige "secoes" como os documentos de texto', () => {
    expect(validarConteudoDocumento(conteudoValido())).toBeNull();
  });

  it.each([
    ['arquivos ausente', (c) => delete c.arquivos, /arquivos deve ser uma lista/],
    ['arquivo não-objeto', (c) => (c.arquivos = ['x']), /deve ser um objeto/],
    ['caminho inseguro', (c) => (c.arquivos[0].caminho = '../x.js'), /caminho/],
    ['caminho não normalizado', (c) => (c.arquivos[0].caminho = './db/schema.sql'), /normalizado/],
    ['conteudo não-texto', (c) => (c.arquivos[0].conteudo = 42), /conteudo/],
    ['status inválido', (c) => (c.arquivos[0].status = 'quebrado'), /status/],
    ['linguagem não-texto', (c) => (c.arquivos[0].linguagem = 1), /linguagem/],
    ['caminhos duplicados', (c) => (c.arquivos[1].caminho = 'DB/schema.sql'), /duplicado/],
    ['stack inválida', (c) => (c.stack = 'node'), /stack/],
    ['convencoes inválidas', (c) => (c.convencoes = [1]), /convencoes/],
    ['camadas inválidas', (c) => (c.camadas = 'x'), /camadas/],
    ['titulo inválido', (c) => (c.titulo = 5), /titulo/],
    ['repositorio sem url', (c) => (c.repositorio = { nome: 'r' }), /repositorio\.url/],
    ['repositorio não-objeto', (c) => (c.repositorio = 'https://x'), /repositorio/],
  ])('rejeita: %s', (_nome, alterar, mensagem) => {
    const conteudo = conteudoValido();
    alterar(conteudo);

    expect(validarConteudoDocumento(conteudo)).toMatch(mensagem);
  });

  it('rejeita lista de arquivos acima do limite', () => {
    const conteudo = conteudoValido();
    conteudo.arquivos = Array.from({ length: 201 }, (_, i) => ({ caminho: `src/f${i}.js`, conteudo: 'x' }));

    expect(validarConteudoDocumento(conteudo)).toMatch(/limite/);
  });

  it('os outros formatos continuam funcionando', () => {
    expect(validarConteudoDocumento({ formato: 'mermaid', mermaid: 'flowchart TD\nA-->B' })).toBeNull();
    expect(validarConteudoDocumento({ titulo: 'Doc', secoes: [] })).toBeNull();
    expect(validarConteudoDocumento({ titulo: 'Doc' })).toMatch(/secoes/);
  });
});
