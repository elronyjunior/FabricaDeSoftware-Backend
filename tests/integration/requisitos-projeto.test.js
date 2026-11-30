const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/requisitos-projeto', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let usuarioId;
  let projetoId;
  let requisitoId;

  beforeEach(async () => {
    await limparBanco();

    const usuario = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ($1, $2, $3, $4) RETURNING id`,
      ['Usuária Teste', 'usuaria@fabrica.com', 'senha123', 'USUARIO']
    );
    usuarioId = usuario.rows[0].id;

    const cliente = await pool.query(
      `INSERT INTO clientes (razao_social, cnpj, email) VALUES ($1, $2, $3) RETURNING id`,
      ['Cliente Teste LTDA', '11.111.111/0001-11', 'contato@clienteteste.com']
    );

    const projeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
      ['Projeto Teste', cliente.rows[0].id, usuarioId]
    );
    projetoId = projeto.rows[0].id;

    const requisito = await pool.query(
      `INSERT INTO requisitos (tipo, descricao) VALUES ($1, $2) RETURNING id`,
      ['funcional', 'Requisito base de teste']
    );
    requisitoId = requisito.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  // Função (não objeto estático) porque os ids só existem depois do beforeEach.
  const vinculoExemplo = () => ({
    requisito_id: requisitoId,
    projeto_id: projetoId,
    codigo_requisito: 'REQ-001',
    prioridade: 'alta',
    criado_por_id: usuarioId,
  });

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/requisitos-projeto');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app)
      .get('/api/requisitos-projeto')
      .set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria uma relação requisito-projeto e a retorna no GET /api/requisitos-projeto', async () => {
    const criado = await request(app)
      .post('/api/requisitos-projeto')
      .set('Authorization', authHeader)
      .send(vinculoExemplo());

    expect(criado.status).toBe(201);
    expect(criado.body.requisito_id).toBe(requisitoId);
    expect(criado.body.projeto_id).toBe(projetoId);
    expect(criado.body.codigo_requisito).toBe('REQ-001');

    const lista = await request(app).get('/api/requisitos-projeto').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].requisito_descricao).toBe('Requisito base de teste');
    expect(lista.body[0].nome_projeto).toBe('Projeto Teste');
  });

  it('busca uma relação pelo par projetoId/requisitoId', async () => {
    await request(app).post('/api/requisitos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/requisitos-projeto/${projetoId}/${requisitoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.codigo_requisito).toBe('REQ-001');
    expect(res.body.prioridade).toBe('alta');
  });

  it('retorna 404 ao buscar uma relação inexistente', async () => {
    const res = await request(app)
      .get('/api/requisitos-projeto/999999/999999')
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza uma relação existente', async () => {
    await request(app).post('/api/requisitos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .put(`/api/requisitos-projeto/${projetoId}/${requisitoId}`)
      .set('Authorization', authHeader)
      .send({
        codigo_requisito: 'REQ-001',
        prioridade: 'critica',
        data_aprovacao: '2026-01-15',
        aprovado_por_id: usuarioId,
      });

    expect(res.status).toBe(200);
    expect(res.body.prioridade).toBe('critica');
    expect(res.body.aprovado_por_id).toBe(usuarioId);
  });

  it('retorna 404 ao atualizar uma relação inexistente', async () => {
    const res = await request(app)
      .put('/api/requisitos-projeto/999999/999999')
      .set('Authorization', authHeader)
      .send({ codigo_requisito: 'REQ-999', prioridade: 'baixa', data_aprovacao: null, aprovado_por_id: null });
    expect(res.status).toBe(404);
  });

  it('deleta uma relação existente e confirma o 404 depois', async () => {
    await request(app).post('/api/requisitos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const del = await request(app)
      .delete(`/api/requisitos-projeto/${projetoId}/${requisitoId}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/requisitos-projeto/${projetoId}/${requisitoId}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar uma relação inexistente', async () => {
    const res = await request(app)
      .delete('/api/requisitos-projeto/999999/999999')
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('lista relações por projeto através da rota /projeto/:projetoId', async () => {
    await request(app).post('/api/requisitos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/requisitos-projeto/projeto/${projetoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].descricao).toBe('Requisito base de teste');
    expect(res.body[0].tipo).toBe('funcional');
  });

  it('lista relações por requisito através da rota /requisito/:requisitoId', async () => {
    await request(app).post('/api/requisitos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/requisitos-projeto/requisito/${requisitoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].nome_projeto).toBe('Projeto Teste');
  });

  it('lista relações por prioridade através da rota /status/:status', async () => {
    await request(app).post('/api/requisitos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const alta = await request(app)
      .get('/api/requisitos-projeto/status/alta')
      .set('Authorization', authHeader);
    expect(alta.status).toBe(200);
    expect(alta.body).toHaveLength(1);
    expect(alta.body[0].nome_projeto).toBe('Projeto Teste');

    const baixa = await request(app)
      .get('/api/requisitos-projeto/status/baixa')
      .set('Authorization', authHeader);
    expect(baixa.status).toBe(200);
    expect(baixa.body).toEqual([]);
  });
});
