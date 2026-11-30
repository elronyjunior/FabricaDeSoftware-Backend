const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/enderecos', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  beforeEach(async () => {
    await limparBanco();
  });

  afterAll(async () => {
    await pool.end();
  });

  const enderecoExemplo = {
    logradouro: 'Rua das Flores',
    numero: '123',
    complemento: 'Apto 45',
    bairro: 'Centro',
    cidade: 'São Paulo',
    estado: 'SP',
    cep: '01000-000',
    pais: 'Brasil',
  };

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/enderecos');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/enderecos').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria um endereço e o retorna no GET /api/enderecos', async () => {
    const criado = await request(app)
      .post('/api/enderecos')
      .set('Authorization', authHeader)
      .send(enderecoExemplo);

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.logradouro).toBe(enderecoExemplo.logradouro);
    expect(criado.body.cep).toBe(enderecoExemplo.cep);
    expect(criado.body.pais).toBe(enderecoExemplo.pais);

    const lista = await request(app).get('/api/enderecos').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].cidade).toBe(enderecoExemplo.cidade);
  });

  it('busca um endereço por id', async () => {
    const criado = await request(app)
      .post('/api/enderecos')
      .set('Authorization', authHeader)
      .send(enderecoExemplo);

    const res = await request(app)
      .get(`/api/enderecos/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.bairro).toBe(enderecoExemplo.bairro);
    expect(res.body.estado).toBe(enderecoExemplo.estado);
  });

  it('retorna 404 ao buscar um endereço inexistente', async () => {
    const res = await request(app).get('/api/enderecos/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza um endereço existente', async () => {
    const criado = await request(app)
      .post('/api/enderecos')
      .set('Authorization', authHeader)
      .send(enderecoExemplo);

    const res = await request(app)
      .put(`/api/enderecos/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ ...enderecoExemplo, cidade: 'Rio de Janeiro', estado: 'RJ' });

    expect(res.status).toBe(200);
    expect(res.body.cidade).toBe('Rio de Janeiro');
    expect(res.body.estado).toBe('RJ');
  });

  it('retorna 404 ao atualizar um endereço inexistente', async () => {
    const res = await request(app)
      .put('/api/enderecos/999999')
      .set('Authorization', authHeader)
      .send(enderecoExemplo);

    expect(res.status).toBe(404);
  });

  it('rejeita criação sem campos obrigatórios (ex: cidade, estado, pais)', async () => {
    const res = await request(app)
      .post('/api/enderecos')
      .set('Authorization', authHeader)
      .send({ numero: '123', bairro: 'Centro' });

    expect(res.status).toBe(500);
  });

  it('deleta um endereço existente', async () => {
    const criado = await request(app)
      .post('/api/enderecos')
      .set('Authorization', authHeader)
      .send(enderecoExemplo);

    const del = await request(app)
      .delete(`/api/enderecos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/enderecos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um endereço inexistente', async () => {
    const res = await request(app).delete('/api/enderecos/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });
});
