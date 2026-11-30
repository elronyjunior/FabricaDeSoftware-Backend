const path = require('path');
const { google } = require('googleapis');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function requireEnv(name) {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `Variável de ambiente obrigatória ausente: ${name}. Configure o arquivo backend/.env`
    );
  }
  return value;
}

function loadFirebaseServiceAccount() {
  return {
    type: 'service_account',
    project_id: requireEnv('FIREBASE_PROJECT_ID'),
    private_key_id: process.env.FIREBASE_PRIVATE_KEY_ID,
    private_key: requireEnv('FIREBASE_PRIVATE_KEY').replace(/\\n/g, '\n'),
    client_email: requireEnv('FIREBASE_CLIENT_EMAIL'),
    client_id: process.env.FIREBASE_CLIENT_ID,
    auth_uri: 'https://accounts.google.com/o/oauth2/auth',
    token_uri: 'https://oauth2.googleapis.com/token',
    auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
    client_x509_cert_url: process.env.FIREBASE_CLIENT_X509_CERT_URL,
    universe_domain: process.env.FIREBASE_UNIVERSE_DOMAIN || 'googleapis.com',
  };
}

function loadGoogleApiCredentials() {
  return JSON.parse(requireEnv('GOOGLE_API_TOKEN_JSON'));
}

function createGoogleAuthClient() {
  return google.auth.fromJSON(loadGoogleApiCredentials());
}

const db = {
  host: requireEnv('DB_HOST'),
  port: parseInt(process.env.DB_PORT || '5432', 10),
  user: requireEnv('DB_USER'),
  password: requireEnv('DB_PASSWORD'),
  database: requireEnv('DB_NAME'),
};

const firebaseServiceAccount = loadFirebaseServiceAccount();

// Inteiro positivo vindo do ambiente; valor ausente/inválido cai no padrão e
// o resultado é limitado a [min, max] para um .env errado não estourar custo.
function inteiroDoAmbiente(name, padrao, { min = 1, max = 1000 } = {}) {
  const valor = parseInt(process.env[name], 10);
  if (Number.isNaN(valor)) return padrao;
  return Math.min(Math.max(valor, min), max);
}

const port = parseInt(process.env.PORT || '3000', 10);

// Geração de código com IA - tetos que limitam custo/tempo de uma geração.
// Tudo opcional: sem variáveis, valem os padrões e o boot não é afetado.
const codegen = {
  maxArquivos: inteiroDoAmbiente('CODEGEN_MAX_ARQUIVOS', 30, { max: 60 }),
  maxCamadas: inteiroDoAmbiente('CODEGEN_MAX_CAMADAS', 6, { max: 10 }),
  concorrencia: inteiroDoAmbiente('CODEGEN_CONCORRENCIA', 4, { max: 8 }),
  // Permite um modelo mais rápido/barato só para os arquivos; vazio = usa o
  // mesmo CLAUDE_MODEL do resto do sistema.
  modelo: process.env.CLAUDE_MODEL_CODEGEN || null,
};

// OAuth do GitHub (cada usuário conecta a própria conta). Opcional no boot:
// sem estas variáveis os endpoints /api/github/* respondem "não configurado"
// em vez de derrubar o servidor inteiro.
const github = {
  clientId: process.env.GITHUB_CLIENT_ID || null,
  clientSecret: process.env.GITHUB_CLIENT_SECRET || null,
  redirectUri:
    process.env.GITHUB_OAUTH_REDIRECT_URI || `http://localhost:${port}/api/github/oauth/callback`,
  // Chave AES-256 (32 bytes em base64) que cifra o token do GitHub no banco.
  tokenEncKey: process.env.GITHUB_TOKEN_ENC_KEY || null,
};

module.exports = {
  db,
  firebaseServiceAccount,
  port,
  jwtSecret: requireEnv('JWT_SECRET'),
  claudeApiKey: process.env.Claude_API,
  // claude-sonnet-4-5 foi aposentado em 30/11/2026; o sucessor é o Sonnet 5.5.
  claudeModel: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5',
  // O Sonnet 5.5 pensa antes de responder (pensamento adaptativo) e cobra esses
  // tokens. 'low' deixa o pensamento curto, mais perto do custo do 4.5, que
  // respondia sem pensar. Valores: low | medium | high | xhigh | max.
  // (Não é CLAUDE_EFFORT porque o Claude Code usa esse nome no próprio ambiente.)
  claudeEffort: process.env.CLAUDE_ESFORCO || 'low',
  codegen,
  github,
  createGoogleAuthClient,
};
