const {
  CAMINHO_WORKFLOW,
  detectarProjetos,
  montarWorkflowCi,
  temEscopoWorkflow,
  incluirWorkflowCi,
} = require('../../service/github/workflowCi');

// Só para conferir que o YAML gerado é válido (dependência que já vem com o jest).
const yaml = require('js-yaml');

const arq = (caminho, conteudo = '') => ({ caminho, conteudo });
const pacote = (scripts) => JSON.stringify({ name: 'app', scripts });

describe('detectarProjetos', () => {
  it('Node na raiz: instala, compila se houver build e testa se houver test', () => {
    const [projeto] = detectarProjetos([
      arq('package.json', pacote({ build: 'tsc', test: 'jest' })),
      arq('src/index.ts', 'x'),
    ]);
    expect(projeto.pasta).toBe('');
    expect(projeto.stack).toBe('node');
    expect(projeto.passos.map((p) => p.run).filter(Boolean)).toEqual([
      'npm install --no-audit --no-fund',
      'npm run build',
      'npm test',
    ]);
  });

  it('ignora o "test" padrão do npm init e package.json inválido', () => {
    const padrao = detectarProjetos([arq('package.json', pacote({ test: 'echo "Error: no test specified" && exit 1' }))]);
    expect(padrao[0].passos.map((p) => p.run)).not.toContain('npm test');

    const quebrado = detectarProjetos([arq('package.json', '{ isto não é json')]);
    expect(quebrado[0].passos.map((p) => p.run).filter(Boolean)).toEqual(['npm install --no-audit --no-fund']);
  });

  it('monorepo: um projeto por pasta (backend Node + frontend Flutter), da raiz para dentro', () => {
    const projetos = detectarProjetos([
      arq('frontend/pubspec.yaml', 'name: app\ndependencies:\n  flutter:\n    sdk: flutter\n'),
      arq('frontend/test/widget_test.dart'),
      arq('backend/package.json', pacote({ test: 'jest' })),
      arq('README.md'),
    ]);
    expect(projetos.map((p) => [p.pasta, p.stack])).toEqual([
      ['backend', 'node'],
      ['frontend', 'flutter'],
    ]);
    expect(projetos[1].passos.map((p) => p.run)).toContain('flutter test');
  });

  it('Python: requirements e pytest só quando há testes', () => {
    const sem = detectarProjetos([arq('requirements.txt', 'fastapi'), arq('app/main.py')]);
    expect(sem[0].stack).toBe('python');
    expect(sem[0].passos.map((p) => p.run)).not.toContain('pytest');

    const com = detectarProjetos([arq('requirements.txt', 'fastapi'), arq('tests/test_main.py')]);
    expect(com[0].passos.map((p) => p.run)).toContain('pytest');
    expect(com[0].passos[1].run).toContain('pip install -r requirements.txt');
  });

  it('Java (Maven e Gradle), Go, .NET, PHP, Ruby e Rust', () => {
    const stack = (arquivos) => detectarProjetos(arquivos).map((p) => p.stack);
    expect(stack([arq('pom.xml')])).toEqual(['java']);
    expect(stack([arq('build.gradle.kts')])).toEqual(['java']);
    expect(stack([arq('go.mod'), arq('main_test.go')])).toEqual(['go']);
    expect(stack([arq('Api/Api.csproj'), arq('Api.Tests/Api.Tests.csproj')])).toEqual(['dotnet', 'dotnet']);
    expect(stack([arq('composer.json', '{"require-dev":{"phpunit/phpunit":"^11"}}')])).toEqual(['php']);
    expect(stack([arq('Gemfile'), arq('spec/app_spec.rb')])).toEqual(['ruby']);
    expect(stack([arq('Cargo.toml')])).toEqual(['rust']);
  });

  it('pasta com duas stacks (requirements.txt e .sln) vira dois jobs; Maven e Gradle juntos, um só', () => {
    const duas = detectarProjetos([arq('requirements.txt'), arq('App.sln')]);
    expect(duas.map((p) => [p.pasta, p.stack])).toEqual([
      ['', 'python'],
      ['', 'dotnet'],
    ]);
    expect(detectarProjetos([arq('pom.xml'), arq('build.gradle')]).map((p) => p.stack)).toEqual(['java']);
  });

  it('.NET com .sln na raiz: um job só, que testa a solução', () => {
    const projetos = detectarProjetos([arq('App.sln'), arq('src/Api/Api.csproj'), arq('tests/Api.Tests/Api.Tests.csproj')]);
    expect(projetos).toHaveLength(1);
    expect(projetos[0].passos[1].run).toBe('dotnet test "App.sln"');
  });

  it('não acha manifesto em node_modules nem fundo demais; site estático não tem projeto', () => {
    expect(detectarProjetos([arq('node_modules/x/package.json'), arq('a/b/c/package.json')])).toEqual([]);
    expect(detectarProjetos([arq('index.html'), arq('src/app.js')])).toEqual([]);
    expect(detectarProjetos(null)).toEqual([]);
  });
});

