// Acesso à tabela usuario_github: a conexão de cada usuário com a conta dele no
// GitHub (uma linha por usuário). O token de acesso só existe cifrado aqui
// (ver cripto.js) e só é decifrado por buscarTokenDaConexao, na hora de usar.

const pool = require('../../db');
const { cifrar, decifrar } = require('./cripto');

// Cria ou substitui a conexão do usuário (reconectar atualiza a linha existente).
// `conectado_em` só é renovado se a conta do GitHub mudou: reconectar a mesma
// conta mantém a data original e muda apenas `atualizado_em`.
async function salvarConexao(usuarioId, { githubUserId, login, accessToken, scope }) {
  const tokenCifrado = cifrar(accessToken);

  await pool.query(
    `INSERT INTO usuario_github (usuario_id, github_user_id, github_login, access_token_enc, scope)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (usuario_id) DO UPDATE SET
       github_user_id = EXCLUDED.github_user_id,
       github_login = EXCLUDED.github_login,
       access_token_enc = EXCLUDED.access_token_enc,
       scope = EXCLUDED.scope,
       conectado_em = CASE
         WHEN usuario_github.github_user_id = EXCLUDED.github_user_id THEN usuario_github.conectado_em
         ELSE now()
       END,
       atualizado_em = now()`,
    [usuarioId, githubUserId, login, tokenCifrado, scope || null]
  );
}

// Dados públicos da conexão, SEM decifrar o token (serve para o "status").
async function buscarResumoConexao(usuarioId) {
  const resultado = await pool.query(
    'SELECT github_user_id, github_login, scope, conectado_em FROM usuario_github WHERE usuario_id = $1',
    [usuarioId]
  );

  const linha = resultado.rows[0];
  if (!linha) return null;

  return {
    login: linha.github_login,
    githubUserId: Number(linha.github_user_id),
    scope: linha.scope,
    conectadoEm: linha.conectado_em,
  };
}

// Token decifrado + identificação da conta, para chamar a API do GitHub. Se o
// token guardado não puder ser decifrado (chave de cifragem trocada ou dado
// corrompido), a conexão é tratada como inválida: devolve null, e a pessoa
// precisa conectar de novo.
async function buscarTokenDaConexao(usuarioId) {
  const resultado = await pool.query(
    'SELECT github_user_id, github_login, access_token_enc, scope FROM usuario_github WHERE usuario_id = $1',
    [usuarioId]
  );

  const linha = resultado.rows[0];
  if (!linha) return null;

  try {
    return {
      accessToken: decifrar(linha.access_token_enc),
      login: linha.github_login,
      githubUserId: Number(linha.github_user_id),
      // Escopos concedidos no OAuth ("repo,workflow"); null em conexões antigas.
      scope: linha.scope ?? null,
    };
  } catch {
    console.warn(
      `Conexão do GitHub do usuário ${usuarioId} não pôde ser decifrada (chave alterada ou dado corrompido); é preciso reconectar.`
    );
    return null;
  }
}

// Remove a conexão (idempotente). Devolve true se havia uma conexão para remover.
async function removerConexao(usuarioId) {
  const resultado = await pool.query('DELETE FROM usuario_github WHERE usuario_id = $1', [usuarioId]);
  return resultado.rowCount > 0;
}

module.exports = { salvarConexao, buscarResumoConexao, buscarTokenDaConexao, removerConexao };
