const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

// Esta suíte cobre só os endpoints de treinamentos que são CRUD puro de
// banco: index, show, update e byInstrutor.
//
// `store` e `delete` (controllers/treinamentos/treinamentosController.js)
// chamam a API real do Google Sheets (googleSheetsService.criarPlanilhaPresenca
// / exclusão de arquivo no Drive) para criar/apagar uma planilha de verdade
// no Drive. Não faz sentido gastar chamadas reais e pagas a um serviço
// externo numa suíte de CI, nem mockar o SDK inteiro só para um teste de
// contrato — mesmo raciocínio documentado em
// tests/integration/retrabalhar-secoes.test.js. Por isso os treinamentos
// usados aqui são inseridos diretamente no banco de teste via SQL (sem
// passar por `store`), sempre com documento_id = NULL, já que o vínculo com
// o documento da planilha só é criado pelo fluxo real de `store`.
//
// Os endpoints getPresenca, addAlunoSheet, addDiaSheet, salvarLote,
// removerAlunoSheet e removerDiaSheet são 100% integração com o Google
// Sheets (sem nenhum CRUD de banco próprio) e também ficam de fora por
// esse motivo.
describe('/api/treinamentos (index, show, update, byInstrutor)', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let projetoId;

  async function criarTreinamento(overrides = {}) {
    const dados = {
      nome: 'Treinamento de Onboarding',
      descricao: 'Introdução aos processos da fábrica',
      tipo_treinamento: 'Onboarding',
      data_inicio: '2026-02-10T09:00:00Z',
      data_termino: '2026-02-10T17:00:00Z',
      duracao_horas: 8,
      instrutor: 'Fulano Instrutor',
      projeto_id: projetoId,
      ...overrides,
    };

    const result = await pool.query(
      `INSERT INTO treinamentos
        (nome, descricao, tipo_treinamento, data_inicio, data_termino, duracao_horas, instrutor, projeto_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        dados.nome,
        dados.descricao,
        dados.tipo_treinamento,
        dados.data_inicio,
        dados.data_termino,
        dados.duracao_horas,
        dados.instrutor,
        dados.projeto_id,
      ]
    );
    return result.rows[0];
  }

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

  describe('GET /api/treinamentos', () => {
    it('rejeita requisições sem token', async () => {
      const res = await request(app).get('/api/treinamentos');
      expect(res.status).toBe(401);
    });

    it('rejeita requisições com token inválido', async () => {
      const res = await request(app)
        .get('/api/treinamentos')
        .set('Authorization', 'Bearer token-invalido');
      expect(res.status).toBe(403);
    });

    it('lista os treinamentos cadastrados com o nome do projeto', async () => {
      await criarTreinamento();

      const res = await request(app).get('/api/treinamentos').set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].nome).toBe('Treinamento de Onboarding');
      expect(res.body[0].nome_projeto).toBe('Projeto Teste');
      expect(res.body[0].documento_id).toBeNull();
    });
  });

  describe('GET /api/treinamentos/:id', () => {
    it('busca um treinamento por id', async () => {
      const treinamento = await criarTreinamento();

      const res = await request(app)
        .get(`/api/treinamentos/${treinamento.id}`)
        .set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body.nome).toBe('Treinamento de Onboarding');
      expect(res.body.instrutor).toBe('Fulano Instrutor');
      expect(res.body.nome_projeto).toBe('Projeto Teste');
    });

    it('retorna 404 para um treinamento inexistente', async () => {
      const res = await request(app)
        .get('/api/treinamentos/999999')
        .set('Authorization', authHeader);

      expect(res.status).toBe(404);
    });
  });

  describe('PUT /api/treinamentos/:id', () => {
    it('atualiza um treinamento existente', async () => {
      const treinamento = await criarTreinamento();

      const res = await request(app)
        .put(`/api/treinamentos/${treinamento.id}`)
        .set('Authorization', authHeader)
        .send({
          nome: 'Treinamento Atualizado',
          descricao: treinamento.descricao,
          tipo_treinamento: treinamento.tipo_treinamento,
          data_inicio: treinamento.data_inicio,
          data_termino: treinamento.data_termino,
          duracao_horas: 10,
          instrutor: 'Novo Instrutor',
          projeto_id: projetoId,
        });

      expect(res.status).toBe(200);
      expect(res.body.nome).toBe('Treinamento Atualizado');
      expect(res.body.duracao_horas).toBe(10);
      expect(res.body.instrutor).toBe('Novo Instrutor');
    });

    it('retorna 404 ao atualizar um treinamento inexistente', async () => {
      const res = await request(app)
        .put('/api/treinamentos/999999')
        .set('Authorization', authHeader)
        .send({
          nome: 'Não importa',
          descricao: '',
          tipo_treinamento: '',
          data_inicio: null,
          data_termino: null,
          duracao_horas: 1,
          instrutor: '',
          projeto_id: projetoId,
        });

      expect(res.status).toBe(404);
    });
  });

  describe('GET /api/treinamentos/instrutor/:nomeInstrutor', () => {
    it('busca treinamentos por instrutor de forma parcial e case-insensitive', async () => {
      await criarTreinamento({ instrutor: 'Maria Silva' });
      await criarTreinamento({ nome: 'Outro treinamento', instrutor: 'João Souza' });

      const res = await request(app)
        .get('/api/treinamentos/instrutor/maria')
        .set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].instrutor).toBe('Maria Silva');
    });

    it('retorna lista vazia quando nenhum instrutor corresponde à busca', async () => {
      await criarTreinamento();

      const res = await request(app)
        .get('/api/treinamentos/instrutor/ninguem-com-esse-nome')
        .set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
    });
  });
});
