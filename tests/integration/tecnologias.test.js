const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/tecnologias', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  beforeEach(async () => {
    await limparBanco();
  });

  afterAll(async () => {
    await pool.end();
  });

  const tecnologiaExemplo = {
    nome: 'Node.js',
    categoria: 'Backend',
    descricao: 'Runtime JavaScript para o servidor',
  };

  // Cria usuário + cliente + projeto direto no banco (fixture, não é o que está
  // sob teste aqui) para os testes das rotas extras que dependem de um vínculo
  // tecnologia-projeto.
  async function criarProjetoBase() {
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
      ['Projeto Vinculado', cliente.rows[0].id, usuario.rows[0].id]
    );
    return projeto.rows[0].id;
  }

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/tecnologias');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/tecnologias').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria uma tecnologia e a retorna no GET /api/tecnologias', async () => {
    const criado = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.nome).toBe(tecnologiaExemplo.nome);

    const lista = await request(app).get('/api/tecnologias').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].categoria).toBe(tecnologiaExemplo.categoria);
  });

  it('retorna 400 ao criar uma tecnologia sem o campo nome', async () => {
    const res = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send({ categoria: 'Backend', descricao: 'Sem nome' });

    expect(res.status).toBe(400);
  });

  it('busca uma tecnologia por id', async () => {
    const criado = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    const res = await request(app)
      .get(`/api/tecnologias/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.descricao).toBe(tecnologiaExemplo.descricao);
  });

  it('retorna 404 ao buscar uma tecnologia inexistente', async () => {
    const res = await request(app).get('/api/tecnologias/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza uma tecnologia existente', async () => {
    const criado = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    const res = await request(app)
      .put(`/api/tecnologias/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ ...tecnologiaExemplo, categoria: 'Infraestrutura' });

    expect(res.status).toBe(200);
    expect(res.body.categoria).toBe('Infraestrutura');
  });

  it('retorna 400 ao atualizar uma tecnologia sem o campo nome', async () => {
    const criado = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    const res = await request(app)
      .put(`/api/tecnologias/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ categoria: 'Infraestrutura' });

    expect(res.status).toBe(400);
  });

  it('retorna 404 ao atualizar uma tecnologia inexistente', async () => {
    const res = await request(app)
      .put('/api/tecnologias/999999')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    expect(res.status).toBe(404);
  });

  it('deleta uma tecnologia existente e confirma o 404 depois', async () => {
    const criado = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    const del = await request(app)
      .delete(`/api/tecnologias/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/tecnologias/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar uma tecnologia inexistente', async () => {
    const res = await request(app).delete('/api/tecnologias/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('retorna 409 ao deletar uma tecnologia vinculada a um projeto', async () => {
    const criado = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    const projetoId = await criarProjetoBase();
    await pool.query(
      `INSERT INTO tecnologias_projeto (tecnologia_id, projeto_id) VALUES ($1, $2)`,
      [criado.body.id, projetoId]
    );

    const res = await request(app)
      .delete(`/api/tecnologias/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(res.status).toBe(409);
  });

  it('lista tecnologias filtrando por categoria', async () => {
    await request(app).post('/api/tecnologias').set('Authorization', authHeader).send(tecnologiaExemplo);
    await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send({ nome: 'React', categoria: 'Frontend', descricao: 'Biblioteca de UI' });

    const res = await request(app)
      .get('/api/tecnologias/categoria/Backend')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].nome).toBe('Node.js');
  });

  it('lista os projetos que usam uma tecnologia', async () => {
    const criado = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    const projetoId = await criarProjetoBase();
    await pool.query(
      `INSERT INTO tecnologias_projeto (tecnologia_id, projeto_id, data_aprovacao) VALUES ($1, $2, $3)`,
      [criado.body.id, projetoId, '2026-01-15']
    );

    const res = await request(app)
      .get(`/api/tecnologias/${criado.body.id}/projetos`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].nome_projeto).toBe('Projeto Vinculado');
    expect(res.body[0].data_aprovacao).toBeDefined();
  });

  it('retorna lista vazia ao buscar projetos de uma tecnologia sem vínculos', async () => {
    const criado = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', authHeader)
      .send(tecnologiaExemplo);

    const res = await request(app)
      .get(`/api/tecnologias/${criado.body.id}/projetos`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});
