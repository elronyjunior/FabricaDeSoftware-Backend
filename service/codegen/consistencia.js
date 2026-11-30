// Verificação ESTÁTICA de consistência do código gerado (nada é executado):
// acha imports relativos que apontam para arquivos que não existem no conjunto
// gerado - o defeito mais comum de um projeto escrito arquivo a arquivo (o plano
// esquece um arquivo que outro importa, ou um corte por limite remove um arquivo
// ainda referenciado) e o que mais salta aos olhos de quem abre o código
// ("Cannot find module").
//
// Só entende JavaScript/TypeScript, que é onde a checagem por regex é confiável.
// Para outras linguagens devolve lista vazia: elas simplesmente não são
// verificadas (ponto de extensão: cada linguagem teria o seu extrator).
const path = require('path');
const { builtinModules } = require('module');

const EXTENSOES_JS = ['js', 'jsx', 'mjs', 'cjs'];
const EXTENSOES_TS = ['ts', 'tsx', 'mts', 'cts'];
const EXTENSOES_VERIFICAVEIS = new Set([...EXTENSOES_JS, ...EXTENSOES_TS]);

// Extensões que o Node/TypeScript completam sozinhos num import sem extensão.
const EXTENSOES_RESOLVIVEIS = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json'];
// Arquivos de texto que a IA pode escrever quando o import traz extensão.
const EXTENSOES_GERAVEIS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json']);
// Importar estes não é "arquivo de código faltando": nunca tentamos gerá-los.
const EXTENSOES_DE_RECURSO = new Set([
  'css', 'scss', 'sass', 'less', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'ico', 'webp',
  'woff', 'woff2', 'ttf', 'eot', 'otf', 'mp3', 'mp4', 'wasm', 'node',
]);

