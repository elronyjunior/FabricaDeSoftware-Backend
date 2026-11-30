const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/projetos', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let clienteId;
  let usuarioId;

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
    clienteId = cliente.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  // Função (não objeto estático) porque cliente_id/criado_por_id/responsavel_id
  // são FKs para linhas criadas dinamicamente em cada beforeEach.
  const projetoExemplo = () => ({
    nome_projeto: 'Projeto Teste',
    descricao: 'Descrição do projeto de teste',
    tipo: 'DESENVOLVIMENTO',
    modelo_projeto: 'Ágil',
    metodologia: 'Scrum',
    escopo: 'Escopo do projeto',
    data_inicio: '2025-01-10',
    data_final_previsto: '2025-06-10',
    complexidade: 'media',
    orcamento_estimado: 50000.5,
    cliente_id: clienteId,
    responsavel_id: usuarioId,
    criado_por_id: usuarioId,
  });

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/projetos');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/projetos').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria um projeto e o retorna no GET /api/projetos', async () => {
    const criado = await request(app)
      .post('/api/projetos')
      .set('Authorization', authHeader)
      .send(projetoExemplo());

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.nome_projeto).toBe('Projeto Teste');

    const lista = await request(app).get('/api/projetos').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].nome_projeto).toBe('Projeto Teste');
    expect(lista.body[0].cliente_nome).toBe('Cliente Teste LTDA');
    expect(lista.body[0].responsavel_nome).toBe('Usuária Teste');
  });

  it('busca um projeto por id', async () => {
    const criado = await request(app)
      .post('/api/projetos')
      .set('Authorization', authHeader)
      .send(projetoExemplo());

    const res = await request(app)
      .get(`/api/projetos/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.nome_projeto).toBe('Projeto Teste');
    expect(res.body.escopo).toBe('Escopo do projeto');
    expect(res.body.cliente_id).toBeDefined();
  });

  it('retorna 404 ao buscar um projeto inexistente', async () => {
    const res = await request(app).get('/api/projetos/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza um projeto existente', async () => {
    const criado = await request(app)
      .post('/api/projetos')
      .set('Authorization', authHeader)
      .send(projetoExemplo());

    const res = await request(app)
      .put(`/api/projetos/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({
        ...projetoExemplo(),
        nome_projeto: 'Projeto Teste Atualizado',
        data_final: '2025-07-01',
      });

    expect(res.status).toBe(200);
    expect(res.body.nome_projeto).toBe('Projeto Teste Atualizado');
    expect(res.body.data_final).toBeTruthy();
  });

  it('retorna 404 ao atualizar um projeto inexistente', async () => {
    const res = await request(app)
      .put('/api/projetos/999999')
      .set('Authorization', authHeader)
      .send(projetoExemplo());

    expect(res.status).toBe(404);
  });

  it('retorna 500 ao criar projeto com cliente_id inexistente', async () => {
    const res = await request(app)
      .post('/api/projetos')
      .set('Authorization', authHeader)
      .send({ ...projetoExemplo(), cliente_id: 999999 });

    expect(res.status).toBe(500);
  });

  it('deleta um projeto existente', async () => {
    const criado = await request(app)
      .post('/api/projetos')
      .set('Authorization', authHeader)
      .send(projetoExemplo());

    const del = await request(app)
      .delete(`/api/projetos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/projetos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um projeto inexistente', async () => {
    const res = await request(app)
      .delete('/api/projetos/999999')
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  describe('GET /api/projetos/cliente/:clienteId', () => {
    it('lista apenas os projetos do cliente informado', async () => {
      await request(app).post('/api/projetos').set('Authorization', authHeader).send(projetoExemplo());

      const outroCliente = await pool.query(
        `INSERT INTO clientes (razao_social, cnpj, email) VALUES ($1, $2, $3) RETURNING id`,
        ['Outro Cliente LTDA', '22.222.222/0001-22', 'contato@outrocliente.com']
      );

      const res = await request(app)
        .get(`/api/projetos/cliente/${clienteId}`)
        .set('Authorization', authHeader);
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].nome_projeto).toBe('Projeto Teste');

      const semProjetos = await request(app)
        .get(`/api/projetos/cliente/${outroCliente.rows[0].id}`)
        .set('Authorization', authHeader);
      expect(semProjetos.status).toBe(200);
      expect(semProjetos.body).toHaveLength(0);
    });
  });

  describe('GET /api/projetos/:id/detalhes', () => {
    it('retorna os detalhes completos do projeto', async () => {
      const criado = await request(app)
        .post('/api/projetos')
        .set('Authorization', authHeader)
        .send(projetoExemplo());

      const res = await request(app)
        .get(`/api/projetos/${criado.body.id}/detalhes`)
        .set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body.razao_social).toBe('Cliente Teste LTDA');
      expect(res.body.contato).toBeNull();
      expect(res.body.responsavel_nome).toBe('Usuária Teste');
    });

    it('retorna 404 para detalhes de um projeto inexistente', async () => {
      const res = await request(app)
        .get('/api/projetos/999999/detalhes')
        .set('Authorization', authHeader);
      expect(res.status).toBe(404);
    });
  });
});
