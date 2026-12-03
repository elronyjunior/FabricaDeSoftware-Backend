// GitHub Pages: publica uma prévia do código gerado como site.
//
// Dois modos, escolhidos pelos arquivos (planejarPages):
// - "branch": site estático pronto (index.html na raiz ou em docs/, sem build).
//   O Pages serve os arquivos do próprio branch; é ligado DEPOIS do envio.
// - "actions": app que precisa compilar (React com Vite ou Create React App,
//   Flutter Web), na raiz ou numa pasta de primeiro nível ("frontend/").
//   Vai junto um workflow do GitHub Actions (fabrica-pages.yml) que compila e
//   publica o resultado a cada push no branch. O Pages é ligado ANTES do envio
//   (build_type "workflow"), para o primeiro push já publicar.
//
// Regras:
// - Projeto do tipo API não tem tela: o pedido é recusado antes de qualquer
//   chamada ao GitHub. Web, Mobile, Desktop e Híbrido podem pedir (um app
//   Flutter mobile também compila para a web).
// - O modo "actions" precisa do escopo "workflow" no token (o mesmo do CI).
// - Uma falha aqui NUNCA desfaz a publicação: o código já está no repositório e
//   o resultado explica o motivo (`pages: { ativado: false, motivo }`).

const pool = require('../../db');
const githubClient = require('./githubClient');
const { temEscopoWorkflow, escalar, passoYaml } = require('./workflowCi');

const { GithubError } = githubClient;

const CAMINHO_WORKFLOW_PAGES = '.github/workflows/fabrica-pages.yml';

const MSG_SEM_INTERFACE = 'O GitHub Pages não se aplica a projetos do tipo API: não há tela para mostrar.';
const MSG_PRIVADO =
  'O GitHub não liberou o Pages para este repositório privado (no plano gratuito, o Pages só funciona em repositório público). ' +
  'Deixe o repositório público ou use um plano pago e ligue em Settings → Pages.';
const MSG_RECUSADO =
  'O GitHub não permitiu ligar o Pages neste repositório (ex.: Pages desligado na organização). Ligue manualmente em Settings → Pages.';
const MSG_SEM_ESCOPO =
  'Para compilar o app e publicar a prévia, a conexão com o GitHub precisa da permissão de workflows do Actions. ' +
  'Desconecte e conecte o GitHub de novo e publique outra vez.';
const MSG_WORKFLOW_RECUSADO =
  'O GitHub recusou o arquivo de workflow do Actions, então o app não é compilado para o Pages. ' +
  'Confira as permissões do Actions do repositório e publique de novo.';
const STACKS_SUPORTADAS = 'a prévia compila apps React com Vite ou Create React App e apps Flutter Web';

const TIPOS_COM_TELA = new Set(['web', 'mobile', 'desktop', 'hibrido', 'web e mobile']);

// Pastas de primeiro nível olhadas primeiro quando há mais de um app.
const PASTAS_PREFERIDAS = ['frontend', 'web', 'client', 'app', 'site', 'mobile'];

