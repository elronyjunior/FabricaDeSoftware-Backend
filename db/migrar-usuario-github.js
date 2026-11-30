// Migração aditiva e idempotente: cria a tabela usuario_github (token do GitHub
// de cada usuário, cifrado). Só CRIA - nunca apaga nem altera dados existentes -
// e pode ser rodada várias vezes sem efeito colateral (CREATE TABLE IF NOT EXISTS).
//
// Por segurança, o banco alvo é escolhido explicitamente:
//
//   node db/migrar-usuario-github.js --alvo=teste   -> usa .env.test (banco de testes)
//   node db/migrar-usuario-github.js --alvo=real    -> usa .env     (banco real do sistema)
//
// Sem --alvo (ou com valor inválido) o script aborta, para nunca tocar no banco
// real "sem querer" só porque as variáveis do ambiente apontavam para ele.
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { Client } = require('pg');

const ALVOS = { teste: '.env.test', real: '.env' };

function lerAlvo(argv) {
  const arg = argv.find((a) => a.startsWith('--alvo='));
  const alvo = arg ? arg.slice('--alvo='.length) : null;
  if (!alvo || !ALVOS[alvo]) {
    console.error('Uso: node db/migrar-usuario-github.js --alvo=teste|real');
    process.exit(1);
  }
  return alvo;
}

const DDL = `
  CREATE TABLE IF NOT EXISTS "usuario_github" (
    "usuario_id" bigint NOT NULL REFERENCES "usuarios" ("id") ON UPDATE NO ACTION ON DELETE CASCADE,
    "github_user_id" bigint NOT NULL,
    "github_login" varchar(255) NOT NULL,
    "access_token_enc" text NOT NULL,
    "scope" text,
    "conectado_em" timestamptz NOT NULL DEFAULT now(),
    "atualizado_em" timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY ("usuario_id")
  );
`;

async function main() {
  const alvo = lerAlvo(process.argv.slice(2));

  // Lê SÓ o arquivo do alvo escolhido, direto, sem passar por process.env: assim
  // uma variável DB_* que já estivesse no ambiente do terminal não consegue
  // desviar a migração para outro banco.
  const arquivo = path.join(__dirname, '..', ALVOS[alvo]);
  if (!fs.existsSync(arquivo)) {
    console.error(`Arquivo ${ALVOS[alvo]} não encontrado em ${path.dirname(arquivo)}.`);
    process.exit(1);
  }
  const vars = dotenv.parse(fs.readFileSync(arquivo));

  const client = new Client({
    host: vars.DB_HOST,
    port: vars.DB_PORT,
    user: vars.DB_USER,
    password: vars.DB_PASSWORD,
    database: vars.DB_NAME,
  });

  await client.connect();
  console.log(`Alvo "${alvo}": ${vars.DB_NAME}@${vars.DB_HOST}`);

  const existe = await client.query(`SELECT to_regclass('public.usuario_github') AS tabela`);
  if (existe.rows[0].tabela) {
    console.log('Tabela usuario_github já existe, nada a fazer.');
  } else {
    await client.query(DDL);
    console.log('Tabela usuario_github criada.');
  }

  await client.end();
}

main().catch((err) => {
  console.error('Erro na migração:', err.message);
  process.exit(1);
});
