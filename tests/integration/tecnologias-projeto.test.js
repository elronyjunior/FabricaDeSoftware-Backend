const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/tecnologias-projeto', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let usuarioId;
  let projetoId;
  let tecnologiaId;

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

    const tecnologia = await pool.query(
      `INSERT INTO tecnologias (nome, categoria, descricao) VALUES ($1, $2, $3) RETURNING id`,
      ['Node.js', 'Backend', 'Runtime JavaScript para o servidor']
    );
    tecnologiaId = tecnologia.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  // Função (não objeto estático) porque os ids só existem depois do beforeEach.
  const vinculoExemplo = () => ({
    projeto_id: projetoId,
    tecnologia_id: tecnologiaId,
    aprovado_por_id: usuarioId,
    data_aprovacao: '2026-01-15',
  });

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/tecnologias-projeto');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app)
      .get('/api/tecnologias-projeto')
      .set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria uma relação tecnologia-projeto e a retorna no GET /api/tecnologias-projeto', async () => {
    const criado = await request(app)
      .post('/api/tecnologias-projeto')
      .set('Authorization', authHeader)
      .send(vinculoExemplo());

    expect(criado.status).toBe(201);
    expect(criado.body.projeto_id).toBe(projetoId);
    expect(criado.body.tecnologia_id).toBe(tecnologiaId);

    const lista = await request(app).get('/api/tecnologias-projeto').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].tecnologia_nome).toBe('Node.js');
    expect(lista.body[0].projeto_nome).toBe('Projeto Teste');
  });

  it('busca uma relação pelo par projetoId/tecnologiaId', async () => {
    await request(app).post('/api/tecnologias-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/tecnologias-projeto/${projetoId}/${tecnologiaId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.tecnologia_nome).toBe('Node.js');
  });

  it('retorna 404 ao buscar uma relação inexistente', async () => {
    const res = await request(app)
      .get('/api/tecnologias-projeto/999999/999999')
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza uma relação existente', async () => {
    await request(app).post('/api/tecnologias-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .put(`/api/tecnologias-projeto/${projetoId}/${tecnologiaId}`)
      .set('Authorization', authHeader)
      .send({ aprovado_por_id: usuarioId, data_aprovacao: '2026-02-20' });

    expect(res.status).toBe(200);
    expect(res.body.aprovado_por_id).toBe(usuarioId);
    expect(res.body.data_aprovacao).toBeDefined();
  });

  it('retorna 404 ao atualizar uma relação inexistente', async () => {
    const res = await request(app)
      .put('/api/tecnologias-projeto/999999/999999')
      .set('Authorization', authHeader)
      .send({ aprovado_por_id: usuarioId, data_aprovacao: '2026-02-20' });
    expect(res.status).toBe(404);
  });

  it('deleta uma relação existente e confirma o 404 depois', async () => {
    await request(app).post('/api/tecnologias-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const del = await request(app)
      .delete(`/api/tecnologias-projeto/${projetoId}/${tecnologiaId}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/tecnologias-projeto/${projetoId}/${tecnologiaId}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar uma relação inexistente', async () => {
    const res = await request(app)
      .delete('/api/tecnologias-projeto/999999/999999')
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('lista relações por projeto através da rota /projeto/:projeto_id', async () => {
    await request(app).post('/api/tecnologias-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/tecnologias-projeto/projeto/${projetoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].tecnologia_nome).toBe('Node.js');
    expect(res.body[0].categoria).toBe('Backend');
  });

  it('retorna lista vazia ao listar relações de um projeto sem tecnologias', async () => {
    const outroCliente = await pool.query(
      `INSERT INTO clientes (razao_social, cnpj, email) VALUES ($1, $2, $3) RETURNING id`,
      ['Outro Cliente LTDA', '22.222.222/0001-22', 'contato@outrocliente.com']
    );
    const outroProjeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
      ['Projeto Sem Tecnologias', outroCliente.rows[0].id, usuarioId]
    );

    const res = await request(app)
      .get(`/api/tecnologias-projeto/projeto/${outroProjeto.rows[0].id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});