function semAcento(texto) {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// Tipos com tela podem pedir o Pages; API (e tipo vazio/desconhecido) não.
function projetoAceitaPages(tipo) {
  return typeof tipo === 'string' && TIPOS_COM_TELA.has(semAcento(tipo).trim().toLowerCase().replace(/\s+/g, ' '));
}

async function tipoDoProjeto(projetoId) {
  const r = await pool.query('SELECT tipo FROM projetos WHERE id = $1', [projetoId]);
  return r.rows[0]?.tipo ?? null;
}

// Lê `pages` do corpo: ausente/null => false. Devolve { pages } ou { erro }.
function lerPedidoDePages(valor) {
  if (valor === undefined || valor === null) return { pages: false };
  if (typeof valor !== 'boolean') return { erro: 'O campo "pages" deve ser verdadeiro ou falso.' };
  return { pages: valor };
}

// ------------------------------------------------------------- detecção

function normalizarArquivos(arquivos) {
  return (Array.isArray(arquivos) ? arquivos : [])
    .filter((a) => a && typeof a.caminho === 'string')
    .map((a) => ({
      caminho: a.caminho.replace(/\\/g, '/').replace(/^\.\//, ''),
      conteudo: typeof a.conteudo === 'string' ? a.conteudo : '',
    }));
}

function lerJson(conteudo) {
  try {
    const dados = JSON.parse(conteudo);
    return dados && typeof dados === 'object' && !Array.isArray(dados) ? dados : null;
  } catch {
    return null;
  }
}

// Pasta de saída do Vite (build.outDir), quando o vite.config a muda. Só um
// texto simples entre aspas; qualquer outra coisa fica no padrão "dist".
function saidaDoVite(porCaminho, prefixo) {
  for (const nome of ['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vite.config.mts']) {
    const config = porCaminho.get(`${prefixo}${nome}`);
    if (!config) continue;
    const m = /outDir\s*:\s*['"]([A-Za-z0-9._/-]+)['"]/.exec(config.conteudo);
    if (m && !m[1].startsWith('/') && !m[1].split('/').includes('..')) return m[1].replace(/\/+$/, '');
  }
  return 'dist';
}

// Nome do pacote no pubspec (o `flutter create` exige um identificador Dart).
function nomeDoPubspec(conteudo) {
  const m = /^name:\s*["']?([A-Za-z0-9_]+)["']?\s*$/m.exec(conteudo);
  return m && /^[a-z_][a-z0-9_]*$/.test(m[1]) ? m[1] : 'app';
}

function ehFlutter(pubspec) {
  return /^\s*flutter\s*:/m.test(pubspec) || /sdk:\s*flutter/.test(pubspec);
}

// App que compila para a web na `pasta` ('' = raiz). Devolve
// { stack, pasta, saida, ... }, { motivo } (precisa de build, mas a stack não é
// suportada) ou null (não há app compilável ali).
function appDaPasta(porCaminho, pasta) {
  const prefixo = pasta ? `${pasta}/` : '';

  const manifesto = porCaminho.get(`${prefixo}package.json`);
  if (manifesto) {
    const pacote = lerJson(manifesto.conteudo) || {};
    const build = typeof pacote.scripts?.build === 'string' ? pacote.scripts.build.trim() : '';
    if (build) {
      const deps = { ...(pacote.dependencies || {}), ...(pacote.devDependencies || {}) };
      if (deps.vite || /\bvite\b/.test(build)) {
        return { stack: 'vite', pasta, saida: saidaDoVite(porCaminho, prefixo) };
      }
      if (deps['react-scripts'] || /react-scripts/.test(build)) return { stack: 'cra', pasta, saida: 'build' };
      if (deps.next) {
        return {
          motivo: `Projetos Next.js precisam de exportação estática (output: "export") para o GitHub Pages; ${STACKS_SUPORTADAS}.`,
        };
      }
      return { motivo: `O site precisa ser compilado (o package.json tem script "build") e ${STACKS_SUPORTADAS}.` };
    }
  }

  const pubspec = porCaminho.get(`${prefixo}pubspec.yaml`);
  if (pubspec && ehFlutter(pubspec.conteudo)) {
    return { stack: 'flutter', pasta, saida: 'build/web', nomeProjeto: nomeDoPubspec(pubspec.conteudo) };
  }
  return null;
}

// Pastas de primeiro nível com package.json ou pubspec.yaml, preferidas antes.
function subpastasCandidatas(arquivos) {
  const pastas = new Set();
  for (const { caminho } of arquivos) {
    const m = /^([^/]+)\/(package\.json|pubspec\.yaml)$/.exec(caminho);
    if (m && !['node_modules', 'docs', 'build', 'dist'].includes(m[1])) pastas.add(m[1]);
  }
  const ordem = (p) => {
    const i = PASTAS_PREFERIDAS.indexOf(p.toLowerCase());
    return i === -1 ? PASTAS_PREFERIDAS.length : i;
  };
  return [...pastas].sort((a, b) => ordem(a) - ordem(b) || a.localeCompare(b));
}

// Como publicar a prévia. Devolve:
//   { modo: 'branch', pasta: '/' | '/docs' }
//   { modo: 'actions', app: { stack, pasta, saida, ... } }
//   { motivo }
function planejarPages(arquivosBrutos) {
  const arquivos = normalizarArquivos(arquivosBrutos);
  const porCaminho = new Map(arquivos.map((a) => [a.caminho, a]));

  const raiz = appDaPasta(porCaminho, '');
  if (raiz?.stack) return { modo: 'actions', app: raiz };
  if (!raiz && porCaminho.has('index.html')) return { modo: 'branch', pasta: '/' };

  let motivo = raiz?.motivo ?? null;
  for (const pasta of subpastasCandidatas(arquivos)) {
    const app = appDaPasta(porCaminho, pasta);
    if (app?.stack) return { modo: 'actions', app };
    motivo = motivo ?? app?.motivo ?? null;
  }

  if (!raiz && porCaminho.has('docs/index.html')) return { modo: 'branch', pasta: '/docs' };
  return {
    motivo: motivo ?? `Não há um index.html na raiz nem em docs/, nem um app para compilar: ${STACKS_SUPORTADAS}.`,
  };
}

// De onde o branch serve o site estático, ou { motivo } (inclusive quando o
// código precisa de build: aí o caminho é o modo "actions").
function pastaDoSite(arquivos) {
  const plano = planejarPages(arquivos);
  if (plano.modo === 'branch') return { pasta: plano.pasta };
  if (plano.modo === 'actions') return { motivo: 'O site precisa ser compilado: ele é publicado pelo GitHub Actions.' };
  return { motivo: plano.motivo };
}

// ------------------------------------------------------------- workflow

function passosDoApp(app) {
  if (app.stack === 'flutter') {
    // Sem web/index.html (ou sem o marcador do base href), o `flutter create`
    // cria o esqueleto web: index.html, manifest e ícones (binários que a IA não
    // gera). Ele não sobrescreve os arquivos que já existem.
    const esqueleto = [
      'if [ ! -f web/index.html ] || ! grep -q FLUTTER_BASE_HREF web/index.html; then',
      '  rm -f web/index.html',
      `  flutter create . --platforms=web --project-name ${app.nomeProjeto}`,
      'fi',
    ].join('\n');
    return [
      { uses: 'subosito/flutter-action@v2', with: { channel: 'stable' } },
      { name: 'Esqueleto web', run: esqueleto },
      { name: 'Dependências', run: 'flutter pub get' },
      { name: 'Compilar', run: 'flutter build web --release --base-href "$BASE_PATH"' },
    ];
  }

  const node = { uses: 'actions/setup-node@v4', with: { 'node-version': '20' } };
  // Lockfiles não são gerados: npm install resolve as versões do package.json.
  const instalar = { name: 'Instalar dependências', run: 'npm install --no-audit --no-fund' };
  if (app.stack === 'cra') {
    // PUBLIC_URL é o caminho do site; CI=false para avisos do lint não
    // derrubarem o build.
    return [node, instalar, { name: 'Compilar', run: 'PUBLIC_URL="$BASE_PATH" CI=false npm run build' }];
  }
  // Vite: --base com o caminho do repositório (usuario.github.io/<repo>/).
  return [node, instalar, { name: 'Compilar', run: 'npx vite build --base="$BASE_PATH"' }];
}

// Workflow que compila o app e publica no Pages a cada push no `branch`.
function montarWorkflowPages(app, { branch }) {
  const artefato = [app.pasta, app.saida].filter(Boolean).join('/');
  const linhas = [
    '# Gerado pela Fábrica de Software: compila o app e publica a prévia no',
    '# GitHub Pages a cada push no branch.',
    'name: Pages',
    '',
    'on:',
    '  push:',
    `    branches: [${escalar(branch)}]`,
    '  workflow_dispatch:',
    '',
    'permissions:',
    '  contents: read',
    '  pages: write',
    '  id-token: write',
    '',
    'concurrency:',
    '  group: pages',
    '  cancel-in-progress: false',
    '',
    'jobs:',
    '  build:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 30',
    '    env:',
    '      BASE_PATH: "/${{ github.event.repository.name }}/"',
  ];
  if (app.pasta) linhas.push('    defaults:', '      run:', `        working-directory: ${escalar(app.pasta)}`);
  linhas.push('    steps:', '      - uses: actions/checkout@v4');
  for (const passo of passosDoApp(app)) linhas.push(...passoYaml(passo));
  // Recarregar uma rota do app (ex.: /repo/clientes) cai no 404.html: sendo uma
  // cópia do index.html, o roteamento do próprio app assume.
  linhas.push(...passoYaml({ name: 'Rotas do app', run: `cp ${app.saida}/index.html ${app.saida}/404.html` }));
  linhas.push('      - uses: actions/upload-pages-artifact@v3', '        with:', `          path: ${escalar(artefato)}`);
  linhas.push(
    '',
    '  deploy:',
    '    needs: build',
    '    runs-on: ubuntu-latest',
    '    environment:',
    '      name: github-pages',
    '      url: ${{ steps.deployment.outputs.page_url }}',
    '    steps:',
    '      - id: deployment',
    '        uses: actions/deploy-pages@v4'
  );
  return { caminho: CAMINHO_WORKFLOW_PAGES, conteudo: `${linhas.join('\n')}\n` };
}

// ------------------------------------------------------------ orquestração

function motivoDaRecusa(erro, privado, contexto) {
  if (erro instanceof GithubError && erro.codigo === 'pages_indisponivel') return privado ? MSG_PRIVADO : MSG_RECUSADO;
  const detalhe = erro instanceof GithubError ? erro.message : 'Erro interno.';
  console.error('Não foi possível ligar o GitHub Pages:', detalhe);
  return `${contexto}: ${detalhe}`;
}

// ANTES do envio. Decide o modo e, no modo "actions", liga o Pages (build_type
// workflow) e monta o workflow que vai no commit. Nunca lança. Devolve:
//   { modo: 'branch', pasta }
//   { modo: 'actions', app, url, workflow: { caminho, conteudo } }
//   { resultado: { ativado: false, motivo } }   (nada a fazer depois)
async function prepararPages(token, { owner, nome, branch, privado, arquivos, scope }) {
  const plano = planejarPages(arquivos);
  if (plano.motivo) return { resultado: { ativado: false, motivo: plano.motivo } };
  if (plano.modo === 'branch') return plano;

  if (!temEscopoWorkflow(scope)) return { resultado: { ativado: false, motivo: MSG_SEM_ESCOPO } };
  try {
    const { url } = await githubClient.ativarPages(token, { owner, nome, modo: 'workflow' });
    return { ...plano, url, workflow: montarWorkflowPages(plano.app, { branch }) };
  } catch (erro) {
    return { resultado: { ativado: false, motivo: motivoDaRecusa(erro, privado, 'O Pages não foi ligado') } };
  }
}

// DEPOIS do envio. `workflowEnviado`: o workflow do Pages entrou no commit.
// Nunca lança: { ativado: true, url, ... } ou { ativado: false, motivo }.
async function concluirPages(token, plano, { owner, nome, branch, privado, workflowEnviado = false }) {
  if (plano.resultado) return plano.resultado;

  if (plano.modo === 'actions') {
    if (!workflowEnviado) return { ativado: false, motivo: MSG_WORKFLOW_RECUSADO };
    return {
      ativado: true,
      url: plano.url,
      modo: 'actions',
      stack: plano.app.stack,
      ...(plano.app.pasta ? { pasta: plano.app.pasta } : {}),
      workflow: CAMINHO_WORKFLOW_PAGES,
    };
  }

  try {
    const { url } = await githubClient.ativarPages(token, { owner, nome, branch, pasta: plano.pasta });
    return { ativado: true, url, pasta: plano.pasta };
  } catch (erro) {
    return { ativado: false, motivo: motivoDaRecusa(erro, privado, 'O código foi publicado, mas o Pages não foi ligado') };
  }
}

module.exports = {
  CAMINHO_WORKFLOW_PAGES,
  MSG_SEM_INTERFACE,
  projetoAceitaPages,
  tipoDoProjeto,
  lerPedidoDePages,
  planejarPages,
  pastaDoSite,
  montarWorkflowPages,
  prepararPages,
  concluirPages,
};
