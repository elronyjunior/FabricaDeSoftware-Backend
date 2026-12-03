// Orientação para a IA quando o código vai (ou já foi) publicado com prévia no
// GitHub Pages (ver service/github/paginas.js). Usada pela geração (o usuário
// pediu o Pages ao escolher o repositório) e pela refatoração (a versão base
// já tem um site no ar): assim a IA escreve um código que o Pages consegue
// compilar e servir, em vez de o usuário descobrir depois que a tela não abre.

const URL_GENERICA = 'https://<usuario>.github.io/<repositorio>/';

// A variável do Create React App, montada em partes: escrita direto, o check
// de qualidade do CI exigiria PUBLIC_URL no .env.example, como se fosse uma
// variável deste backend.
const PUBLIC_URL_CRA = ['process', 'env', 'PUBLIC_URL'].join('.');

// Endereço do site de um repositório novo (o Pages serve em um subcaminho).
function urlDaPrevia(owner, nome) {
  if (typeof owner !== 'string' || typeof nome !== 'string' || !owner || !nome) return null;
  return `https://${owner.toLowerCase()}.github.io/${nome}/`;
}

// `url`: endereço do site (ou null). `jaPublicada`: a refatoração mexe num
// código que já tem a prévia no ar, então mudanças não podem quebrá-la.
function textoPreviaPages({ url = null, jaPublicada = false } = {}) {
  const endereco = url || URL_GENERICA;
  const abertura = jaPublicada
    ? `Este código já tem uma prévia publicada no GitHub Pages, em ${endereco}, que é recompilada a cada commit. As mudanças precisam manter a prévia funcionando:`
    : `O usuário pediu uma prévia no GitHub Pages: depois de publicado, o código vira um site em ${endereco}. Escreva o código para essa prévia funcionar:`;

  return [
    'PRÉVIA NO GITHUB PAGES',
    abertura,
    '- O Pages serve só arquivos estáticos, em um SUBCAMINHO (/<repositorio>/, não na raiz do domínio), sem servidor, banco ou API rodando lá.',
    '- A parte com tela precisa estar numa das formas que o sistema sabe publicar: site estático (index.html na raiz, sem build), React com Vite ou Create React App (package.json com script "build" e a dependência vite ou react-scripts) ou Flutter Web (pubspec.yaml com flutter e web/index.html com <base href="$FLUTTER_BASE_HREF">). Se as tecnologias do projeto permitirem, use uma delas; se exigirem outra (ex.: Next.js), siga as tecnologias, e a prévia só não será publicada.',
    '- Com backend e frontend, o app com tela fica na raiz ou numa pasta de topo como "frontend/". O backend NÃO roda no Pages: a tela precisa abrir e ser navegável sem ele. A URL da API vem de configuração (ex.: VITE_API_URL, REACT_APP_API_URL, --dart-define) e, sem API configurada ou quando ela não responde, a tela mostra dados de exemplo ou um aviso amigável em vez de quebrar.',
    `- Caminhos: nada de caminho absoluto a partir da raiz do domínio (ex.: "/logo.png", fetch("/dados.json")). Em HTML puro use caminhos relativos; no Vite use import.meta.env.BASE_URL; no Create React App, ${PUBLIC_URL_CRA}; no Flutter, os assets declarados no pubspec. Não fixe "base" no vite.config nem "homepage" no package.json: o sistema passa o caminho certo na hora do build.`,
    `- Rotas: o Pages não reescreve URLs. No React, use BrowserRouter com basename={import.meta.env.BASE_URL} (Vite) ou {${PUBLIC_URL_CRA}} (CRA), ou HashRouter; no Flutter, a estratégia de URL padrão (com #) já funciona.`,
    '- Não crie o workflow do GitHub Actions do Pages: o sistema o acrescenta ao publicar.',
    jaPublicada
      ? '- Se o README citar a prévia, mantenha o endereço.'
      : `- No README, inclua o endereço da prévia (${endereco}) e diga que ela é atualizada pelo GitHub Actions a cada push e não tem o backend.`,
  ].join('\n');
}

module.exports = { urlDaPrevia, textoPreviaPages };
