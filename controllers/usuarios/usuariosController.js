const pool = require("../../db");

// Colunas devolvidas ao frontend (nunca a senha). foto_url é o link da foto de
// perfil; fica null enquanto a pessoa não tiver foto.
const CAMPOS_PUBLICOS = "id, nome, email, nivel, telefone, foto_url";

// foto_url aceita só um link http(s) (até 2048 caracteres), ou null / "" para
// remover a foto. Devolve { valor } ou { erro }.
function lerFotoUrl(valor) {
  if (valor === null || valor === "") return { valor: null };
  if (typeof valor !== "string" || valor.length > 2048) {
    return { erro: "foto_url deve ser um link http(s) de até 2048 caracteres" };
  }
  try {
    const url = new URL(valor);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
  } catch {
    return { erro: "foto_url deve ser um link http(s) de até 2048 caracteres" };
  }
  return { valor };
}

// Listar todos os usuários
exports.index = async (req, res) => {
  try {
    const result = await pool.query(`SELECT ${CAMPOS_PUBLICOS} FROM usuarios`);
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao listar usuários:', error);
    res.status(500).json({ error: error.message });
  }
};

// Salvar novo usuário
exports.store = async (req, res) => {
  try {
    const { nome, email, senha, nivel } = req.body;

    // Validações básicas
    if (!nome || !email || !senha) {
      return res.status(400).json({ message: 'nome, email e senha são obrigatórios' });
    }

    // Ainda não aplicamos hash nas senhas — armazenar como recebido
    // Incluir telefone no INSERT caso seja fornecido, e retornar telefone também
    const insertQuery = `INSERT INTO usuarios (nome, email, senha, nivel, telefone)
      VALUES ($1, $2, $3, $4, $5) RETURNING ${CAMPOS_PUBLICOS}`;

    // se nivel não for fornecido, usar colaborador como padrão
    const nivelValor = nivel || 'USUARIO';

    const result = await pool.query(insertQuery, [nome, email, senha, nivelValor, req.body.telefone || null]);

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Erro ao criar usuário:', error);

    // detectar erro de constraint (ex: email já existente)
    if (error.code === '23505') {
      // unique_violation
      return res.status(400).json({ message: 'Já existe um usuário com esse email' });
    }

    res.status(500).json({ error: error.message });
  }
};

// Buscar usuário por ID
exports.show = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query(
      `SELECT ${CAMPOS_PUBLICOS} FROM usuarios WHERE id = $1`,
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Usuário não encontrado" });
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Atualizar usuário
exports.update = async (req, res) => {
  try {
    const { id } = req.params;
    const { nome, email, senha, nivel } = req.body;

    // foto_url só muda quando vem no corpo; sem o campo, a foto salva fica.
    const mudaFoto = Object.prototype.hasOwnProperty.call(req.body, "foto_url");
    const foto = mudaFoto ? lerFotoUrl(req.body.foto_url) : { valor: null };
    if (foto.erro) return res.status(400).json({ message: foto.erro });

    let query;
    let params;

    if (senha) {
      // Não aplicar hash por enquanto — atualizar senha em plaintext
      query = `UPDATE usuarios SET nome=$1, email=$2, senha=$3, nivel=$4, telefone=$5,
        foto_url = CASE WHEN $7::boolean THEN $8 ELSE foto_url END
        WHERE id=$6 RETURNING ${CAMPOS_PUBLICOS}`;
      params = [nome, email, senha, nivel, req.body.telefone || null, id, mudaFoto, foto.valor];
    } else {
      query = `UPDATE usuarios SET nome=$1, email=$2, nivel=$3, telefone=$4,
        foto_url = CASE WHEN $6::boolean THEN $7 ELSE foto_url END
        WHERE id=$5 RETURNING ${CAMPOS_PUBLICOS}`;
      params = [nome, email, nivel, req.body.telefone || null, id, mudaFoto, foto.valor];
    }

    const result = await pool.query(query, params);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Usuário não encontrado" });
    }
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Deletar usuário
exports.delete = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await pool.query("DELETE FROM usuarios WHERE id = $1 RETURNING *", [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Usuário não encontrado" });
    }
    res.json({ message: "Usuário deletado com sucesso" });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
