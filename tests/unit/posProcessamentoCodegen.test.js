const {
  normalizarConteudo,
  removerCercaExterna,
  verificarSintaxeBasica,
  processarSaidaArquivo,
  MAX_CARACTERES_ARQUIVO,
} = require('../../service/codegen/posProcessamento');

describe('removerCercaExterna', () => {
  it('remove a cerca que embrulha o arquivo inteiro', () => {
    const entrada = '```js\nconst a = 1;\nmodule.exports = a;\n```';
    expect(removerCercaExterna(entrada)).toBe('const a = 1;\nmodule.exports = a;');
  });

  it('remove cerca com til e com mais de três marcadores', () => {
    expect(removerCercaExterna('~~~python\nprint(1)\n~~~')).toBe('print(1)');
    expect(removerCercaExterna('````md\n# T\n```js\nx\n```\n````')).toBe('# T\n```js\nx\n```');
  });

  it('descarta frase de apresentação antes da cerca e texto depois dela', () => {
    const entrada = 'Aqui está o arquivo:\n\n```js\nconst a = 1;\n```\nEspero que ajude.';
    expect(removerCercaExterna(entrada)).toBe('const a = 1;');
  });

  it('só remove a abertura quando a saída foi cortada sem fechar a cerca', () => {
    expect(removerCercaExterna('```js\nconst a = 1;\nconst b')).toBe('const a = 1;\nconst b');
  });

  it('não mexe em cercas internas de um arquivo Markdown', () => {
    const readme = '# Projeto\n\n```bash\nnpm install\n```\n\nFim.';
    expect(removerCercaExterna(readme)).toBe(readme);
  });

  it('não mexe em código normal', () => {
    const codigo = 'const x = `template ${1}`;\n';
    expect(removerCercaExterna(codigo)).toBe(codigo);
  });
});

describe('normalizarConteudo', () => {
  it('normaliza quebras de linha, BOM e garante uma quebra final', () => {
    expect(normalizarConteudo('﻿a\r\nb\r\n\r\n\r\n')).toBe('a\nb\n');
    expect(normalizarConteudo('só uma linha')).toBe('só uma linha\n');
  });

  it('vazio continua vazio', () => {
    expect(normalizarConteudo('')).toBe('');
    expect(normalizarConteudo('  \n  ')).toBe('');
    expect(normalizarConteudo(null)).toBe('');
  });
});

describe('verificarSintaxeBasica', () => {
  it('avisa de JSON inválido', () => {
    expect(verificarSintaxeBasica('package.json', '{ "a": 1, }')).toMatch(/JSON inválido/);
  });

  it('JSON válido não gera aviso', () => {
    expect(verificarSintaxeBasica('package.json', '{ "a": 1 }')).toBeNull();
  });

  it('tsconfig pode ter comentários e não é validado como JSON estrito', () => {
    expect(verificarSintaxeBasica('tsconfig.json', '{ // comentário\n "a": 1 }')).toBeNull();
  });

  it('avisa de cerca de markdown dentro de código, mas não em Markdown', () => {
    expect(verificarSintaxeBasica('src/a.js', 'const a = 1;\n```\n')).toMatch(/cerca de markdown/);
    expect(verificarSintaxeBasica('README.md', '```bash\nnpm i\n```\n')).toBeNull();
  });
});

describe('processarSaidaArquivo', () => {
  it('arquivo completo => ok', () => {
    const r = processarSaidaArquivo({ texto: 'const a = 1;', stopReason: 'end_turn', caminho: 'src/a.js' });
    expect(r).toEqual({ conteudo: 'const a = 1;\n', status: 'ok' });
  });

  it('max_tokens => truncado, com motivo e aviso', () => {
    const r = processarSaidaArquivo({ texto: 'const a = ', stopReason: 'max_tokens', caminho: 'src/a.js' });
    expect(r.status).toBe('truncado');
    expect(r.truncadoPor).toBe('max_tokens');
    expect(r.aviso).toMatch(/cortada/);
  });

  it('saída vazia => falhou', () => {
    const r = processarSaidaArquivo({ texto: '   ', stopReason: 'end_turn', caminho: 'src/a.js' });
    expect(r.status).toBe('falhou');
    expect(r.erro).toMatch(/vazio/);
  });

  it('arquivo acima do teto de tamanho é cortado numa quebra de linha e marcado', () => {
    const linha = 'x'.repeat(99);
    const grande = Array.from({ length: Math.ceil(MAX_CARACTERES_ARQUIVO / 100) + 50 }, () => linha).join('\n');
    const r = processarSaidaArquivo({ texto: grande, stopReason: 'end_turn', caminho: 'src/grande.txt' });

    expect(r.status).toBe('truncado');
    expect(r.truncadoPor).toBe('tamanho');
    expect(r.conteudo.length).toBeLessThanOrEqual(MAX_CARACTERES_ARQUIVO + 1);
    expect(r.conteudo.endsWith('\n')).toBe(true);
  });

  it('inclui aviso de sintaxe sem reprovar o arquivo', () => {
    const r = processarSaidaArquivo({ texto: '{ "a": }', stopReason: 'end_turn', caminho: 'package.json' });
    expect(r.status).toBe('ok');
    expect(r.aviso).toMatch(/JSON inválido/);
  });

  it('remove a cerca externa antes de avaliar', () => {
    const r = processarSaidaArquivo({
      texto: '```json\n{ "a": 1 }\n```',
      stopReason: 'end_turn',
      caminho: 'package.json',
    });
    expect(r).toEqual({ conteudo: '{ "a": 1 }\n', status: 'ok' });
  });
});
