const pool = require('../../db');

// Requisitos vinculados a um projeto, já no formato que os prompts de IA
// esperam. Compartilhado entre a geração de documentos
// (controllers/aiController) e a geração de código (service/codegen).

function montarTituloRequisito(requisito) {
  const codigo = requisito.codigo_requisito || '';
  const descricao = (requisito.descricao || '').trim();
  const trechoAntesDoisPontos = descricao.split(':')[0]?.trim();
  const tituloBase =
    trechoAntesDoisPontos && trechoAntesDoisPontos.length <= 90
      ? trechoAntesDoisPontos
      : 'Requisito';

  return codigo ? `${codigo} ${tituloBase}` : tituloBase;
}

function montarDescricaoRequisito(requisito) {
  return [requisito.descricao, requisito.observacoes && `Observacoes: ${requisito.observacoes}`]
    .filter(Boolean)
    .join('\n');
}

async function buscarRequisitosDoProjeto(projetoId) {
  const result = await pool.query(
    `SELECT
       r.id,
       rp.codigo_requisito,
       r.descricao,
       r.tipo,
       rp.prioridade,
       r.observacoes
     FROM requisitos_projeto rp
     JOIN requisitos r ON r.id = rp.requisito_id
     WHERE rp.projeto_id = $1
     ORDER BY rp.codigo_requisito NULLS LAST, r.id`,
    [projetoId]
  );

  return result.rows.map((requisito) => ({
    codigo: requisito.codigo_requisito,
    titulo: montarTituloRequisito(requisito),
    descricao: montarDescricaoRequisito(requisito),
    tipo: requisito.tipo || 'Funcional',
    prioridade: requisito.prioridade || 'Media',
  }));
}

module.exports = { buscarRequisitosDoProjeto };
