const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/recursos', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let usuarioId;

  beforeEach(async () => {
    await limparBanco();

    // recursos.criado_por_id é FK para usuarios e é exigido pela validação
    // do controller, então todo teste precisa de um usuário já existente.
    const usuario = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ($1, $2, $3, $4) RETURNING id`,
      ['Usuária Teste', 'usuaria@fabrica.com', 'senha123', 'USUARIO']
    );
    usuarioId = usuario.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  const recursoExemplo = () => ({
    nome: 'Notebook Dell XPS',
    tipo: 'Equipamento',
    disponivel: true,
    descricao: 'Notebook para desenvolvimento',
    criado_por_id: usuarioId,
  });

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/recursos');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/recursos').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('retorna 400 quando faltam campos obrigatórios', async () => {
    const res = await request(app)
      .post('/api/recursos')
      .set('Authorization', authHeader)
      .send({ nome: 'Sem tipo nem criador' });

    expect(res.status).toBe(400);
  });

  it('cria um recurso e o retorna no GET /api/recursos', async () => {
    const criado = await request(app)
      .post('/api/recursos')
      .set('Authorization', authHeader)
      .send(recursoExemplo());

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.nome).toBe('Notebook Dell XPS');
    expect(criado.body.disponivel).toBe(true);

    const lista = await request(app).get('/api/recursos').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].tipo).toBe('Equipamento');
  });

  it('usa disponivel=true por padrão quando não informado', async () => {
    const { disponivel, ...semDisponivel } = recursoExemplo();
    const criado = await request(app)
      .post('/api/recursos')
      .set('Authorization', authHeader)
      .send(semDisponivel);

    expect(criado.status).toBe(201);
    expect(criado.body.disponivel).toBe(true);
  });

  it('busca um recurso por id', async () => {
    const criado = await request(app)
      .post('/api/recursos')
      .set('Authorization', authHeader)
      .send(recursoExemplo());

    const res = await request(app)
      .get(`/api/recursos/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.nome).toBe('Notebook Dell XPS');
  });

  it('retorna 404 ao buscar um recurso inexistente', async () => {
    const res = await request(app).get('/api/recursos/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza um recurso existente', async () => {
    const criado = await request(app)
      .post('/api/recursos')
      .set('Authorization', authHeader)
      .send(recursoExemplo());

    const res = await request(app)
      .put(`/api/recursos/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ nome: 'Notebook Dell XPS 15', tipo: 'Equipamento', disponivel: false, descricao: 'Trocado de modelo' });

    expect(res.status).toBe(200);
    expect(res.body.nome).toBe('Notebook Dell XPS 15');
    expect(res.body.disponivel).toBe(false);
  });

  it('retorna 400 ao atualizar sem nome ou tipo', async () => {
    const criado = await request(app)
      .post('/api/recursos')
      .set('Authorization', authHeader)
      .send(recursoExemplo());

    const res = await request(app)
      .put(`/api/recursos/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ descricao: 'Sem nome nem tipo' });

    expect(res.status).toBe(400);
  });

  it('retorna 404 ao atualizar um recurso inexistente', async () => {
    const res = await request(app)
      .put('/api/recursos/999999')
      .set('Authorization', authHeader)
      .send({ nome: 'X', tipo: 'Y' });

    expect(res.status).toBe(404);
  });

  it('deleta um recurso existente e confirma 404 depois', async () => {
    const criado = await request(app)
      .post('/api/recursos')
      .set('Authorization', authHeader)
      .send(recursoExemplo());

    const del = await request(app)
      .delete(`/api/recursos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/recursos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um recurso inexistente', async () => {
    const res = await request(app).delete('/api/recursos/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  // NOTA (não é bug introduzido por este arquivo, só documentando o
  // comportamento real): recursos_projeto tem ON DELETE CASCADE para
  // recurso_id (ver db/schema.sql), então excluir um recurso alocado num
  // projeto remove o vínculo em cascata em vez de ser bloqueado. O catch de
  // FK (error.code === '23503' -> 409) em recursosController.delete nunca é
  // realmente acionado por essa FK específica com o schema atual.
  it('deleta um recurso mesmo quando alocado em um projeto (cascade remove o vínculo)', async () => {
    const criado = await request(app)
      .post('/api/recursos')
      .set('Authorization', authHeader)
      .send(recursoExemplo());
    const recursoId = criado.body.id;

    const cliente = await pool.query(
      `INSERT INTO clientes (razao_social, cnpj, email) VALUES ($1, $2, $3) RETURNING id`,
      ['Cliente Teste LTDA', '33.333.333/0001-33', 'contato2@clienteteste.com']
    );
    const projeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
      ['Projeto Teste 2', cliente.rows[0].id, usuarioId]
    );
    await pool.query(
      `INSERT INTO recursos_projeto (recurso_id, projeto_id, data_alocacao) VALUES ($1, $2, $3)`,
      [recursoId, projeto.rows[0].id, '2024-01-01']
    );

    const del = await request(app)
      .delete(`/api/recursos/${recursoId}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const vinculoResult = await pool.query('SELECT * FROM recursos_projeto WHERE recurso_id = $1', [recursoId]);
    expect(vinculoResult.rows).toHaveLength(0);
  });

  describe('GET /api/recursos/:id/projetos', () => {
    async function criarProjeto() {
      const cliente = await pool.query(
        `INSERT INTO clientes (razao_social, cnpj, email) VALUES ($1, $2, $3) RETURNING id`,
        ['Cliente Teste LTDA', '22.222.222/0001-22', 'contato@clienteteste.com']
      );
      const projeto = await pool.query(
        `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
        ['Projeto Teste', cliente.rows[0].id, usuarioId]
      );
      return projeto.rows[0].id;
    }

    it('lista os projetos que usam o recurso, com dados da alocação', async () => {
      const criado = await request(app)
        .post('/api/recursos')
        .set('Authorization', authHeader)
        .send(recursoExemplo());
      const recursoId = criado.body.id;
      const projetoId = await criarProjeto();

      await pool.query(
        `INSERT INTO recursos_projeto (recurso_id, projeto_id, custo_hora, data_alocacao) VALUES ($1, $2, $3, $4)`,
        [recursoId, projetoId, 150.5, '2024-01-01']
      );

      const res = await request(app)
        .get(`/api/recursos/${recursoId}/projetos`)
        .set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].id).toBe(projetoId);
      expect(Number(res.body[0].custo_hora)).toBe(150.5);
    });

    it('retorna lista vazia quando o recurso não está alocado em nenhum projeto', async () => {
      const criado = await request(app)
        .post('/api/recursos')
        .set('Authorization', authHeader)
        .send(recursoExemplo());

      const res = await request(app)
        .get(`/api/recursos/${criado.body.id}/projetos`)
        .set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });
  });
});
