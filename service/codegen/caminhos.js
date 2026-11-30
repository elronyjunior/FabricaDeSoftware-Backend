// Validação dos caminhos de arquivo que a IA propõe para o código gerado.
//
// O caminho vem de saída de IA (e depois de JSON salvo no banco), então é
// entrada não confiável: ele acaba virando um arquivo num repositório do
// GitHub e uma entrada de árvore de arquivos no app. Aceitamos só caminhos
// relativos, simples e de arquivos de TEXTO - nada de "..", barra inicial,
// barra invertida, unidade de disco, .git, .env real nem binários.
//
// Este módulo é usado em três lugares (planejamento, validação do documento
// salvo e publicação no GitHub) para a regra ser uma só.

const MAX_PROFUNDIDADE = 8;
const MAX_TAMANHO_SEGMENTO = 100;
const MAX_TAMANHO_CAMINHO = 200;

const EXTENSOES_TEXTO = new Set([
  // web / js
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'vue', 'svelte', 'html', 'htm', 'css', 'scss', 'sass', 'less',
  // dados / config
  'json', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'xml', 'properties', 'graphql', 'gql', 'prisma', 'sql',
  // documentação
  'md', 'txt', 'rst',
  // linguagens
  'py', 'rb', 'php', 'java', 'kt', 'kts', 'go', 'rs', 'cs', 'cpp', 'cc', 'c', 'h', 'hpp', 'swift', 'dart',
  'gradle', 'sh', 'bat', 'ps1', 'ex', 'exs', 'scala', 'lua', 'r',
]);

// Arquivos sem extensão (ou só com "extensão" de ponto inicial) que são texto.
const NOMES_PERMITIDOS = new Set([
  'dockerfile', 'makefile', 'procfile', 'license', 'gemfile', 'rakefile',
  '.gitignore', '.gitattributes', '.dockerignore', '.editorconfig',
  '.prettierrc', '.prettierignore', '.eslintrc', '.eslintignore', '.nvmrc', '.babelrc',
  '.env.example',
]);

// Lockfiles: a IA não consegue produzir um válido, sairia lixo.
const NOMES_PROIBIDOS = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.lock', 'gemfile.lock',
  'poetry.lock', 'pubspec.lock', 'cargo.lock', 'go.sum',
]);

const SEGMENTOS_PROIBIDOS = new Set(['.git', '.svn', '.hg', 'node_modules']);

// Nomes reservados do Windows: quebram o checkout do repositório lá.
const RESERVADOS_WINDOWS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const SEGMENTO_VALIDO = /^[A-Za-z0-9._@+()[\]-]+$/;

const LINGUAGENS = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  vue: 'vue', svelte: 'svelte', html: 'html', htm: 'html',
  css: 'css', scss: 'scss', sass: 'sass', less: 'less',
  json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'ini',
  xml: 'xml', properties: 'properties', graphql: 'graphql', gql: 'graphql', prisma: 'prisma', sql: 'sql',
  md: 'markdown', txt: 'text', rst: 'text',
  py: 'python', rb: 'ruby', php: 'php', java: 'java', kt: 'kotlin', kts: 'kotlin', go: 'go', rs: 'rust',
  cs: 'csharp', cpp: 'cpp', cc: 'cpp', c: 'c', h: 'c', hpp: 'cpp', swift: 'swift', dart: 'dart',
  gradle: 'groovy', sh: 'shell', bat: 'batch', ps1: 'powershell', ex: 'elixir', exs: 'elixir',
  scala: 'scala', lua: 'lua', r: 'r',
};

function extensaoDe(nomeArquivo) {
  const ponto = nomeArquivo.lastIndexOf('.');
  // ".gitignore" (ponto só no início) não tem extensão.
  if (ponto <= 0) return '';
  return nomeArquivo.slice(ponto + 1).toLowerCase();
}

