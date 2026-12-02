const pool = require("../../db");

// Como o recurso é cobrado no projeto (coluna tipo_cobranca): o preço fica em
// custo_hora (nome histórico) e vale por hora, por mês ou uma vez só.
const TIPOS_COBRANCA = ["hora", "mes", "unico"];
const QUANTIDADE_MAXIMA = 1000000;

// Lê quantidade e tipo_cobranca do corpo. Campo ausente (ou null) vira
// undefined: no cadastro vale o padrão do banco (1, 'hora'); na edição o valor
// salvo é mantido, para clientes antigos que não mandam esses campos.
// Devolve { erro } quando o valor veio mas é inválido.
function lerCobranca(body) {
  const { quantidade, tipo_cobranca } = body || {};
  const resultado = {};

  if (quantidade !== undefined && quantidade !== null) {
    const n = Number(quantidade);
    if (!Number.isInteger(n) || n < 1 || n > QUANTIDADE_MAXIMA) {
      return { erro: `quantidade deve ser um número inteiro entre 1 e ${QUANTIDADE_MAXIMA}` };
    }
    resultado.quantidade = n;
  }

  if (tipo_cobranca !== undefined && tipo_cobranca !== null) {
    if (!TIPOS_COBRANCA.includes(tipo_cobranca)) {
      return { erro: `tipo_cobranca deve ser um destes: ${TIPOS_COBRANCA.join(", ")}` };
    }
    resultado.tipo_cobranca = tipo_cobranca;
  }

  return resultado;
}

// Listar todas as relações recurso-projeto
exports.index = async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT rp.*, r.nome as recurso_nome, p.nome_projeto as projeto_nome " + // Corrigido p.nome para p.nome_projeto
      "FROM recursos_projeto rp " +
      "INNER JOIN recursos r ON rp.recurso_id = r.id " +
      "INNER JOIN projetos p ON rp.projeto_id = p.id"
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Salvar nova relação recurso-projeto
exports.store = async (req, res) => {
  try {
    // Ajustado para os campos reais do banco: custo_hora, data_alocacao, data_desalocacao
    const { recurso_id, projeto_id, custo_hora, data_alocacao, data_desalocacao } = req.body;
    const cobranca = lerCobranca(req.body);
    if (cobranca.erro) return res.status(400).json({ message: cobranca.erro });

    // COALESCE: sem os campos novos, ficam os padrões do banco (1, 'hora').
    const result = await pool.query(
      "INSERT INTO recursos_projeto (recurso_id, projeto_id, custo_hora, data_alocacao, data_desalocacao, quantidade, tipo_cobranca) " +
      "VALUES ($1, $2, $3, $4, $5, COALESCE($6::integer, 1), COALESCE($7::varchar, 'hora')) RETURNING *",
      [recurso_id, projeto_id, custo_hora, data_alocacao, data_desalocacao, cobranca.quantidade ?? null, cobranca.tipo_cobranca ?? null]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Buscar relação específica (Necessita dos dois IDs)
exports.show = async (req, res) => {
  try {
    const { projetoId, recursoId } = req.params; // Recebe os dois IDs
    const result = await pool.query(
      "SELECT rp.*, r.nome as recurso_nome, p.nome_projeto as projeto_nome " +
      "FROM recursos_projeto rp " +
      "INNER JOIN recursos r ON rp.recurso_id = r.id " +
      "INNER JOIN projetos p ON rp.projeto_id = p.id " +
      "WHERE rp.projeto_id = $1 AND rp.recurso_id = $2",
      [projetoId, recursoId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Relação recurso-projeto não encontrada" });
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Atualizar relação
exports.update = async (req, res) => {
  try {
    const { projetoId, recursoId } = req.params;
    const { custo_hora, data_alocacao, data_desalocacao } = req.body;
    const cobranca = lerCobranca(req.body);
    if (cobranca.erro) return res.status(400).json({ message: cobranca.erro });

    // quantidade/tipo_cobranca ausentes mantêm o valor salvo (COALESCE).
    const result = await pool.query(
      "UPDATE recursos_projeto SET custo_hora=$1, data_alocacao=$2, data_desalocacao=$3, " +
      "quantidade=COALESCE($4::integer, quantidade), tipo_cobranca=COALESCE($5::varchar, tipo_cobranca) " +
      "WHERE projeto_id=$6 AND recurso_id=$7 RETURNING *",
      [custo_hora, data_alocacao, data_desalocacao, cobranca.quantidade ?? null, cobranca.tipo_cobranca ?? null, projetoId, recursoId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Relação recurso-projeto não encontrada" });
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Deletar relação
exports.delete = async (req, res) => {
  try {
    const { projetoId, recursoId } = req.params;
    const result = await pool.query(
        "DELETE FROM recursos_projeto WHERE projeto_id = $1 AND recurso_id = $2 RETURNING *", 
        [projetoId, recursoId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Relação recurso-projeto não encontrada" });
    }
    res.json({ message: "Relação recurso-projeto deletada com sucesso" });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Listar por projeto (MODIFICADO para retornar o objeto Recurso completo)
exports.byProjeto = async (req, res) => {
  try {
    const { projetoId } = req.params;
    // MUDANÇA AQUI: Selecionamos r.* para pegar os dados do Recurso (nome, tipo, descricao, etc)
    // Se precisar de dados do vinculo (custo, data), adicione rp.custo_hora, etc.
    const result = await pool.query(
      "SELECT r.* " + 
      "FROM recursos_projeto rp " +
      "INNER JOIN recursos r ON rp.recurso_id = r.id " +
      "WHERE rp.projeto_id = $1",
      [projetoId]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Listar por recurso
exports.byRecurso = async (req, res) => {
  try {
    const { recursoId } = req.params;
    const result = await pool.query(
      "SELECT rp.*, p.nome_projeto as projeto_nome " +
      "FROM recursos_projeto rp " +
      "INNER JOIN projetos p ON rp.projeto_id = p.id " +
      "WHERE rp.recurso_id = $1",
      [recursoId]
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};