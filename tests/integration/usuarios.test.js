const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');

describe('CRUD /api/usuarios', () => {
  const token = gerarTokenTeste();
  const authHeader = `Bearer ${token}`;

  beforeEach(async () => {
    await limparBanco();
  });

  afterAll(async () => {
    await pool.end();
  });

  const usuarioExemplo = {
    nome: 'Usuário Teste',
    email: 'usuario.teste@fabrica.com',
    senha: 'senha123',
    nivel: 'USUARIO',
    telefone: '11988887777',
  };

  it('rejeita requisições sem token', async () => {
    const res = await request(app).get('/api/usuarios');
    expect(res.status).toBe(401);
  });

  it('rejeita requisições com token inválido', async () => {
    const res = await request(app).get('/api/usuarios').set('Authorization', 'Bearer token-invalido');
    expect(res.status).toBe(403);
  });

  it('cria um usuário e o retorna no GET /api/usuarios', async () => {
    const criado = await request(app)
      .post('/api/usuarios')
      .set('Authorization', authHeader)
      .send(usuarioExemplo);

    expect(criado.status).toBe(201);
    expect(criado.body.id).toBeDefined();
    expect(criado.body.nome).toBe(usuarioExemplo.nome);
    expect(criado.body.email).toBe(usuarioExemplo.email);
    expect(criado.body.nivel).toBe(usuarioExemplo.nivel);
    expect(criado.body.telefone).toBe(usuarioExemplo.telefone);
    // Nunca deve devolver a senha na resposta.
    expect(criado.body.senha).toBeUndefined();

    const lista = await request(app).get('/api/usuarios').set('Authorization', authHeader);
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0].email).toBe(usuarioExemplo.email);
    expect(lista.body[0].telefone).toBe(usuarioExemplo.telefone);
    expect(lista.body[0].senha).toBeUndefined();
  });

  it('usa USUARIO como nível padrão quando não informado', async () => {
    const res = await request(app)
      .post('/api/usuarios')
      .set('Authorization', authHeader)
      .send({ nome: 'Sem Nível', email: 'sem.nivel@fabrica.com', senha: 'senha123' });

    expect(res.status).toBe(201);
    expect(res.body.nivel).toBe('USUARIO');
  });

  it('rejeita criação sem nome, email ou senha', async () => {
    const res = await request(app)
      .post('/api/usuarios')
      .set('Authorization', authHeader)
      .send({ nome: 'Incompleto' });

    expect(res.status).toBe(400);
  });

  it('rejeita email duplicado', async () => {
    await request(app).post('/api/usuarios').set('Authorization', authHeader).send(usuarioExemplo);
    const duplicado = await request(app)
      .post('/api/usuarios')
      .set('Authorization', authHeader)
      .send(usuarioExemplo);

    expect(duplicado.status).toBe(400);
    expect(duplicado.body.message).toMatch(/email/i);
  });

  it('busca um usuário por id', async () => {
    const criado = await request(app)
      .post('/api/usuarios')
      .set('Authorization', authHeader)
      .send(usuarioExemplo);

    const res = await request(app)
      .get(`/api/usuarios/${criado.body.id}`)
      .set('Authorization', authHeader);

    expect(res.status).toBe(200);
    expect(res.body.email).toBe(usuarioExemplo.email);
    expect(res.body.telefone).toBe(usuarioExemplo.telefone);
    expect(res.body.senha).toBeUndefined();
  });

  it('retorna 404 ao buscar um usuário inexistente', async () => {
    const res = await request(app).get('/api/usuarios/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  it('atualiza um usuário existente', async () => {
    const criado = await request(app)
      .post('/api/usuarios')
      .set('Authorization', authHeader)
      .send(usuarioExemplo);

    const res = await request(app)
      .put(`/api/usuarios/${criado.body.id}`)
      .set('Authorization', authHeader)
      .send({ ...usuarioExemplo, nome: 'Usuário Atualizado', nivel: 'MASTER' });

    expect(res.status).toBe(200);
    expect(res.body.nome).toBe('Usuário Atualizado');
    expect(res.body.nivel).toBe('MASTER');
    expect(res.body.senha).toBeUndefined();
  });

  it('retorna 404 ao atualizar um usuário inexistente', async () => {
    const res = await request(app)
      .put('/api/usuarios/999999')
      .set('Authorization', authHeader)
      .send(usuarioExemplo);

    expect(res.status).toBe(404);
  });

  it('deleta um usuário existente', async () => {
    const criado = await request(app)
      .post('/api/usuarios')
      .set('Authorization', authHeader)
      .send(usuarioExemplo);

    const del = await request(app)
      .delete(`/api/usuarios/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(del.status).toBe(200);

    const buscaDepois = await request(app)
      .get(`/api/usuarios/${criado.body.id}`)
      .set('Authorization', authHeader);
    expect(buscaDepois.status).toBe(404);
  });

  it('retorna 404 ao deletar um usuário inexistente', async () => {
    const res = await request(app).delete('/api/usuarios/999999').set('Authorization', authHeader);
    expect(res.status).toBe(404);
  });

  describe('foto_url', () => {
    async function criarUsuario() {
      const criado = await request(app).post('/api/usuarios').set('Authorization', authHeader).send(usuarioExemplo);
      return criado.body;
    }

    const dadosBasicos = { nome: 'Usuário Teste', email: 'usuario.teste@fabrica.com', nivel: 'USUARIO' };

    it('novo usuário vem com foto_url null, na criação, na busca e na lista', async () => {
      const criado = await criarUsuario();
      expect(criado.foto_url).toBeNull();
      expect(criado.senha).toBeUndefined();

      const busca = await request(app).get(`/api/usuarios/${criado.id}`).set('Authorization', authHeader);
      expect(busca.body.foto_url).toBeNull();

      const lista = await request(app).get('/api/usuarios').set('Authorization', authHeader);
      expect(lista.body[0].foto_url).toBeNull();
    });

    it('a edição grava foto_url (http/https) e a mantém quando o campo não vem', async () => {
      const criado = await criarUsuario();
      const url = 'https://cdn.exemplo.com/fotos/7.jpg';

      const comFoto = await request(app)
        .put(`/api/usuarios/${criado.id}`)
        .set('Authorization', authHeader)
        .send({ ...dadosBasicos, foto_url: url });
      expect(comFoto.status).toBe(200);
      expect(comFoto.body.foto_url).toBe(url);

      // Editar só o telefone (sem foto_url no corpo) não apaga a foto.
      const semCampo = await request(app)
        .put(`/api/usuarios/${criado.id}`)
        .set('Authorization', authHeader)
        .send({ ...dadosBasicos, telefone: '11900000000' });
      expect(semCampo.body.foto_url).toBe(url);

      // Com senha nova também mantém.
      const comSenha = await request(app)
        .put(`/api/usuarios/${criado.id}`)
        .set('Authorization', authHeader)
        .send({ ...dadosBasicos, senha: 'nova123' });
      expect(comSenha.body.foto_url).toBe(url);
    });

    it('foto_url null ou vazio remove a foto', async () => {
      const criado = await criarUsuario();
      await request(app)
        .put(`/api/usuarios/${criado.id}`)
        .set('Authorization', authHeader)
        .send({ ...dadosBasicos, foto_url: 'https://cdn.exemplo.com/a.png' });

      const removida = await request(app)
        .put(`/api/usuarios/${criado.id}`)
        .set('Authorization', authHeader)
        .send({ ...dadosBasicos, foto_url: '' });
      expect(removida.status).toBe(200);
      expect(removida.body.foto_url).toBeNull();
    });

    it.each([
      ['javascript:alert(1)'],
      ['ftp://exemplo.com/a.png'],
      ['não é link'],
      [123],
      [`https://exemplo.com/${'a'.repeat(2050)}`],
    ])('rejeita foto_url inválida %p com 400', async (invalida) => {
      const criado = await criarUsuario();
      const res = await request(app)
        .put(`/api/usuarios/${criado.id}`)
        .set('Authorization', authHeader)
        .send({ ...dadosBasicos, foto_url: invalida });
      expect(res.status).toBe(400);

      const busca = await request(app).get(`/api/usuarios/${criado.id}`).set('Authorization', authHeader);
      expect(busca.body.foto_url).toBeNull();
    });
  });
});
