const {
  validarCaminho,
  detectarConflitos,
  linguagemDoCaminho,
  eManifestoDeDependencias,
  eArquivoAgregador,
  eArquivoIndependente,
  eArquivoDeTeste,
  eArquivoDeDocumentacao,
} = require('../../service/codegen/caminhos');

describe('validarCaminho', () => {
  it.each([
    'src/index.js',
    'README.md',
    'db/schema.sql',
    'backend/src/controllers/userController.ts',
    'lib/main.dart',
    '.gitignore',
    '.env.example',
    'Dockerfile',
    'src/app/[id]/page.tsx',
    'package.json',
  ])('aceita %s', (caminho) => {
    expect(validarCaminho(caminho)).toEqual({ ok: true, caminho });
  });

  it('normaliza "./" inicial e espaços nas pontas', () => {
    expect(validarCaminho('  ./src/app.js ')).toEqual({ ok: true, caminho: 'src/app.js' });
  });

  it.each([
    ['../segredo.js', '..'],
    ['src/../../etc/passwd.txt', '..'],
    ['/etc/hosts.txt', 'barra inicial'],
    ['C:/Windows/system.ini', 'unidade de disco'],
    ['c:\\Users\\x.js', 'barra invertida'],
    ['src\\app.js', 'barra invertida'],
    ['src//app.js', 'segmento vazio'],
    ['src/', 'pasta'],
    ['', 'vazio'],
    ['   ', 'vazio'],
    ['.git/config', 'pasta proibida'],
    ['src/.GIT/hooks/pre-commit.sh', 'pasta proibida (maiúsculas)'],
    ['node_modules/x/index.js', 'node_modules'],
    ['.env', '.env real'],
    ['.env.local', '.env real'],
    ['config/.env.production', '.env real'],
    ['package-lock.json', 'lockfile'],
    ['yarn.lock', 'lockfile'],
    ['assets/logo.png', 'binário'],
    ['build/app.exe', 'binário'],
    ['chave.pem', 'chave'],
    ['semextensao', 'sem extensão e fora da lista'],
    ['.github/workflows/ci.yml', 'workflow'],
    ['src/con.js', 'nome reservado do Windows'],
    ['src/arquivo com espaço.js', 'espaço'],
    ['src/app$.js', 'caractere inválido'],
    ['src/arquivo.js.', 'termina com ponto'],
    ['a/b/c/d/e/f/g/h/i.js', 'profundidade'],
  ])('rejeita %s (%s)', (caminho) => {
    expect(validarCaminho(caminho).ok).toBe(false);
  });

  it('rejeita o que não é texto', () => {
    expect(validarCaminho(null).ok).toBe(false);
    expect(validarCaminho(42).ok).toBe(false);
    expect(validarCaminho({}).ok).toBe(false);
  });

  it('rejeita caracteres de controle e NUL', () => {
    expect(validarCaminho('src/a\u0000.js').ok).toBe(false);
    expect(validarCaminho('src/a\n.js').ok).toBe(false);
  });

  it('rejeita caminho gigante', () => {
    expect(validarCaminho(`${'a'.repeat(250)}.js`).ok).toBe(false);
    expect(validarCaminho(`src/${'a'.repeat(120)}.js`).ok).toBe(false);
  });
});

describe('detectarConflitos', () => {
  it('sem conflitos', () => {
    expect(detectarConflitos(['a.js', 'src/b.js', 'src/c/d.js'])).toEqual([]);
  });

  it('detecta duplicados ignorando maiúsculas', () => {
    const problemas = detectarConflitos(['src/App.js', 'src/app.js']);
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toMatch(/duplicado/);
  });

  it('detecta caminho que é arquivo e pasta', () => {
    const problemas = detectarConflitos(['src', 'src/app.js']);
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toMatch(/arquivo e também pasta/);
  });
});

describe('linguagemDoCaminho', () => {
  it('mapeia extensões e nomes conhecidos', () => {
    expect(linguagemDoCaminho('src/a.js')).toBe('javascript');
    expect(linguagemDoCaminho('src/a.tsx')).toBe('typescript');
    expect(linguagemDoCaminho('lib/main.dart')).toBe('dart');
    expect(linguagemDoCaminho('db/schema.sql')).toBe('sql');
    expect(linguagemDoCaminho('README.md')).toBe('markdown');
    expect(linguagemDoCaminho('Dockerfile')).toBe('dockerfile');
    expect(linguagemDoCaminho('.gitignore')).toBe('text');
  });
});

describe('classificação de arquivos', () => {
  it.each(['package.json', 'backend/requirements.txt', 'app/pubspec.yaml', 'go.mod', 'pom.xml'])(
    '%s é manifesto de dependências (e agregador)',
    (caminho) => {
      expect(eManifestoDeDependencias(caminho)).toBe(true);
      expect(eArquivoAgregador(caminho)).toBe(true);
    }
  );

  it.each(['README.md', '.env.example', 'api/readme.md'])('%s é agregador mas não manifesto', (caminho) => {
    expect(eArquivoAgregador(caminho)).toBe(true);
    expect(eManifestoDeDependencias(caminho)).toBe(false);
  });

  it.each(['src/app.js', 'db/schema.sql', 'docs/guia.md', 'CHANGELOG.md'])('%s não é agregador', (caminho) => {
    expect(eArquivoAgregador(caminho)).toBe(false);
  });

  it.each(['.gitignore', 'LICENSE', '.dockerignore', '.editorconfig', 'a/b/.gitattributes'])(
    '%s é independente',
    (caminho) => {
      expect(eArquivoIndependente(caminho)).toBe(true);
    }
  );

  it.each([
    'tests/app.test.js',
    'src/__tests__/a.js',
    'src/util.spec.ts',
    'test/helper.js',
    'e2e/login.js',
    'tests/test_api.py',
    'service/user_test.go',
    'test/widget_test.dart',
  ])('%s é arquivo de teste', (caminho) => {
    expect(eArquivoDeTeste(caminho)).toBe(true);
  });

  it.each(['src/app.js', 'src/contest.js', 'src/latest/a.js', 'db/schema.sql'])(
    '%s não é arquivo de teste',
    (caminho) => {
      expect(eArquivoDeTeste(caminho)).toBe(false);
    }
  );

  it.each(['docs/guia.md', 'CHANGELOG.md', 'doc/api.txt', 'notas.rst'])('%s é documentação extra', (caminho) => {
    expect(eArquivoDeDocumentacao(caminho)).toBe(true);
  });

  it.each(['README.md', 'requirements.txt', 'src/app.js'])('%s não é documentação extra', (caminho) => {
    expect(eArquivoDeDocumentacao(caminho)).toBe(false);
  });
});
