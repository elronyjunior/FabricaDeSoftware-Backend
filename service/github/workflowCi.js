// Workflow do GitHub Actions publicado junto com o código gerado: instala as
// dependências, compila (quando a stack compila) e roda os testes de cada
// projeto encontrado no repositório.
//
// É montado aqui, de forma determinística, a partir dos manifestos que existem
// nos arquivos (package.json, requirements.txt, pom.xml, go.mod...) - nunca
// pela IA, que é proibida de gerar workflows (ver caminhos.js). Assim o
// arquivo é sempre YAML válido e só chama comandos que a stack tem.
//
// Enviar um arquivo em .github/workflows exige o escopo "workflow" no token
// do OAuth; quem conectou antes dele publica sem o workflow (ver
// incluirWorkflowCi) até reconectar.

const CAMINHO_WORKFLOW = '.github/workflows/fabrica-ci.yml';
const MAX_PROFUNDIDADE = 2; // raiz, "backend/", "apps/api/"
const MAX_PROJETOS = 6;

const PASTAS_IGNORADAS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', '.venv', 'venv', '.git']);

function normalizar(caminho) {
  return String(caminho || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function pastaDe(caminho) {
  const i = caminho.lastIndexOf('/');
  return i === -1 ? '' : caminho.slice(0, i);
}

function nomeDe(caminho) {
  const i = caminho.lastIndexOf('/');
  return i === -1 ? caminho : caminho.slice(i + 1);
}

function profundidade(pasta) {
  return pasta === '' ? 0 : pasta.split('/').length;
}

function pastaIgnorada(pasta) {
  return pasta.split('/').some((parte) => PASTAS_IGNORADAS.has(parte));
}

// Arquivos (caminho relativo à pasta do projeto) de uma pasta e subpastas.
function arquivosDaPasta(arquivos, pasta) {
  if (pasta === '') return arquivos;
  const prefixo = `${pasta}/`;
  return arquivos.filter((a) => a.caminho.startsWith(prefixo)).map((a) => ({ ...a, caminho: a.caminho.slice(prefixo.length) }));
}

function lerJson(conteudo) {
  try {
    const dados = JSON.parse(conteudo);
    return dados && typeof dados === 'object' && !Array.isArray(dados) ? dados : null;
  } catch {
    return null;
  }
}

const TEM_TESTE_JS = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;
const TEM_TESTE_PY = /(^|\/)test_[^/]+\.py$|_test\.py$|(^|\/)tests\/[^/]+\.py$/i;

// --------------------------------------------------------------- por stack
// Cada detector recebe os arquivos do projeto (caminhos relativos à pasta
// dele) e devolve { stack, passos } ou null.

function projetoNode(arquivos) {
  const manifesto = arquivos.find((a) => a.caminho === 'package.json');
  if (!manifesto) return null;

  const pacote = lerJson(manifesto.conteudo) || {};
  const scripts = pacote.scripts && typeof pacote.scripts === 'object' ? pacote.scripts : {};
  const passos = [
    { uses: 'actions/setup-node@v4', with: { 'node-version': '20' } },
    // Lockfiles não são gerados: npm install resolve as versões do package.json.
    { name: 'Instalar dependências', run: 'npm install --no-audit --no-fund' },
  ];
  if (typeof scripts.build === 'string') passos.push({ name: 'Compilar', run: 'npm run build' });

  // O "test" padrão do npm init só falha ("no test specified"): não conta.
  const teste = typeof scripts.test === 'string' && !/no test specified/i.test(scripts.test);
  if (teste) passos.push({ name: 'Testes', run: 'npm test' });
  return { stack: 'node', passos };
}

function projetoPython(arquivos) {
  const requisitos = arquivos.some((a) => a.caminho === 'requirements.txt');
  const pyproject = arquivos.some((a) => a.caminho === 'pyproject.toml');
  if (!requisitos && !pyproject) return null;

  const instalar = ['python -m pip install --upgrade pip'];
  if (requisitos) instalar.push('pip install -r requirements.txt');
  else instalar.push('pip install .');
  if (arquivos.some((a) => a.caminho === 'requirements-dev.txt')) instalar.push('pip install -r requirements-dev.txt');
  instalar.push('pip install pytest');

  const passos = [
    { uses: 'actions/setup-python@v5', with: { 'python-version': '3.12' } },
    { name: 'Instalar dependências', run: instalar.join('\n') },
  ];
  if (arquivos.some((a) => TEM_TESTE_PY.test(a.caminho))) passos.push({ name: 'Testes', run: 'pytest' });
  return { stack: 'python', passos };
}

function projetoGo(arquivos) {
  if (!arquivos.some((a) => a.caminho === 'go.mod')) return null;
  const passos = [
    { uses: 'actions/setup-go@v5', with: { 'go-version': 'stable' } },
    // go.sum não é gerado (é lockfile): o tidy o cria a partir dos imports.
    { name: 'Dependências', run: 'go mod tidy' },
    { name: 'Compilar', run: 'go build ./...' },
  ];
  if (arquivos.some((a) => /_test\.go$/.test(a.caminho))) passos.push({ name: 'Testes', run: 'go test ./...' });
  return { stack: 'go', passos };
}

function projetoMaven(arquivos) {
  if (!arquivos.some((a) => a.caminho === 'pom.xml')) return null;
  return {
    stack: 'java',
    passos: [
      { uses: 'actions/setup-java@v4', with: { distribution: 'temurin', 'java-version': '21' } },
      { name: 'Compilar e testar', run: 'mvn -B verify' },
    ],
  };
}

function projetoGradle(arquivos) {
  if (!arquivos.some((a) => a.caminho === 'build.gradle' || a.caminho === 'build.gradle.kts')) return null;
  return {
    stack: 'java',
    passos: [
      { uses: 'actions/setup-java@v4', with: { distribution: 'temurin', 'java-version': '21' } },
      // O gradle-wrapper.jar é binário (não é gerado): usa o Gradle da action.
      { uses: 'gradle/actions/setup-gradle@v4' },
      { name: 'Compilar e testar', run: 'gradle build --no-daemon' },
    ],
  };
}

function projetoDotnet(arquivos) {
  const solucao = arquivos.find((a) => !a.caminho.includes('/') && a.caminho.endsWith('.sln'));
  const projetos = arquivos.filter((a) => a.caminho.endsWith('.csproj'));
  if (!solucao && projetos.length === 0) return null;

  const alvos = solucao ? [solucao.caminho] : projetos.map((p) => p.caminho);
  return {
    stack: 'dotnet',
    passos: [
      { uses: 'actions/setup-dotnet@v4', with: { 'dotnet-version': '8.0.x' } },
      { name: 'Compilar e testar', run: alvos.map((alvo) => `dotnet test "${alvo}"`).join('\n') },
    ],
  };
}

function projetoDart(arquivos) {
  const manifesto = arquivos.find((a) => a.caminho === 'pubspec.yaml');
  if (!manifesto) return null;
  const temTestes = arquivos.some((a) => /^test\/.+_test\.dart$/.test(a.caminho));
  const flutter = /^\s*flutter\s*:/m.test(manifesto.conteudo || '') || /sdk:\s*flutter/.test(manifesto.conteudo || '');

  if (flutter) {
    const passos = [
      { uses: 'subosito/flutter-action@v2', with: { channel: 'stable' } },
      { name: 'Dependências', run: 'flutter pub get' },
    ];
    if (temTestes) passos.push({ name: 'Testes', run: 'flutter test' });
    return { stack: 'flutter', passos };
  }

  const passos = [{ uses: 'dart-lang/setup-dart@v1' }, { name: 'Dependências', run: 'dart pub get' }];
  if (temTestes) passos.push({ name: 'Testes', run: 'dart test' });
  return { stack: 'dart', passos };
}

function projetoPhp(arquivos) {
  const manifesto = arquivos.find((a) => a.caminho === 'composer.json');
  if (!manifesto) return null;
  const composer = lerJson(manifesto.conteudo) || {};
  const dev = composer['require-dev'] && typeof composer['require-dev'] === 'object' ? composer['require-dev'] : {};

  const passos = [
    { uses: 'shivammathur/setup-php@v2', with: { 'php-version': '8.3' } },
    { name: 'Dependências', run: 'composer install --no-interaction --no-progress' },
  ];
  if (dev['phpunit/phpunit']) passos.push({ name: 'Testes', run: 'vendor/bin/phpunit' });
  return { stack: 'php', passos };
}

function projetoRuby(arquivos) {
  if (!arquivos.some((a) => a.caminho === 'Gemfile')) return null;
  const passos = [
    { uses: 'ruby/setup-ruby@v1', with: { 'ruby-version': '3.3' } },
    { name: 'Dependências', run: 'bundle install' },
  ];
  if (arquivos.some((a) => /^spec\/.+_spec\.rb$/.test(a.caminho))) {
    passos.push({ name: 'Testes', run: 'bundle exec rspec' });
  } else if (arquivos.some((a) => a.caminho === 'Rakefile') && arquivos.some((a) => /^test\/.+_test\.rb$/.test(a.caminho))) {
    passos.push({ name: 'Testes', run: 'bundle exec rake test' });
  }
  return { stack: 'ruby', passos };
}

function projetoRust(arquivos) {
  if (!arquivos.some((a) => a.caminho === 'Cargo.toml')) return null;
  return {
    stack: 'rust',
    passos: [
      { uses: 'dtolnay/rust-toolchain@stable' },
      { name: 'Compilar', run: 'cargo build' },
      { name: 'Testes', run: 'cargo test' },
    ],
  };
}

// Ordem importa: Maven antes de Gradle (raro ter os dois); um projeto por pasta.
const DETECTORES = [
  projetoNode,
  projetoPython,
  projetoGo,
  projetoMaven,
  projetoGradle,
  projetoDotnet,
  projetoDart,
  projetoPhp,
  projetoRuby,
  projetoRust,
];

const MANIFESTOS = /^(package\.json|requirements\.txt|pyproject\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?|[^/]+\.sln|[^/]+\.csproj|pubspec\.yaml|composer\.json|Gemfile|Cargo\.toml)$/;

// Projetos encontrados: [{ pasta, stack, passos }], da raiz para dentro.
function detectarProjetos(arquivosBrutos) {
  const arquivos = (Array.isArray(arquivosBrutos) ? arquivosBrutos : [])
    .filter((a) => a && typeof a.caminho === 'string')
    .map((a) => ({ caminho: normalizar(a.caminho), conteudo: typeof a.conteudo === 'string' ? a.conteudo : '' }));

  const pastas = new Set();
  for (const arquivo of arquivos) {
    const pasta = pastaDe(arquivo.caminho);
    if (profundidade(pasta) > MAX_PROFUNDIDADE || pastaIgnorada(pasta)) continue;
    if (MANIFESTOS.test(nomeDe(arquivo.caminho))) pastas.add(pasta);
  }

  const projetos = [];
  const ordenadas = [...pastas].sort((a, b) => profundidade(a) - profundidade(b) || a.localeCompare(b));
  for (const pasta of ordenadas) {
    const daPasta = arquivosDaPasta(arquivos, pasta);
    // Uma pasta pode ter mais de uma stack (ex.: requirements.txt e uma .sln),
    // mas cada stack uma vez só (Maven ganha de Gradle).
    const stacksDaPasta = new Set();
    for (const detectar of DETECTORES) {
      const projeto = detectar(daPasta);
      if (!projeto || stacksDaPasta.has(projeto.stack)) continue;
      // Um .csproj dentro de uma pasta cuja raiz já testa a .NET faz parte dela.
      const jaCoberto =
        projeto.stack === 'dotnet' &&
        projetos.some((p) => p.stack === 'dotnet' && (p.pasta === '' || pasta.startsWith(`${p.pasta}/`)));
      if (jaCoberto) continue;
      stacksDaPasta.add(projeto.stack);
      projetos.push({ pasta, ...projeto });
      if (projetos.length >= MAX_PROJETOS) return projetos;
    }
  }
  return projetos;
}

// ------------------------------------------------------------------- YAML

// Valor YAML seguro: só o que é claramente simples vai sem aspas (letras,
// números, espaço e . _ / @ = + -; sem ":" nem "#", sem começar com "-" e sem
// ser algo que o YAML leria como booleano/número/null).
const ESCALAR_SIMPLES = /^[\p{L}\p{N}._/@][\p{L}\p{N}._/@ =+-]*$/u;
function escalar(valor) {
  const texto = String(valor);
  return ESCALAR_SIMPLES.test(texto) &&
    !texto.endsWith(' ') &&
    !/^(true|false|yes|no|on|off|y|n|null|~|[\d.]+)$/i.test(texto)
    ? texto
    : JSON.stringify(texto);
}

function idDoJob(projeto, usados) {
  const base = [projeto.stack, ...projeto.pasta.split('/').filter(Boolean)]
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'projeto';
  let id = base;
  for (let n = 2; usados.has(id); n += 1) id = `${base}-${n}`;
  usados.add(id);
  return id;
}

function passoYaml(passo) {
  const linhas = [];
  if (passo.uses) {
    linhas.push(`      - uses: ${escalar(passo.uses)}`);
    if (passo.with) {
      linhas.push('        with:');
      for (const [chave, valor] of Object.entries(passo.with)) linhas.push(`          ${chave}: ${escalar(valor)}`);
    }
    return linhas;
  }

  linhas.push(`      - name: ${escalar(passo.name)}`);
  const comandos = passo.run.split('\n');
  if (comandos.length === 1) {
    linhas.push(`        run: ${escalar(comandos[0])}`);
  } else {
    linhas.push('        run: |');
    for (const comando of comandos) linhas.push(`          ${comando}`);
  }
  return linhas;
}

// Conteúdo do workflow, ou null se nenhum projeto conhecido foi encontrado.
function montarWorkflowCi(arquivos) {
  const projetos = detectarProjetos(arquivos);
  if (projetos.length === 0) return null;

  const linhas = [
    '# Gerado pela Fábrica de Software: instala as dependências, compila e roda',
    '# os testes do código gerado a cada push e pull request.',
    'name: CI',
    '',
    'on:',
    '  push:',
    '  pull_request:',
    '  workflow_dispatch:',
    '',
    'permissions:',
    '  contents: read',
    '',
    'jobs:',
  ];

  const usados = new Set();
  for (const projeto of projetos) {
    const id = idDoJob(projeto, usados);
    linhas.push(`  ${id}:`);
    linhas.push(`    name: ${escalar(projeto.pasta ? `${projeto.stack} (${projeto.pasta})` : projeto.stack)}`);
    linhas.push('    runs-on: ubuntu-latest');
    linhas.push('    timeout-minutes: 20');
    linhas.push('    env:');
    linhas.push('      CI: "true"');
    if (projeto.pasta) {
      linhas.push('    defaults:');
      linhas.push('      run:');
      linhas.push(`        working-directory: ${escalar(projeto.pasta)}`);
    }
    linhas.push('    steps:');
    linhas.push('      - uses: actions/checkout@v4');
    for (const passo of projeto.passos) linhas.push(...passoYaml(passo));
    linhas.push('');
  }

  return { caminho: CAMINHO_WORKFLOW, conteudo: `${linhas.join('\n').trimEnd()}\n`, projetos };
}

// O token tem o escopo "workflow"? (o GitHub devolve os escopos separados por
// vírgula; "repo,workflow").
function temEscopoWorkflow(scope) {
  return typeof scope === 'string' && scope.split(/[\s,]+/).includes('workflow');
}

// Acrescenta o workflow aos arquivos a publicar. Devolve { arquivos, ci }:
//   ci = { incluido: true, caminho, projetos: [...] }
//      | { incluido: false, motivo }
// O workflow do sistema substitui um arquivo de mesmo caminho, se houver.
function incluirWorkflowCi(publicaveis, { scope }) {
  const workflow = montarWorkflowCi(publicaveis);
  if (!workflow) {
    return {
      arquivos: publicaveis,
      ci: { incluido: false, motivo: 'Nenhuma stack com build/testes conhecidos foi encontrada nos arquivos.' },
    };
  }
  if (!temEscopoWorkflow(scope)) {
    return {
      arquivos: publicaveis,
      ci: {
        incluido: false,
        motivo:
          'A conexão com o GitHub não tem permissão para workflows do Actions. Desconecte e conecte o GitHub de novo para incluir o CI na próxima publicação.',
      },
    };
  }

  const arquivos = [...publicaveis.filter((a) => a.caminho !== workflow.caminho), { caminho: workflow.caminho, conteudo: workflow.conteudo }];
  return {
    arquivos,
    ci: {
      incluido: true,
      caminho: workflow.caminho,
      projetos: workflow.projetos.map((p) => ({ pasta: p.pasta || '.', stack: p.stack })),
    },
  };
}

module.exports = {
  CAMINHO_WORKFLOW,
  escalar,
  passoYaml,
  detectarProjetos,
  montarWorkflowCi,
  temEscopoWorkflow,
  incluirWorkflowCi,
};