describe('montarWorkflowCi', () => {
  it('YAML com checkout, CI=true e working-directory por projeto', () => {
    const workflow = montarWorkflowCi([
      arq('api/package.json', pacote({ test: 'jest' })),
      arq('requirements.txt'),
      arq('tests/test_app.py'),
    ]);
    expect(workflow.caminho).toBe(CAMINHO_WORKFLOW);

    const yaml = workflow.conteudo;
    expect(yaml).toMatch(/^# Gerado pela Fábrica de Software/);
    expect(yaml).toContain('on:\n  push:\n  pull_request:\n  workflow_dispatch:');
    expect(yaml).toContain('permissions:\n  contents: read');
    expect(yaml).toContain('  python:\n');
    expect(yaml).toContain('  node-api:\n');
    expect(yaml).toContain('        working-directory: api');
    expect(yaml).toContain('      CI: "true"');
    expect(yaml.match(/- uses: actions\/checkout@v4/g)).toHaveLength(2);
    // Comandos de várias linhas viram bloco literal.
    expect(yaml).toContain('        run: |\n          python -m pip install --upgrade pip\n          pip install -r requirements.txt');
    expect(yaml.endsWith('\n')).toBe(true);
    expect(yaml).not.toContain('\t');
  });

  it('o YAML é válido e tem a estrutura que o Actions espera', () => {
    const conteudo = montarWorkflowCi([
      arq('api/package.json', pacote({ build: 'tsc', test: 'jest' })),
      arq('a b/requirements.txt'),
      arq('a b/tests/test_x.py'),
      arq('App.sln'),
    ]).conteudo;
    const workflow = yaml.load(conteudo);

    expect(workflow.name).toBe('CI');
    expect(Object.keys(workflow.on)).toEqual(['push', 'pull_request', 'workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read' });
    // Da raiz para dentro; na mesma profundidade, em ordem alfabética.
    expect(Object.keys(workflow.jobs)).toEqual(['dotnet', 'python-a-b', 'node-api']);
    for (const job of Object.values(workflow.jobs)) {
      expect(job['runs-on']).toBe('ubuntu-latest');
      expect(job.env).toEqual({ CI: 'true' });
      expect(job.steps[0]).toEqual({ uses: 'actions/checkout@v4' });
    }
    expect(workflow.jobs['node-api'].defaults.run['working-directory']).toBe('api');
    expect(workflow.jobs['python-a-b'].defaults.run['working-directory']).toBe('a b');
    expect(workflow.jobs['node-api'].steps[1].with['node-version']).toBe('20');
    expect(workflow.jobs['node-api'].steps.map((s) => s.run).filter(Boolean)).toEqual([
      'npm install --no-audit --no-fund',
      'npm run build',
      'npm test',
    ]);
    expect(workflow.jobs.dotnet.steps[2].run).toBe('dotnet test "App.sln"');
    expect(workflow.jobs['python-a-b'].steps[2].run).toBe(
      'python -m pip install --upgrade pip\npip install -r requirements.txt\npip install pytest\n'
    );
  });

  it('valores que o YAML leria como outro tipo vão entre aspas', () => {
    const yaml = montarWorkflowCi([arq('package.json', pacote({ test: 'jest' }))]).conteudo;
    expect(yaml).toContain('node-version: "20"');
    expect(yaml).toContain('timeout-minutes: 20');
  });

  it('ids de job únicos e seguros mesmo com pastas parecidas', () => {
    const yaml = montarWorkflowCi([arq('a b/package.json'), arq('a-b/package.json')]).conteudo;
    expect(yaml).toContain('  node-a-b:\n');
    expect(yaml).toContain('  node-a-b-2:\n');
    expect(yaml).toContain('working-directory: a b\n');
  });

  it('sem projeto conhecido devolve null', () => {
    expect(montarWorkflowCi([arq('index.html')])).toBeNull();
  });
});

describe('temEscopoWorkflow', () => {
  it.each([
    ['repo,workflow', true],
    ['repo workflow', true],
    ['workflow', true],
    ['repo', false],
    ['repo,workflows', false],
    ['', false],
    [null, false],
  ])('%p -> %p', (scope, esperado) => {
    expect(temEscopoWorkflow(scope)).toBe(esperado);
  });
});

describe('incluirWorkflowCi', () => {
  const publicaveis = [arq('package.json', pacote({ test: 'jest' })), arq('src/a.js', 'x')];

  it('com o escopo, acrescenta o workflow e substitui um de mesmo caminho', () => {
    const { arquivos, ci } = incluirWorkflowCi([...publicaveis, arq(CAMINHO_WORKFLOW, 'antigo')], { scope: 'repo,workflow' });
    expect(ci).toEqual({ incluido: true, caminho: CAMINHO_WORKFLOW, projetos: [{ pasta: '.', stack: 'node' }] });
    const workflows = arquivos.filter((a) => a.caminho === CAMINHO_WORKFLOW);
    expect(workflows).toHaveLength(1);
    expect(workflows[0].conteudo).not.toBe('antigo');
    expect(arquivos).toHaveLength(3);
  });

  it('sem o escopo, não mexe nos arquivos e explica o motivo', () => {
    const { arquivos, ci } = incluirWorkflowCi(publicaveis, { scope: 'repo' });
    expect(arquivos).toBe(publicaveis);
    expect(ci.incluido).toBe(false);
    expect(ci.motivo).toMatch(/conecte o GitHub de novo/);
  });

  it('sem stack conhecida, não inclui (mesmo com o escopo)', () => {
    const { ci } = incluirWorkflowCi([arq('index.html')], { scope: 'repo,workflow' });
    expect(ci.incluido).toBe(false);
    expect(ci.motivo).toMatch(/Nenhuma stack/);
  });
});
