const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/testes', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let projetoId;

  // Cada teste da suíte de QA (tabela `testes`) pertence obrigatoriamente a
  // um projeto (FK NOT NULL), então criamos cliente + usuário + projeto
  // direto no banco antes de cada teste, no mesmo espírito de
  // tests/integration/documentos-conteudo.test.js.
  const testeExemplo = () => ({
    nome: 'Teste de Login',
    descricao: 'Verifica o fluxo de autenticação',
    projeto_id: projetoId,
    situacao: 'pendente',
  });

  beforeEach(async () => {
    await limparBanco();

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
  });

  afterAll(async () => {
    await pool.end();
  });

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/testes');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/testes').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria um teste e o retorna no GET /api/testes', async () => {
    const criado = await request(app)
      .post('/api/testes')
      .set('Authorization', authHeader)
      .send(testeExemplo());

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.nome).toBe('Teste de Login');
    expect(criado.body.situacao).toBe('pendente');

    const lista = await request(app).get('/api/testes').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].nome).toBe('Teste de Login');
    expect(lista.body[0].nome_projeto).toBe('Projeto Teste');
  });

  it('usa "pendente" como situação padrão quando ela não é informada', async () => {
    const { situacao, ...semSituacao } = testeExemplo();

    const res = await request(app)
      .post('/api/testes')
      .set('Authorization', authHeader)
      .send(semSituacao);

    expect(res.status).toBe(201);
    expect(res.body.situacao).toBe('pendente');
  });

  // Bug real corrigido em controllers/testes/testesController.js (store):
  // a validação de projeto_id ausente/zero fazia `throw new Error(...)`,
  // que era capturado pelo catch genérico e respondido como 500. Um corpo
  // inválido enviado pelo cliente deve resultar em 400, não 500.
  it('rejeita a criação sem projeto_id com 400 (não 500)', async () => {
    const { projeto_id, ...semProjeto } = testeExemplo();

    const res = await request(app)
      .post('/api/testes')
      .set('Authorization', authHeader)
      .send(semProjeto);

    expect(res.status).toBe(400);
    expect(res.body.error).toBeDefined();
  });

  it('rejeita a criação com projeto_id igual a zero com 400', async () => {
    const res = await request(app)
      .post('/api/testes')
      .set('Authorization', authHeader)
      .send({ ...testeExemplo(), projeto_id: 0 });

    expect(res.status).toBe(400);
  });

  it('busca um teste por id', async () => {
    const criado = await request(app)
      .post('/api/testes')
      .set('Authorization', authHeader)
      .send(testeExemplo());

    const res = await request(app)
      .get(`/api/testes/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.descricao).toBe(testeExemplo().descricao);
    expect(res.body.nome_projeto).toBe('Projeto Teste');
  });

  it('retorna 404 ao buscar um teste inexistente', async () => {
    const res = await request(app).get('/api/testes/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza um teste existente', async () => {
    const criado = await request(app)
      .post('/api/testes')
      .set('Authorization', authHeader)
      .send(testeExemplo());

    const res = await request(app)
      .put(`/api/testes/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ ...testeExemplo(), nome: 'Teste de Login Atualizado', situacao: 'concluido' });

    expect(res.status).toBe(200);
    expect(res.body.nome).toBe('Teste de Login Atualizado');
    expect(res.body.situacao).toBe('concluido');
  });

  it('retorna 404 ao atualizar um teste inexistente', async () => {
    const res = await request(app)
      .put('/api/testes/999999')
      .set('Authorization', authHeader)
      .send(testeExemplo());

    expect(res.status).toBe(404);
  });

  it('deleta um teste existente e confirma 404 na busca seguinte', async () => {
    const criado = await request(app)
      .post('/api/testes')
      .set('Authorization', authHeader)
      .send(testeExemplo());

    const del = await request(app)
      .delete(`/api/testes/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/testes/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um teste inexistente', async () => {
    const res = await request(app)
      .delete('/api/testes/999999')
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('lista testes por projeto na rota /api/testes/projeto/:projeto_id', async () => {
    await request(app).post('/api/testes').set('Authorization', authHeader).send(testeExemplo());
    await request(app)
      .post('/api/testes')
      .set('Authorization', authHeader)
      .send({ ...testeExemplo(), nome: 'Segundo teste' });

    const res = await request(app)
      .get(`/api/testes/projeto/${projetoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body.map((t) => t.nome).sort()).toEqual(['Segundo teste', 'Teste de Login']);
  });

  it('retorna lista vazia ao buscar por um projeto sem testes', async () => {
    const res = await request(app)
      .get('/api/testes/projeto/999999')
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});