const PADROES_DE_IMPORT = [
  // import x from 'y' | import { a } from 'y' | import * as x from 'y' | import 'y'
  /\bimport\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  // export * from 'y' | export { a } from 'y'
  /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s+['"]([^'"]+)['"]/g,
  // require('y')
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  // import('y')
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

function extensaoDe(caminho) {
  const nome = caminho.split('/').pop();
  const ponto = nome.lastIndexOf('.');
  return ponto > 0 ? nome.slice(ponto + 1).toLowerCase() : '';
}

// Tira comentários para um "import" dentro de um comentário não contar. O
// cuidado com "://" evita cortar URLs dentro de strings.
function removerComentarios(codigo) {
  return codigo.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
}

// Todos os imports de um arquivo JS/TS, sem repetir o mesmo especificador.
// Cada item: { especificador, trecho } - `trecho` é a própria instrução de
// import (uma linha), usada como evidência do que o importador espera.
function extrairImports(caminho, conteudo) {
  if (!EXTENSOES_VERIFICAVEIS.has(extensaoDe(caminho))) return [];

  const achados = new Map();
  const limpo = removerComentarios(conteudo);

  for (const padrao of PADROES_DE_IMPORT) {
    for (const encontro of limpo.matchAll(padrao)) {
      const especificador = encontro[1];
      if (!achados.has(especificador)) {
        achados.set(especificador, {
          especificador,
          trecho: encontro[0].replace(/\s+/g, ' ').trim().slice(0, 300),
        });
      }
    }
  }

  return [...achados.values()];
}

// Só os imports RELATIVOS ("./x", "../x").
function extrairImportsRelativos(caminho, conteudo) {
  return extrairImports(caminho, conteudo).filter(
    ({ especificador }) => especificador.startsWith('./') || especificador.startsWith('../')
  );
}

function caminhoBase(origem, especificador) {
  return path.posix.normalize(path.posix.join(path.posix.dirname(origem), especificador));
}

// O arquivo (entre `existentes`) que o import resolve, ou null.
function resolverImport(origem, especificador, existentes) {
  const base = caminhoBase(origem, especificador);
  if (base.startsWith('..')) return null;

  const candidatos = [base];
  const extensao = extensaoDe(base);
  const semExtensao = extensao ? base.slice(0, -(extensao.length + 1)) : base;

  // TypeScript em ESM importa "./a.js" para um arquivo que é a.ts.
  if (EXTENSOES_JS.includes(extensao)) {
    for (const ts of EXTENSOES_TS) candidatos.push(`${semExtensao}.${ts}`);
  }
  for (const ext of EXTENSOES_RESOLVIVEIS) {
    candidatos.push(`${base}.${ext}`, `${base}/index.${ext}`);
  }

  return candidatos.find((candidato) => existentes.has(candidato)) || null;
}

// Caminho do arquivo que deveria existir para este import funcionar, ou null
// quando o import não é de um arquivo de código que a IA consiga escrever.
function sugerirCaminhoDestino(origem, especificador) {
  const base = caminhoBase(origem, especificador);
  if (base.startsWith('..') || base.startsWith('/')) return null;

  const extensaoOrigem = extensaoDe(origem);
  const origemEhTs = EXTENSOES_TS.includes(extensaoOrigem);
  const extensao = extensaoDe(base);

  if (EXTENSOES_DE_RECURSO.has(extensao)) return null;

  if (EXTENSOES_GERAVEIS.has(extensao)) {
    // "./a.js" escrito num arquivo TypeScript (ESM) é o a.ts.
    if (origemEhTs && EXTENSOES_JS.includes(extensao)) return `${base.slice(0, -(extensao.length + 1))}.ts`;
    return base;
  }

  // Sem extensão de código ("./weather.repository", "./strategies/jwt.strategy"):
  // usa a do importador (componentes TSX costumam ser importados por TSX).
  const nome = base.split('/').pop();
  if (extensaoOrigem === 'tsx' && /^[A-Z]/.test(nome)) return `${base}.tsx`;
  return `${base}.${origemEhTs ? 'ts' : 'js'}`;
}

// arquivos: [{ caminho, conteudo }] a verificar; existentes: Set de TODOS os
// caminhos que valem como existentes. Devolve os imports relativos que não
// resolvem: [{ origem, especificador, trecho, destino }] (`destino` pode ser
// null quando não dá para gerar o que falta, ex.: imagem ou .css).
function encontrarImportsQuebrados(arquivos, existentes) {
  const quebrados = [];

  for (const { caminho, conteudo } of arquivos) {
    for (const { especificador, trecho } of extrairImportsRelativos(caminho, conteudo)) {
      if (resolverImport(caminho, especificador, existentes)) continue;
      quebrados.push({
        origem: caminho,
        especificador,
        trecho,
        destino: sugerirCaminhoDestino(caminho, especificador),
      });
    }
  }

  return quebrados;
}

// ---------------------------------------------------------------------------
// Pacotes importados x package.json
// ---------------------------------------------------------------------------

const MODULOS_NATIVOS = new Set(builtinModules.map((nome) => nome.replace(/^node:/, '').split('/')[0]));

// "@nestjs/common/decorators" -> "@nestjs/common"; "lodash/fp" -> "lodash";
// null para o que não é pacote (nativo com prefixo node:, alias "@/x", "#x").
function nomeDoPacote(especificador) {
  if (especificador.startsWith('node:')) return null;
  const partes = especificador.split('/');
  if (especificador.startsWith('@')) {
    return partes.length >= 2 && partes[0].length > 1 ? `${partes[0]}/${partes[1]}` : null;
  }
  return /^[A-Za-z0-9]/.test(partes[0]) ? partes[0] : null;
}

// Pacotes de terceiros que o código importa e o package.json NÃO declara.
// Devolve [{ pacote, usadoPor: [caminhos] }]. Não conta módulos nativos do Node
// nem imports de pasta do próprio projeto ("src/..." com baseUrl, "@app/..."
// como alias de pasta): checar isso seria barulho.
function encontrarPacotesNaoDeclarados(arquivos, textoDoPackageJson) {
  let manifesto;
  try {
    manifesto = JSON.parse(textoDoPackageJson);
  } catch {
    return [];
  }
  if (typeof manifesto !== 'object' || manifesto === null) return [];

  const declarados = new Set(
    ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((chave) =>
      Object.keys(manifesto[chave] || {})
    )
  );
  const pastasDoProjeto = new Set(
    arquivos.map((a) => a.caminho).filter((c) => c.includes('/')).map((c) => c.split('/')[0])
  );

  const faltando = new Map();
  for (const { caminho, conteudo } of arquivos) {
    for (const { especificador } of extrairImports(caminho, conteudo)) {
      if (especificador.startsWith('.')) continue;
      const pacote = nomeDoPacote(especificador);
      if (!pacote || declarados.has(pacote) || MODULOS_NATIVOS.has(pacote)) continue;
      if (pastasDoProjeto.has(pacote.replace(/^@/, '').split('/')[0])) continue;

      if (!faltando.has(pacote)) faltando.set(pacote, []);
      if (!faltando.get(pacote).includes(caminho)) faltando.get(pacote).push(caminho);
    }
  }

  return [...faltando.entries()].map(([pacote, usadoPor]) => ({ pacote, usadoPor }));
}

module.exports = {
  extrairImports,
  extrairImportsRelativos,
  resolverImport,
  sugerirCaminhoDestino,
  encontrarImportsQuebrados,
  encontrarPacotesNaoDeclarados,
  nomeDoPacote,
};