// Retorna { ok: true, caminho } com o caminho normalizado (sem "./" inicial),
// ou { ok: false, motivo } descrevendo o primeiro problema.
function validarCaminho(entrada) {
  if (typeof entrada !== 'string') {
    return { ok: false, motivo: 'deve ser texto' };
  }

  let caminho = entrada.trim();
  if (caminho.startsWith('./')) caminho = caminho.slice(2);

  if (!caminho) return { ok: false, motivo: 'está vazio' };
  if (caminho.length > MAX_TAMANHO_CAMINHO) {
    return { ok: false, motivo: `passa de ${MAX_TAMANHO_CAMINHO} caracteres` };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(caminho)) {
    return { ok: false, motivo: 'contém caracteres de controle' };
  }
  if (caminho.includes('\\')) return { ok: false, motivo: 'não pode conter barra invertida' };
  if (caminho.startsWith('/')) return { ok: false, motivo: 'deve ser relativo (sem barra inicial)' };
  if (/^[A-Za-z]:/.test(caminho)) return { ok: false, motivo: 'não pode começar com unidade de disco' };
  if (caminho.endsWith('/')) return { ok: false, motivo: 'deve apontar para um arquivo, não para uma pasta' };

  const segmentos = caminho.split('/');
  if (segmentos.length > MAX_PROFUNDIDADE) {
    return { ok: false, motivo: `profundidade maior que ${MAX_PROFUNDIDADE} níveis` };
  }

  for (const segmento of segmentos) {
    if (!segmento) return { ok: false, motivo: 'contém segmento vazio ("//")' };
    if (segmento === '.' || segmento === '..') {
      return { ok: false, motivo: 'não pode conter "." ou ".." como segmento' };
    }
    if (segmento.length > MAX_TAMANHO_SEGMENTO) {
      return { ok: false, motivo: `segmento passa de ${MAX_TAMANHO_SEGMENTO} caracteres` };
    }
    if (!SEGMENTO_VALIDO.test(segmento)) {
      return { ok: false, motivo: `segmento "${segmento}" tem caracteres não permitidos` };
    }
    if (segmento.endsWith('.')) {
      return { ok: false, motivo: `segmento "${segmento}" não pode terminar com ponto` };
    }
    if (SEGMENTOS_PROIBIDOS.has(segmento.toLowerCase())) {
      return { ok: false, motivo: `pasta "${segmento}" não é permitida` };
    }
    const semExtensao = segmento.split('.')[0];
    if (RESERVADOS_WINDOWS.test(semExtensao)) {
      return { ok: false, motivo: `nome reservado do Windows: "${segmento}"` };
    }
  }

  // GitHub recusa criar/alterar workflows com token sem escopo "workflow".
  if (caminho.toLowerCase().startsWith('.github/workflows/')) {
    return { ok: false, motivo: 'workflows do GitHub Actions não são gerados' };
  }

  const nome = segmentos[segmentos.length - 1];
  const nomeBaixo = nome.toLowerCase();

  // .env real nunca; só .env.example.
  if (nomeBaixo === '.env' || (nomeBaixo.startsWith('.env.') && nomeBaixo !== '.env.example')) {
    return { ok: false, motivo: 'arquivos .env não são permitidos (use .env.example)' };
  }
  if (NOMES_PROIBIDOS.has(nomeBaixo)) {
    return { ok: false, motivo: `"${nome}" não pode ser gerado` };
  }

  if (!NOMES_PERMITIDOS.has(nomeBaixo)) {
    const extensao = extensaoDe(nome);
    if (!extensao || !EXTENSOES_TEXTO.has(extensao)) {
      return { ok: false, motivo: `extensão não permitida em "${nome}" (só arquivos de texto)` };
    }
  }

  return { ok: true, caminho };
}

// Rótulo da linguagem para realce/ícone no app.
function linguagemDoCaminho(caminho) {
  const nome = String(caminho).split('/').pop();
  const nomeBaixo = nome.toLowerCase();
  if (nomeBaixo === 'dockerfile') return 'dockerfile';
  if (nomeBaixo === 'makefile') return 'makefile';
  return LINGUAGENS[extensaoDe(nome)] || 'text';
}

// Dado uma lista de caminhos JÁ normalizados, devolve a lista de problemas
// entre eles (duplicados sem diferenciar maiúscula/minúscula, e caminho que é
// arquivo e pasta ao mesmo tempo). Lista vazia = sem conflitos.
function detectarConflitos(caminhos) {
  const problemas = [];
  const vistos = new Map();
  const pastas = new Set();

  for (const caminho of caminhos) {
    const baixo = caminho.toLowerCase();
    if (vistos.has(baixo)) {
      problemas.push(`caminho duplicado: ${caminho}`);
      continue;
    }
    vistos.set(baixo, caminho);

    const partes = baixo.split('/');
    for (let i = 1; i < partes.length; i += 1) {
      pastas.add(partes.slice(0, i).join('/'));
    }
  }

  for (const [baixo, caminho] of vistos) {
    if (pastas.has(baixo)) {
      problemas.push(`"${caminho}" é arquivo e também pasta de outros arquivos`);
    }
  }

  return problemas;
}

// ---------------------------------------------------------------------------
// Classificação de arquivos (usada no planejamento e na montagem dos prompts)
// ---------------------------------------------------------------------------

const NOMES_DE_MANIFESTO = new Set([
  'package.json', 'requirements.txt', 'pyproject.toml', 'pipfile', 'pubspec.yaml', 'pom.xml',
  'build.gradle', 'build.gradle.kts', 'go.mod', 'cargo.toml', 'composer.json', 'gemfile',
]);

// Arquivos que não dependem de código nenhum (nada a "ver" antes de escrever).
const NOMES_INDEPENDENTES = new Set([
  '.gitignore', '.gitattributes', '.dockerignore', '.editorconfig', 'license',
]);

const PADRAO_DE_TESTE =
  /(^|\/)(tests?|__tests__|specs?|e2e)\/|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|dart)$/i;

function nomeDoArquivo(caminho) {
  return String(caminho).split('/').pop().toLowerCase();
}

function eManifestoDeDependencias(caminho) {
  return NOMES_DE_MANIFESTO.has(nomeDoArquivo(caminho));
}

// Manifestos de dependências, README e .env.example resumem o projeto inteiro
// (o que o código usa, como rodar) em vez de implementar uma parte dele:
// precisam enxergar TODOS os outros arquivos, não só alguns.
function eArquivoAgregador(caminho) {
  const nome = nomeDoArquivo(caminho);
  return eManifestoDeDependencias(caminho) || nome === 'readme.md' || nome === '.env.example';
}

function eArquivoIndependente(caminho) {
  return NOMES_INDEPENDENTES.has(nomeDoArquivo(caminho));
}

function eArquivoDeTeste(caminho) {
  return PADRAO_DE_TESTE.test(caminho);
}

// Documentação além do README (guias, ADRs...).
function eArquivoDeDocumentacao(caminho) {
  if (eArquivoAgregador(caminho)) return false;
  return /\.(md|rst)$/i.test(caminho) || /(^|\/)docs?\//i.test(caminho);
}

module.exports = {
  validarCaminho,
  linguagemDoCaminho,
  detectarConflitos,
  eManifestoDeDependencias,
  eArquivoAgregador,
  eArquivoIndependente,
  eArquivoDeTeste,
  eArquivoDeDocumentacao,
  MAX_PROFUNDIDADE,
  MAX_TAMANHO_CAMINHO,
};
