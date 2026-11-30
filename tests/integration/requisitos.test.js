const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/requisitos', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  beforeEach(async () => {
    await limparBanco();
  });

  afterAll(async () => {
    await pool.end();
  });

  const requisitoExemplo = {
    tipo: 'funcional',
    descricao: 'O sistema deve permitir login de usuários.',
    observacoes: 'Prioridade alta no MVP',
  };

  // Cria usuário + cliente + projeto direto no banco (fixture, não é o que está
  // sob teste aqui) para os testes das rotas extras que dependem de um vínculo
  // requisito-projeto.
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
    const res = await request(app).get('/api/requisitos');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/requisitos').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria um requisito e o retorna no GET /api/requisitos', async () => {
    const criado = await request(app)
      .post('/api/requisitos')
      .set('Authorization', authHeader)
      .send(requisitoExemplo);

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.descricao).toBe(requisitoExemplo.descricao);

    const lista = await request(app).get('/api/requisitos').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].tipo).toBe(requisitoExemplo.tipo);
  });

  it('busca um requisito por id', async () => {
    const criado = await request(app)
      .post('/api/requisitos')
      .set('Authorization', authHeader)
      .send(requisitoExemplo);

    const res = await request(app)
      .get(`/api/requisitos/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.observacoes).toBe(requisitoExemplo.observacoes);
  });

  it('retorna 404 ao buscar um requisito inexistente', async () => {
    const res = await request(app).get('/api/requisitos/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza um requisito existente', async () => {
    const criado = await request(app)
      .post('/api/requisitos')
      .set('Authorization', authHeader)
      .send(requisitoExemplo);

    const res = await request(app)
      .put(`/api/requisitos/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ ...requisitoExemplo, descricao: 'O sistema deve permitir login via SSO.' });

    expect(res.status).toBe(200);
    expect(res.body.descricao).toBe('O sistema deve permitir login via SSO.');
  });

  it('retorna 404 ao atualizar um requisito inexistente', async () => {
    const res = await request(app)
      .put('/api/requisitos/999999')
      .set('Authorization', authHeader)
      .send(requisitoExemplo);

    expect(res.status).toBe(404);
  });

  it('deleta um requisito existente e confirma o 404 depois', async () => {
    const criado = await request(app)
      .post('/api/requisitos')
      .set('Authorization', authHeader)
      .send(requisitoExemplo);

    const del = await request(app)
      .delete(`/api/requisitos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/requisitos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um requisito inexistente', async () => {
    const res = await request(app).delete('/api/requisitos/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('retorna 409 ao deletar um requisito vinculado a um projeto', async () => {
    const criado = await request(app)
      .post('/api/requisitos')
      .set('Authorization', authHeader)
      .send(requisitoExemplo);

    const projetoId = await criarProjetoBase();
    await pool.query(
      `INSERT INTO requisitos_projeto (requisito_id, projeto_id, codigo_requisito, prioridade) VALUES ($1, $2, $3, $4)`,
      [criado.body.id, projetoId, 'REQ-001', 'alta']
    );

    const res = await request(app)
      .delete(`/api/requisitos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(res.status).toBe(409);
  });

  it('lista requisitos filtrando por tipo, ignorando maiúsculas/minúsculas', async () => {
    await request(app).post('/api/requisitos').set('Authorization', authHeader).send(requisitoExemplo);
    await request(app)
      .post('/api/requisitos')
      .set('Authorization', authHeader)
      .send({ tipo: 'nao-funcional', descricao: 'O sistema deve responder em até 2 segundos.' });

    const res = await request(app)
      .get('/api/requisitos/tipo/FUNCIONAL')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].tipo).toBe('funcional');
  });

  it('lista os projetos vinculados a um requisito', async () => {
    const criado = await request(app)
      .post('/api/requisitos')
      .set('Authorization', authHeader)
      .send(requisitoExemplo);

    const projetoId = await criarProjetoBase();
    await pool.query(
      `INSERT INTO requisitos_projeto (requisito_id, projeto_id, codigo_requisito, prioridade) VALUES ($1, $2, $3, $4)`,
      [criado.body.id, projetoId, 'REQ-002', 'media']
    );

    const res = await request(app)
      .get(`/api/requisitos/${criado.body.id}/projetos`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].nome_projeto).toBe('Projeto Vinculado');
  });

  it('retorna lista vazia ao buscar projetos de um requisito sem vínculos', async () => {
    const criado = await request(app)
      .post('/api/requisitos')
      .set('Authorization', authHeader)
      .send(requisitoExemplo);

    const res = await request(app)
      .get(`/api/requisitos/${criado.body.id}/projetos`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});
