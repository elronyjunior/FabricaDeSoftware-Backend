// Migração aditiva e idempotente: cria as colunas que o frontend novo (IDV /
// telas do Mike) já espera e que ainda não existiam no banco:
//
//   recursos_projeto.quantidade     integer NOT NULL DEFAULT 1   (>= 1)
//   recursos_projeto.tipo_cobranca  varchar(10) NOT NULL DEFAULT 'hora'
//                                   ('hora' | 'mes' | 'unico')
//   usuarios.foto_url               text (nullable)
//
// Só ACRESCENTA - nunca apaga nem altera dados. As linhas existentes ficam com
// os padrões (1 unidade, cobrança por hora), que dão o mesmo custo de antes.
// Pode ser rodada várias vezes (ADD COLUMN IF NOT EXISTS e checagem das
// constraints antes de criar).
//
// Por segurança, o banco alvo é escolhido explicitamente:
//
//   node db/migrar-colunas-front.js --alvo=teste   -> usa .env.test (banco de testes)
//   node db/migrar-colunas-front.js --alvo=real    -> usa .env     (banco real do sistema)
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
    console.error('Uso: node db/migrar-colunas-front.js --alvo=teste|real');
    process.exit(1);
  }
  return alvo;
}

const COLUNAS = [
  `ALTER TABLE "recursos_projeto" ADD COLUMN IF NOT EXISTS "quantidade" integer DEFAULT 1 NOT NULL`,
  `ALTER TABLE "recursos_projeto" ADD COLUMN IF NOT EXISTS "tipo_cobranca" varchar(10) DEFAULT 'hora' NOT NULL`,
  `ALTER TABLE "usuarios" ADD COLUMN IF NOT EXISTS "foto_url" text`,
];

// Postgres não tem "ADD CONSTRAINT IF NOT EXISTS": cria só se ainda não existir.
const CONSTRAINTS = [
  {
    tabela: 'recursos_projeto',
    nome: 'recursos_projeto_quantidade_check',
    def: `CHECK ("quantidade" >= 1)`,
  },
  {
    tabela: 'recursos_projeto',
    nome: 'recursos_projeto_tipo_cobranca_check',
    def: `CHECK ("tipo_cobranca" IN ('hora', 'mes', 'unico'))`,
  },
];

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

  // Tudo ou nada: se algo falhar, nenhuma coluna fica pela metade.
  await client.query('BEGIN');
  try {
    for (const sql of COLUNAS) await client.query(sql);

    for (const c of CONSTRAINTS) {
      const existe = await client.query('SELECT 1 FROM pg_constraint WHERE conname = $1', [c.nome]);
      if (existe.rows.length === 0) {
        await client.query(`ALTER TABLE "${c.tabela}" ADD CONSTRAINT "${c.nome}" ${c.def}`);
      }
    }

    await client.query('COMMIT');
    console.log('Colunas recursos_projeto.quantidade, recursos_projeto.tipo_cobranca e usuarios.foto_url prontas.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Erro na migração:', err.message);
  process.exit(1);
});
