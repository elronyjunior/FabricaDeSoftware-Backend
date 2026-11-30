const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('GET /api/relatorios/dashboard', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let usuarioId;
  let clienteId;

  async function criarProjeto(overrides = {}) {
    const dados = {
      nome_projeto: 'Projeto',
      complexidade: null,
      orcamento_estimado: null,
      data_final: null,
      ...overrides,
    };
    const result = await pool.query(
      `INSERT INTO projetos (nome_projeto, cliente_id, criado_por_id, complexidade, orcamento_estimado, data_final)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [dados.nome_projeto, clienteId, usuarioId, dados.complexidade, dados.orcamento_estimado, dados.data_final]
    );
    return result.rows[0];
  }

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

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/relatorios/dashboard');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app)
      .get('/api/relatorios/dashboard')
      .set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('retorna 200 com o formato esperado quando não há projetos', async () => {
    const res = await request(app).get('/api/relatorios/dashboard').set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.resumo).toEqual({
      total_projetos: 0,
      projetos_ativos: 0,
      orcamento_total: 0,
    });
    expect(res.body.grafico_complexidade).toEqual([]);
    expect(res.body.grafico_orcamento).toEqual([]);
    expect(res.body.grafico_custo_recursos).toEqual([]);
  });

  it('resume total de projetos, projetos ativos e orçamento total', async () => {
    await criarProjeto({ nome_projeto: 'Ativo sem orçamento', data_final: null, orcamento_estimado: null });
    await criarProjeto({ nome_projeto: 'Finalizado', data_final: '2025-01-01', orcamento_estimado: 1000 });

    const res = await request(app).get('/api/relatorios/dashboard').set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.resumo.total_projetos).toBe(2);
    expect(res.body.resumo.projetos_ativos).toBe(1); // só o que tem data_final NULL
    expect(res.body.resumo.orcamento_total).toBe(1000);
  });

  it('agrupa projetos por complexidade, ignorando os sem complexidade definida', async () => {
    await criarProjeto({ complexidade: 'alta' });
    await criarProjeto({ complexidade: 'alta' });
    await criarProjeto({ complexidade: 'baixa' });
    await criarProjeto({ complexidade: null });

    const res = await request(app).get('/api/relatorios/dashboard').set('Authorization', authHeader);

    expect(res.status).toBe(200);
    const porComplexidade = Object.fromEntries(
      res.body.grafico_complexidade.map((linha) => [linha.complexidade, Number(linha.quantidade)])
    );
    expect(porComplexidade).toEqual({ alta: 2, baixa: 1 });
  });

  // Bug real corrigido em controllers/Relatorios/relatoriosController.js:
  // a query do "top 5 projetos mais caros" fazia ORDER BY orcamento_estimado
  // DESC sem NULLS LAST. No Postgres, DESC usa NULLS FIRST por padrão, então
  // projetos sem orçamento (comuns, já que a coluna é opcional) apareciam
  // antes dos projetos de fato mais caros — e podiam até empurrar os
  // projetos caros para fora do LIMIT 5.
  it('ordena o top 5 de orçamento sem colocar projetos sem orçamento na frente', async () => {
    await criarProjeto({ nome_projeto: 'Sem orçamento 1', orcamento_estimado: null });
    await criarProjeto({ nome_projeto: 'Sem orçamento 2', orcamento_estimado: null });
    await criarProjeto({ nome_projeto: 'Sem orçamento 3', orcamento_estimado: null });
    await criarProjeto({ nome_projeto: 'Barato', orcamento_estimado: 100 });
    await criarProjeto({ nome_projeto: 'Médio', orcamento_estimado: 200 });
    await criarProjeto({ nome_projeto: 'Caro', orcamento_estimado: 300 });

    const res = await request(app).get('/api/relatorios/dashboard').set('Authorization', authHeader);

    expect(res.status).toBe(200);
    const top3 = res.body.grafico_orcamento.slice(0, 3).map((p) => p.nome_projeto);
    expect(top3).toEqual(['Caro', 'Médio', 'Barato']);
  });

  it('calcula o custo de recursos alocados por projeto', async () => {
    const projeto = await criarProjeto({ nome_projeto: 'Com Recursos' });

    const recurso = await pool.query(
      `INSERT INTO recursos (nome, tipo) VALUES ($1, $2) RETURNING id`,
      ['Notebook Dev', 'Equipamento']
    );

    // 10 dias alocado (2026-01-11 - 2026-01-01) * 8h * R$50/h = R$4000
    await pool.query(
      `INSERT INTO recursos_projeto (recurso_id, projeto_id, custo_hora, data_alocacao, data_desalocacao)
       VALUES ($1, $2, $3, $4, $5)`,
      [recurso.rows[0].id, projeto.id, 50, '2026-01-01', '2026-01-11']
    );

    const res = await request(app).get('/api/relatorios/dashboard').set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.grafico_custo_recursos).toHaveLength(1);
    expect(res.body.grafico_custo_recursos[0].nome_projeto).toBe('Com Recursos');
    expect(Number(res.body.grafico_custo_recursos[0].custo_recursos_atual)).toBe(4000);
  });
});
