const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/contribuidores', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  beforeEach(async () => {
    await limparBanco();
  });

  afterAll(async () => {
    await pool.end();
  });

  const contribuidorExemplo = {
    nome: 'Contribuidor Teste',
    email: 'contribuidor@fabrica.com',
    telefone: '11988887777',
    cargo: 'Desenvolvedor',
    empresa: 'Empresa Parceira LTDA',
  };

  // Cria usuário + cliente + projeto (dependências de FK) para os testes da
  // rota GET /api/contribuidores/:id/projetos.
  async function criarProjeto() {
    const usuario = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ($1, $2, $3, $4) RETURNING id`,
      ['Usuária Teste', 'usuaria@fabrica.com', 'senha123', 'USUARIO']
    );
    const cliente = await pool.query(
      `INSERT INTO clientes (razao_social, cnpj, email) VALUES ($1, $2, $3) RETURNING id`,
      ['Cliente Teste LTDA', '11.111.111/0001-11', 'contato@clienteteste.com']
    );
    const projeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
      ['Projeto Teste', cliente.rows[0].id, usuario.rows[0].id]
    );
    return projeto.rows[0].id;
  }

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/contribuidores');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/contribuidores').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('retorna 400 quando faltam campos obrigatórios', async () => {
    const res = await request(app)
      .post('/api/contribuidores')
      .set('Authorization', authHeader)
      .send({ telefone: '11999999999' });

    expect(res.status).toBe(400);
  });

  it('cria um contribuidor e o retorna no GET /api/contribuidores', async () => {
    const criado = await request(app)
      .post('/api/contribuidores')
      .set('Authorization', authHeader)
      .send(contribuidorExemplo);

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.nome).toBe(contribuidorExemplo.nome);
    expect(criado.body.ativo).toBe(true);

    const lista = await request(app).get('/api/contribuidores').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].email).toBe(contribuidorExemplo.email);
  });

  it('rejeita email duplicado', async () => {
    await request(app).post('/api/contribuidores').set('Authorization', authHeader).send(contribuidorExemplo);
    const duplicado = await request(app)
      .post('/api/contribuidores')
      .set('Authorization', authHeader)
      .send(contribuidorExemplo);

    expect(duplicado.status).toBe(400);
    expect(duplicado.body.message).toMatch(/já está cadastrado/i);
  });

  it('busca um contribuidor por id', async () => {
    const criado = await request(app)
      .post('/api/contribuidores')
      .set('Authorization', authHeader)
      .send(contribuidorExemplo);

    const res = await request(app)
      .get(`/api/contribuidores/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.email).toBe(contribuidorExemplo.email);
  });

  it('retorna 404 ao buscar um contribuidor inexistente', async () => {
    const res = await request(app).get('/api/contribuidores/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza um contribuidor existente', async () => {
    const criado = await request(app)
      .post('/api/contribuidores')
      .set('Authorization', authHeader)
      .send(contribuidorExemplo);

    const res = await request(app)
      .put(`/api/contribuidores/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ ...contribuidorExemplo, cargo: 'Gerente de Projetos', ativo: true });

    expect(res.status).toBe(200);
    expect(res.body.cargo).toBe('Gerente de Projetos');
  });

  it('retorna 404 ao atualizar um contribuidor inexistente', async () => {
    const res = await request(app)
      .put('/api/contribuidores/999999')
      .set('Authorization', authHeader)
      .send({ ...contribuidorExemplo, ativo: true });

    expect(res.status).toBe(404);
  });

  it('desativa (soft delete) um contribuidor e confirma 404 depois', async () => {
    const criado = await request(app)
      .post('/api/contribuidores')
      .set('Authorization', authHeader)
      .send(contribuidorExemplo);

    const del = await request(app)
      .delete(`/api/contribuidores/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/contribuidores/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um contribuidor inexistente', async () => {
    const res = await request(app).delete('/api/contribuidores/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  describe('GET /api/contribuidores/:id/projetos', () => {
    it('lista os projetos vinculados ao contribuidor', async () => {
      const criado = await request(app)
        .post('/api/contribuidores')
        .set('Authorization', authHeader)
        .send(contribuidorExemplo);
      const contribuidorId = criado.body.id;
      const projetoId = await criarProjeto();

      await pool.query(
        `INSERT INTO contribuidores_projeto (contribuidor_id, projeto_id, data_inicio) VALUES ($1, $2, $3)`,
        [contribuidorId, projetoId, '2024-01-01']
      );

      const res = await request(app)
        .get(`/api/contribuidores/${contribuidorId}/projetos`)
        .set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].id).toBe(projetoId);
    });

    it('retorna lista vazia quando o contribuidor não tem projetos', async () => {
      const criado = await request(app)
        .post('/api/contribuidores')
        .set('Authorization', authHeader)
        .send(contribuidorExemplo);

      const res = await request(app)
        .get(`/api/contribuidores/${criado.body.id}/projetos`)
        .set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });
  });
});
