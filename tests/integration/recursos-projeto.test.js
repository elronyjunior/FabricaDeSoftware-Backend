const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/recursos-projeto', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  let projetoId;
  let recursoId;

  beforeEach(async () => {
    await limparBanco();

    // recursos_projeto tem FK composta: precisa de um projeto (que por sua
    // vez precisa de cliente + usuário) e de um recurso já existentes.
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

    const recurso = await pool.query(
      `INSERT INTO recursos (nome, tipo, criado_por_id) VALUES ($1, $2, $3) RETURNING id`,
      ['Notebook Dell XPS', 'Equipamento', usuario.rows[0].id]
    );
    recursoId = recurso.rows[0].id;
  });

  afterAll(async () => {
    await pool.end();
  });

  const vinculoExemplo = () => ({
    recurso_id: recursoId,
    projeto_id: projetoId,
    custo_hora: 150.5,
    data_alocacao: '2024-01-01',
    data_desalocacao: null,
  });

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/recursos-projeto');
    expect(res.status).toBe(401);
  });

  it('cria um vínculo e o retorna no GET /api/recursos-projeto', async () => {
    const criado = await request(app)
      .post('/api/recursos-projeto')
      .set('Authorization', authHeader)
      .send(vinculoExemplo());

    expect(criado.status).toBe(201);
    expect(criado.body.recurso_id).toBe(recursoId);
    expect(criado.body.projeto_id).toBe(projetoId);
    expect(Number(criado.body.custo_hora)).toBe(150.5);

    const lista = await request(app).get('/api/recursos-projeto').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].recurso_nome).toBe('Notebook Dell XPS');
    expect(lista.body[0].projeto_nome).toBe('Projeto Teste');
  });

  it('rejeita vínculo duplicado (mesma chave composta)', async () => {
    await request(app).post('/api/recursos-projeto').set('Authorization', authHeader).send(vinculoExemplo());
    const duplicado = await request(app)
      .post('/api/recursos-projeto')
      .set('Authorization', authHeader)
      .send(vinculoExemplo());

    expect(duplicado.status).toBe(500);
  });

  it('busca um vínculo pelo par projetoId/recursoId', async () => {
    await request(app).post('/api/recursos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/recursos-projeto/${projetoId}/${recursoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.recurso_nome).toBe('Notebook Dell XPS');
    expect(res.body.projeto_nome).toBe('Projeto Teste');
  });

  it('retorna 404 para um vínculo inexistente', async () => {
    const res = await request(app)
      .get(`/api/recursos-projeto/${projetoId}/999999`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(404);
  });

  it('lista vínculos por projeto retornando os recursos completos', async () => {
    await request(app).post('/api/recursos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/recursos-projeto/projeto/${projetoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].id).toBe(recursoId);
    expect(res.body[0].nome).toBe('Notebook Dell XPS');
  });

  it('lista vínculos por recurso', async () => {
    await request(app).post('/api/recursos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .get(`/api/recursos-projeto/recurso/${recursoId}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].projeto_nome).toBe('Projeto Teste');
    expect(Number(res.body[0].custo_hora)).toBe(150.5);
  });

  it('atualiza um vínculo existente', async () => {
    await request(app).post('/api/recursos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const res = await request(app)
      .put(`/api/recursos-projeto/${projetoId}/${recursoId}`)
      .set('Authorization', authHeader)
      .send({ custo_hora: 200, data_alocacao: '2024-01-01', data_desalocacao: '2024-06-30' });

    expect(res.status).toBe(200);
    expect(Number(res.body.custo_hora)).toBe(200);
    expect(res.body.data_desalocacao).not.toBeNull();
  });

  it('retorna 404 ao atualizar um vínculo inexistente', async () => {
    const res = await request(app)
      .put(`/api/recursos-projeto/${projetoId}/999999`)
      .set('Authorization', authHeader)
      .send({ custo_hora: 200, data_alocacao: '2024-01-01', data_desalocacao: '2024-06-30' });

    expect(res.status).toBe(404);
  });

  it('deleta um vínculo existente e confirma 404 depois', async () => {
    await request(app).post('/api/recursos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

    const del = await request(app)
      .delete(`/api/recursos-projeto/${projetoId}/${recursoId}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/recursos-projeto/${projetoId}/${recursoId}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um vínculo inexistente', async () => {
    const res = await request(app)
      .delete(`/api/recursos-projeto/${projetoId}/999999`)
      .set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  describe('quantidade e tipo de cobrança', () => {
    it('sem os campos novos, grava os padrões (1 unidade, por hora)', async () => {
      const criado = await request(app)
        .post('/api/recursos-projeto')
        .set('Authorization', authHeader)
        .send(vinculoExemplo());

      expect(criado.status).toBe(201);
      expect(criado.body.quantidade).toBe(1);
      expect(criado.body.tipo_cobranca).toBe('hora');
    });

    it('grava quantidade e tipo_cobranca e os devolve na listagem', async () => {
      const criado = await request(app)
        .post('/api/recursos-projeto')
        .set('Authorization', authHeader)
        .send({ ...vinculoExemplo(), quantidade: 3, tipo_cobranca: 'mes' });

      expect(criado.status).toBe(201);
      expect(criado.body.quantidade).toBe(3);
      expect(criado.body.tipo_cobranca).toBe('mes');

      const lista = await request(app).get('/api/recursos-projeto').set('Authorization', authHeader);
      expect(lista.body[0].quantidade).toBe(3);
      expect(lista.body[0].tipo_cobranca).toBe('mes');
    });

    it('a edição muda os campos novos quando vêm, e os mantém quando não vêm', async () => {
      await request(app)
        .post('/api/recursos-projeto')
        .set('Authorization', authHeader)
        .send({ ...vinculoExemplo(), quantidade: 2, tipo_cobranca: 'unico' });

      // Cliente antigo: não manda quantidade/tipo_cobranca -> mantém o salvo.
      const semCampos = await request(app)
        .put(`/api/recursos-projeto/${projetoId}/${recursoId}`)
        .set('Authorization', authHeader)
        .send({ custo_hora: 300, data_alocacao: '2024-01-01', data_desalocacao: null });
      expect(semCampos.status).toBe(200);
      expect(semCampos.body.quantidade).toBe(2);
      expect(semCampos.body.tipo_cobranca).toBe('unico');

      const comCampos = await request(app)
        .put(`/api/recursos-projeto/${projetoId}/${recursoId}`)
        .set('Authorization', authHeader)
        .send({ custo_hora: 300, data_alocacao: '2024-01-01', data_desalocacao: null, quantidade: 5, tipo_cobranca: 'hora' });
      expect(comCampos.status).toBe(200);
      expect(comCampos.body.quantidade).toBe(5);
      expect(comCampos.body.tipo_cobranca).toBe('hora');
    });

    it.each([
      [{ quantidade: 0 }],
      [{ quantidade: -2 }],
      [{ quantidade: 1.5 }],
      [{ quantidade: 'muitos' }],
      [{ quantidade: 1000001 }],
      [{ tipo_cobranca: 'semana' }],
    ])('rejeita valor inválido %j com 400, sem gravar', async (invalido) => {
      const res = await request(app)
        .post('/api/recursos-projeto')
        .set('Authorization', authHeader)
        .send({ ...vinculoExemplo(), ...invalido });

      expect(res.status).toBe(400);
      const lista = await request(app).get('/api/recursos-projeto').set('Authorization', authHeader);
      expect(lista.body).toHaveLength(0);
    });

    it('a edição também valida os campos novos', async () => {
      await request(app).post('/api/recursos-projeto').set('Authorization', authHeader).send(vinculoExemplo());

      const res = await request(app)
        .put(`/api/recursos-projeto/${projetoId}/${recursoId}`)
        .set('Authorization', authHeader)
        .send({ custo_hora: 300, data_alocacao: '2024-01-01', tipo_cobranca: 'anual' });
      expect(res.status).toBe(400);
    });
  });
});
