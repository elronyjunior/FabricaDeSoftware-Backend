const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/contribuidores-projeto', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let projetoId;
  let contribuidorId;

  beforeEach(async () => {
    await limparBanco();

    // contribuidores_projeto tem FK composta: precisa de um projeto (que por
    // sua vez precisa de cliente + usuário) e de um contribuidor já existentes.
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
    projetoId = projeto.rows[0].id;

    const contribuidor = await pool.query(
      `INSERT INTO contribuidores (nome, email) VALUES ($1, $2) RETURNING id`,
      ['Contribuidor Teste', 'contribuidor@fabrica.com']
    );
    contribuidorId = contribuidor.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  const vinculoExemplo = () => ({
    contribuidor_id: contribuidorId,
    projeto_id: projetoId,
    data_inicio: '2024-01-01',
    data_fim: null,
  });

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/contribuidores-projeto');
    expect(res.status).toBe(401);
  });

  it('cria um vínculo e o retorna no GET /api/contribuidores-projeto', async () => {
    const criado = await request(app)
      .post('/api/contribuidores-projeto')
      .set('Authorization', authHeader)
      .send(vinculoExemplo());

    expect(criado.status).toBe(201);
    expect(criado.body.contribuidor_id).toBe(contribuidorId);
    expect(criado.body.projeto_id).toBe(projetoId);

    const lista = await request(app).get('/api/contribuidores-projeto').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].contribuidor_nome).toBe('Contribuidor Teste');
    expect(lista.body[0].projeto_nome).toBe('Projeto Teste');
  });

  it('rejeita vínculo duplicado (mesma chave composta)', async () => {
    await request(app).post('/api/contribuidores-projeto').set('Authorization', authHeader).send(vinculoExemplo());
    const duplicado = await request(app)
      .post('/api/contribuidores-projeto')
      .set('Authorization', authHeader)
      .send(vinculoExemplo());

    expect(duplicado.status).toBe(500);
  });

  it('busca um vínculo pelo par projetoId/contribuidorId', async () => {
    await request(app).post('/api/contribuidores-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/contribuidores-projeto/${projetoId}/${contribuidorId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.contribuidor_nome).toBe('Contribuidor Teste');
    expect(res.body.projeto_nome).toBe('Projeto Teste');
  });

  it('retorna 404 para um vínculo inexistente', async () => {
    const res = await request(app)
      .get(`/api/contribuidores-projeto/${projetoId}/999999`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(404);
  });

  it('lista vínculos por projeto', async () => {
    await request(app).post('/api/contribuidores-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/contribuidores-projeto/projeto/${projetoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].contribuidor_nome).toBe('Contribuidor Teste');
  });

  it('lista vínculos por contribuidor', async () => {
    await request(app).post('/api/contribuidores-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/contribuidores-projeto/contribuidor/${contribuidorId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].projeto_nome).toBe('Projeto Teste');
  });

  it('atualiza um vínculo existente', async () => {
    await request(app).post('/api/contribuidores-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .put(`/api/contribuidores-projeto/${projetoId}/${contribuidorId}`)
      .set('Authorization', authHeader)
      .send({ data_inicio: '2024-01-01', data_fim: '2024-06-30' });

    expect(res.status).toBe(200);
    expect(res.body.data_fim).not.toBeNull();
  });

  it('retorna 404 ao atualizar um vínculo inexistente', async () => {
    const res = await request(app)
      .put(`/api/contribuidores-projeto/${projetoId}/999999`)
      .set('Authorization', authHeader)
      .send({ data_inicio: '2024-01-01', data_fim: '2024-06-30' });

    expect(res.status).toBe(404);
  });

  it('deleta um vínculo existente e confirma 404 depois', async () => {
    await request(app).post('/api/contribuidores-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const del = await request(app)
      .delete(`/api/contribuidores-projeto/${projetoId}/${contribuidorId}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/contribuidores-projeto/${projetoId}/${contribuidorId}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um vínculo inexistente', async () => {
    const res = await request(app)
      .delete(`/api/contribuidores-projeto/${projetoId}/999999`)
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });
});
