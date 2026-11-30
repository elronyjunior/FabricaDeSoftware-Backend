const { extrairIdDoDrive } = require('../../service/documentos/linkDoDrive');

describe('extrairIdDoDrive', () => {
  it('extrai o ID de links do Google Docs e do Drive', () => {
    expect(extrairIdDoDrive('https://docs.google.com/document/d/1AbC_dEf-123/edit')).toBe('1AbC_dEf-123');
    expect(extrairIdDoDrive('https://drive.google.com/file/d/xyz789/view?usp=sharing')).toBe('xyz789');
  });

  it('ignora links que não são do Google, mesmo com "/d/" no caminho', () => {
    expect(extrairIdDoDrive('https://github.com/d/repo')).toBeNull();
    expect(extrairIdDoDrive('https://github.com/usuario/projeto')).toBeNull();
    expect(extrairIdDoDrive('https://mermaid.ink/img/abc/d/def?type=png')).toBeNull();
    expect(extrairIdDoDrive('https://exemplo.com/doc-teste')).toBeNull();
  });

  it('ignora o marcador de código ainda não publicado e entradas inválidas', () => {
    expect(extrairIdDoDrive('codigo-fonte://pendente')).toBeNull();
    expect(extrairIdDoDrive('')).toBeNull();
    expect(extrairIdDoDrive(null)).toBeNull();
    expect(extrairIdDoDrive(undefined)).toBeNull();
  });

  it('não é enganado por host parecido nem por http', () => {
    expect(extrairIdDoDrive('https://docs.google.com.evil.com/document/d/abc/edit')).toBeNull();
    expect(extrairIdDoDrive('https://evil.com/docs.google.com/document/d/abc/edit')).toBeNull();
    expect(extrairIdDoDrive('http://docs.google.com/document/d/abc/edit')).toBeNull();
  });
});
