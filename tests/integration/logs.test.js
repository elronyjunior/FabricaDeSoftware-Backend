const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

// A tabela 'logs' não tem trigger no schema de teste (o dump em db/schema.sql
// só captura estrutura), então os logs são inseridos diretamente via SQL nos
// testes abaixo — assim como o próprio controller documenta, POST /api/logs
// não cria nada, quem gera as linhas é o banco (via trigger, em produção).
describe('CRUD /api/logs', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let usuarioId;

  beforeEach(async () => {
    await limparBanco();

    const usuario = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ($1, $2, $3, $4) RETURNING id`,
      ['Usuária Teste', 'usuaria.logs@fabrica.com', 'senha123', 'USUARIO']
    );
    usuarioId = usuario.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  const criarLog = (overrides = {}) =>
    pool.query(
      `INSERT INTO logs (nome_tabela, nome_campo, chave_primaria_registro, tipo_acao, valor_antigo, valor_novo, modificado_por_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        overrides.nome_tabela ?? 'clientes',
        overrides.nome_campo ?? 'razao_social',
        overrides.chave_primaria_registro ?? '1',
        overrides.tipo_acao ?? 'UPDATE',
        overrides.valor_antigo ?? 'Nome Antigo',
        overrides.valor_novo ?? 'Nome Novo',
        overrides.modificado_por_id ?? usuarioId,
      ]
    );

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/logs');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/logs').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('não permite criar log via API, pois é gerado automaticamente pelo banco', async () => {
    const res = await request(app)
      .post('/api/logs')
      .set('Authorization', authHeader)
      .send({ nome_tabela: 'clientes', chave_primaria_registro: '1', tipo_acao: 'INSERT' });

    expect(res.status).toBe(400);
  });

  it('lista os logs existentes, mais recentes primeiro', async () => {
    const primeiro = await criarLog({ chave_primaria_registro: '1' });
    const segundo = await criarLog({ chave_primaria_registro: '2' });

    const res = await request(app).get('/api/logs').set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(String(res.body[0].id)).toBe(String(segundo.rows[0].id));
    expect(String(res.body[1].id)).toBe(String(primeiro.rows[0].id));
  });

  it('busca um log por id', async () => {
    const log = await criarLog();

    const res = await request(app)
      .get(`/api/logs/${log.rows[0].id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.nome_tabela).toBe('clientes');
    expect(res.body.valor_antigo).toBe('Nome Antigo');
    expect(res.body.valor_novo).toBe('Nome Novo');
  });

  it('retorna 404 ao buscar um log inexistente', async () => {
    const res = await request(app).get('/api/logs/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('lista logs de um usuário específico (GET /api/logs/usuario/:usuarioId)', async () => {
    const outroUsuario = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ($1, $2, $3, $4) RETURNING id`,
      ['Outro Usuário', 'outro.logs@fabrica.com', 'senha123', 'USUARIO']
    );

    await criarLog({ modificado_por_id: usuarioId });
    await criarLog({ modificado_por_id: outroUsuario.rows[0].id });

    const res = await request(app)
      .get(`/api/logs/usuario/${usuarioId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(String(res.body[0].modificado_por_id)).toBe(String(usuarioId));
  });

  it('retorna lista vazia para um usuário sem logs', async () => {
    const res = await request(app)
      .get('/api/logs/usuario/999999')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('lista logs por tipo de tabela (GET /api/logs/tipo/:tipo)', async () => {
    await criarLog({ nome_tabela: 'clientes' });
    await criarLog({ nome_tabela: 'projetos' });

    const res = await request(app)
      .get('/api/logs/tipo/clientes')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].nome_tabela).toBe('clientes');
  });

  it('deleta um log existente', async () => {
    const log = await criarLog();

    const del = await request(app)
      .delete(`/api/logs/${log.rows[0].id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/logs/${log.rows[0].id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um log inexistente', async () => {
    const res = await request(app).delete('/api/logs/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });
});
