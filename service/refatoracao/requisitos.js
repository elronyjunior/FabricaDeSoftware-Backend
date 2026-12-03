// Regras de negócio da refatoração = requisitos do projeto (requisitos +
// requisitos_projeto). Quando um pedido de refatoração contraria um requisito,
// a IA propõe o texto novo; só depois da confirmação da pessoa o requisito muda
// e o código é reescrito.
//
// Um requisito pode estar ligado a MAIS de um projeto: alterar o texto dele
// mudaria os outros projetos sem ninguém pedir. Então:
//   - só este projeto usa o requisito -> atualiza a descrição;
//   - outros também usam -> cria um requisito novo com o texto proposto e
//     religa SÓ este projeto a ele (o código do requisito continua o mesmo).
// Requisito novo ganha o próximo código livre (RF-NNN / RNF-NNN).
// Tudo numa transação: ou todas as mudanças de regra entram, ou nenhuma.

const pool = require('../../db');
const { ErroRefatoracao } = require('./sessaoStore');

const TIPOS_REQUISITO = ['Funcional', 'Não Funcional'];
const MAX_CARACTERES_REQUISITO = 2000;

async function listarRegrasDoProjeto(projetoId) {
  const resultado = await pool.query(
    `SELECT r.id, rp.codigo_requisito, r.tipo, r.descricao, rp.prioridade
     FROM requisitos_projeto rp
     JOIN requisitos r ON r.id = rp.requisito_id
     WHERE rp.projeto_id = $1
     ORDER BY rp.codigo_requisito NULLS LAST, r.id`,
    [projetoId]
  );
  return resultado.rows.map((linha) => ({
    id: Number(linha.id),
    codigo: linha.codigo_requisito || null,
    tipo: linha.tipo || 'Funcional',
    descricao: linha.descricao || '',
    prioridade: linha.prioridade || 'media',
  }));
}

function normalizarTipo(tipo) {
  const texto = typeof tipo === 'string' ? tipo.trim().toLowerCase() : '';
  return texto.startsWith('n') ? 'Não Funcional' : 'Funcional';
}

function textoValido(texto) {
  return typeof texto === 'string' && texto.trim().length > 0;
}

// Próximo código livre no formato PREFIXO-NNN. codigo_requisito é UNIQUE no
// banco inteiro (não só no projeto), então confere também os outros projetos.
async function proximoCodigoLivre(cliente, projetoId, tipo) {
  const prefixo = tipo === 'Não Funcional' ? 'RNF' : 'RF';
  const padrao = new RegExp(`^${prefixo}-(\\d+)$`, 'i');
  const doProjeto = await cliente.query('SELECT codigo_requisito FROM requisitos_projeto WHERE projeto_id = $1', [
    projetoId,
  ]);
  let numero = 0;
  for (const { codigo_requisito: codigo } of doProjeto.rows) {
    const achou = padrao.exec(codigo || '');
    if (achou) numero = Math.max(numero, Number(achou[1]));
  }

  for (let tentativa = 0; tentativa < 50; tentativa += 1) {
    numero += 1;
    const candidato = `${prefixo}-${String(numero).padStart(3, '0')}`;
    const usado = await cliente.query('SELECT 1 FROM requisitos_projeto WHERE codigo_requisito = $1', [candidato]);
    if (usado.rows.length === 0) return candidato;
  }
  // Muitos projetos com a mesma numeração: inclui o projeto no código.
  return `${prefixo}-P${projetoId}-${Date.now()}`;
}

async function alterarRequisito(cliente, { projetoId, mudanca }) {
  const atual = await cliente.query(
    `SELECT r.id, r.tipo, r.observacoes, rp.codigo_requisito
     FROM requisitos_projeto rp JOIN requisitos r ON r.id = rp.requisito_id
     WHERE rp.projeto_id = $1 AND rp.requisito_id = $2
     FOR UPDATE OF rp`,
    [projetoId, mudanca.requisito_id]
  );
  const requisito = atual.rows[0];
  if (!requisito) {
    throw new ErroRefatoracao('Um dos requisitos a alterar não pertence mais a este projeto. Peça a refatoração de novo.', {
      status: 409,
      codigo: 'requisito_nao_encontrado',
    });
  }

  const ligacoes = await cliente.query('SELECT COUNT(*)::int AS total FROM requisitos_projeto WHERE requisito_id = $1', [
    mudanca.requisito_id,
  ]);
  const texto = mudanca.texto_proposto.trim();

  if (ligacoes.rows[0].total <= 1) {
    await cliente.query('UPDATE requisitos SET descricao = $1 WHERE id = $2', [texto, mudanca.requisito_id]);
    return { tipo: 'alterado', requisito_id: Number(requisito.id), codigo: requisito.codigo_requisito, descricao: texto };
  }

  const novo = await cliente.query(
    'INSERT INTO requisitos (tipo, descricao, observacoes) VALUES ($1, $2, $3) RETURNING id',
    [requisito.tipo, texto, requisito.observacoes]
  );
  const novoId = Number(novo.rows[0].id);
  await cliente.query('UPDATE requisitos_projeto SET requisito_id = $1 WHERE projeto_id = $2 AND requisito_id = $3', [
    novoId,
    projetoId,
    mudanca.requisito_id,
  ]);
  return {
    tipo: 'separado',
    requisito_id: novoId,
    requisito_anterior_id: Number(requisito.id),
    codigo: requisito.codigo_requisito,
    descricao: texto,
  };
}

async function criarRequisito(cliente, { projetoId, usuarioId, mudanca }) {
  const tipo = normalizarTipo(mudanca.tipo_requisito);
  const texto = mudanca.texto_proposto.trim();
  const novo = await cliente.query('INSERT INTO requisitos (tipo, descricao) VALUES ($1, $2) RETURNING id', [tipo, texto]);
  const id = Number(novo.rows[0].id);
  const codigo = await proximoCodigoLivre(cliente, projetoId, tipo);
  await cliente.query(
    `INSERT INTO requisitos_projeto (requisito_id, projeto_id, codigo_requisito, prioridade, criado_por_id)
     VALUES ($1, $2, $3, 'media', $4)`,
    [id, projetoId, codigo, usuarioId ?? null]
  );
  return { tipo: 'criado', requisito_id: id, codigo, descricao: texto, tipo_requisito: tipo };
}

// `mudancas`: [{ tipo: 'alterar', requisito_id, texto_proposto } |
//              { tipo: 'novo', tipo_requisito, texto_proposto }]
async function aplicarMudancasDeRegras({ projetoId, usuarioId, mudancas }) {
  for (const mudanca of mudancas) {
    if (!textoValido(mudanca.texto_proposto) || mudanca.texto_proposto.length > MAX_CARACTERES_REQUISITO) {
      throw new ErroRefatoracao('Texto de requisito inválido na proposta da IA.', { codigo: 'requisito_invalido' });
    }
  }

  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const aplicadas = [];
    for (const mudanca of mudancas) {
      aplicadas.push(
        mudanca.tipo === 'novo'
          ? await criarRequisito(cliente, { projetoId, usuarioId, mudanca })
          : await alterarRequisito(cliente, { projetoId, mudanca })
      );
    }
    await cliente.query('COMMIT');
    return aplicadas;
  } catch (erro) {
    await cliente.query('ROLLBACK').catch(() => {});
    throw erro;
  } finally {
    cliente.release();
  }
}

module.exports = {
  listarRegrasDoProjeto,
  aplicarMudancasDeRegras,
  normalizarTipo,
  TIPOS_REQUISITO,
  MAX_CARACTERES_REQUISITO,
};
