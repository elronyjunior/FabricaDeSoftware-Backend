const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

// Cobre apenas o CRUD "puro" de documentos (index, store, show, update,
// delete, byProjeto). salvarDiagramaMermaid/getConteudo/salvarConteudo já
// têm cobertura própria em tests/integration/documentos-conteudo.test.js.
describe('CRUD /api/documentos', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let projetoId;
  let usuarioId;
  let clienteId;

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

    const projeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
      ['Projeto Teste', clienteId, usuarioId]
    );
    projetoId = projeto.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  // IMPORTANTE: arquivo_url propositalmente NÃO é um link do Google Docs/Drive
  // (ver service/documentos/linkDoDrive.js, usado em documentosController.delete).
  // Assim, o teste de exclusão apaga só a linha do banco e nunca tenta chamar
  // googleDocsService.deletarArquivo (API real do Drive) - mesmo princípio já
  // usado em tests/integration/retrabalhar-secoes.test.js para não gastar
  // chamadas externas reais numa suíte que roda toda hora.
  const documentoExemplo = () => ({
    tipo: 'Requisitos',
    descricao: 'Documento de teste',
    arquivo_url: 'https://exemplo.com/doc-teste',
    nome_do_arquivo: 'documento-teste.pdf',
    projeto_id: projetoId,
    aprovado_por_id: usuarioId,
  });

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/documentos');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/documentos').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria um documento e o retorna no GET /api/documentos', async () => {
    const criado = await request(app)
      .post('/api/documentos')
      .set('Authorization', authHeader)
      .send(documentoExemplo());

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.nome_do_arquivo).toBe('documento-teste.pdf');
    expect(criado.body.arquivo_url).toBe('https://exemplo.com/doc-teste');

    const lista = await request(app).get('/api/documentos').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].nome_do_arquivo).toBe('documento-teste.pdf');
    expect(lista.body[0].nome_projeto).toBe('Projeto Teste');
    expect(lista.body[0].tem_conteudo_editavel).toBe(false);
    // A listagem não deve trazer o conteudo_json inteiro, só a flag acima.
    expect(lista.body[0].conteudo_json).toBeUndefined();
  });

  it('busca um documento por id', async () => {
    const criado = await request(app)
      .post('/api/documentos')
      .set('Authorization', authHeader)
      .send(documentoExemplo());

    const res = await request(app)
      .get(`/api/documentos/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.descricao).toBe('Documento de teste');
    expect(res.body.tipo).toBe('Requisitos');
    expect(res.body.projeto_id).toBeDefined();
  });

  it('retorna 404 ao buscar um documento inexistente', async () => {
    const res = await request(app).get('/api/documentos/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza um documento existente', async () => {
    const criado = await request(app)
      .post('/api/documentos')
      .set('Authorization', authHeader)
      .send(documentoExemplo());

    const res = await request(app)
      .put(`/api/documentos/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({
        ...documentoExemplo(),
        nome_do_arquivo: 'documento-atualizado.pdf',
        tipo: 'Arquitetura',
      });

    expect(res.status).toBe(200);
    expect(res.body.nome_do_arquivo).toBe('documento-atualizado.pdf');
    expect(res.body.tipo).toBe('Arquitetura');
  });

  it('retorna 404 ao atualizar um documento inexistente', async () => {
    const res = await request(app)
      .put('/api/documentos/999999')
      .set('Authorization', authHeader)
      .send(documentoExemplo());

    expect(res.status).toBe(404);
  });

  it('retorna 500 ao criar documento com projeto_id inexistente', async () => {
    const res = await request(app)
      .post('/api/documentos')
      .set('Authorization', authHeader)
      .send({ ...documentoExemplo(), projeto_id: 999999 });

    expect(res.status).toBe(500);
  });

  it('deleta um documento existente (arquivo_url fora do Google Drive)', async () => {
    const criado = await request(app)
      .post('/api/documentos')
      .set('Authorization', authHeader)
      .send(documentoExemplo());

    const del = await request(app)
      .delete(`/api/documentos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/documentos/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um documento inexistente', async () => {
    const res = await request(app)
      .delete('/api/documentos/999999')
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  describe('GET /api/documentos/projeto/:projetoId', () => {
    it('lista apenas os documentos do projeto informado', async () => {
      await request(app).post('/api/documentos').set('Authorization', authHeader).send(documentoExemplo());

      const outroProjeto = await pool.query(
        `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
        ['Outro Projeto', clienteId, usuarioId]
      );

      const res = await request(app)
        .get(`/api/documentos/projeto/${projetoId}`)
        .set('Authorization', authHeader);
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].nome_do_arquivo).toBe('documento-teste.pdf');

      const semDocumentos = await request(app)
        .get(`/api/documentos/projeto/${outroProjeto.rows[0].id}`)
        .set('Authorization', authHeader);
      expect(semDocumentos.status).toBe(200);
      expect(semDocumentos.body).toHaveLength(0);
    });
  });
});
