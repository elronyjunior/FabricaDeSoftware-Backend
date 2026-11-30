// Cifragem do token do GitHub antes de ir para o banco (AES-256-GCM).
//
// O token de acesso de cada usuário dá controle sobre os repositórios dele, então
// nunca fica em texto puro no Postgres: um dump do banco (ou um backup perdido)
// sozinho não basta para usá-lo - falta a chave, que vive só no ambiente do
// servidor (GITHUB_TOKEN_ENC_KEY).
//
// Formato guardado: "v1:<iv>:<tag>:<texto cifrado>", cada parte em base64 (que
// não usa ":", então o separador é seguro). O GCM autentica o conteúdo: qualquer
// alteração no valor guardado, ou chave errada, faz a decifragem lançar erro em
// vez de devolver lixo. O prefixo de versão deixa trocar o algoritmo no futuro.

const crypto = require('crypto');
const { github } = require('../../config/env');

const ALGORITMO = 'aes-256-gcm';
const VERSAO = 'v1';
const TAMANHO_CHAVE = 32;
const TAMANHO_IV = 12;
const TAMANHO_TAG = 16;

// A chave vem em base64 e precisa decodificar para exatamente 32 bytes. As
// mensagens de erro nunca incluem a chave.
function lerChave(chaveBase64) {
  if (typeof chaveBase64 !== 'string' || !chaveBase64.trim()) {
    throw new Error('Chave de cifragem do GitHub ausente. Defina GITHUB_TOKEN_ENC_KEY (32 bytes em base64).');
  }

  const chave = Buffer.from(chaveBase64.trim(), 'base64');
  if (chave.length !== TAMANHO_CHAVE) {
    throw new Error(
      `Chave de cifragem do GitHub inválida: precisa ter ${TAMANHO_CHAVE} bytes em base64 (a atual tem ${chave.length}).`
    );
  }

  return chave;
}

// A chave padrão é lida de config/env NA HORA da chamada (e não ao carregar o
// módulo), para a configuração poder ser trocada em testes.
function cifrar(texto, chaveBase64 = github.tokenEncKey) {
  if (typeof texto !== 'string') {
    throw new TypeError('O valor a cifrar deve ser um texto.');
  }

  const chave = lerChave(chaveBase64);
  // IV novo (aleatório) a cada chamada: repetir IV com a mesma chave quebraria o GCM.
  const iv = crypto.randomBytes(TAMANHO_IV);
  const cifra = crypto.createCipheriv(ALGORITMO, chave, iv, { authTagLength: TAMANHO_TAG });
  const cifrado = Buffer.concat([cifra.update(texto, 'utf8'), cifra.final()]);
  const tag = cifra.getAuthTag();

  return [VERSAO, iv.toString('base64'), tag.toString('base64'), cifrado.toString('base64')].join(':');
}

// Lança erro se o formato for desconhecido, se a chave estiver errada ou se o
// valor tiver sido adulterado (falha na verificação do auth tag).
function decifrar(valor, chaveBase64 = github.tokenEncKey) {
  const chave = lerChave(chaveBase64);

  if (typeof valor !== 'string') {
    throw new Error('Valor cifrado inválido.');
  }

  const partes = valor.split(':');
  if (partes.length !== 4 || partes[0] !== VERSAO) {
    throw new Error('Valor cifrado em formato desconhecido.');
  }

  const iv = Buffer.from(partes[1], 'base64');
  const tag = Buffer.from(partes[2], 'base64');
  const cifrado = Buffer.from(partes[3], 'base64');
  // Exigir o tamanho exato do tag evita aceitar um tag truncado (mais fácil de forjar).
  if (iv.length !== TAMANHO_IV || tag.length !== TAMANHO_TAG) {
    throw new Error('Valor cifrado em formato desconhecido.');
  }

  try {
    const decifra = crypto.createDecipheriv(ALGORITMO, chave, iv, { authTagLength: TAMANHO_TAG });
    decifra.setAuthTag(tag);
    return Buffer.concat([decifra.update(cifrado), decifra.final()]).toString('utf8');
  } catch {
    throw new Error('Não foi possível decifrar o valor (chave incorreta ou dado adulterado).');
  }
}

module.exports = { cifrar, decifrar };
