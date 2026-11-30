// Limite do corpo JSON: o padrão do Express (100 KB) derrubava requisições
// grandes, como o documento "Código-Fonte" com o código de todos os arquivos.
// Usa a rota de login, que não precisa de token nem de IA.
const request = require('supertest');
const app = require('../../app');

describe('limite do corpo JSON', () => {
  it('aceita um corpo acima dos 100 KB do padrão do Express', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ninguem@exemplo.com', senha: 'x', extra: 'a'.repeat(300 * 1024) });

    expect(res.status).not.toBe(413);
  });

  it('acima do limite responde 413 em JSON, não a página HTML do Express', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ extra: 'a'.repeat(11 * 1024 * 1024) }));

    expect(res.status).toBe(413);
    expect(res.body.message).toMatch(/grande demais/);
  });

  it('JSON malformado responde 400 em JSON', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": ');

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/JSON inválido/);
  });
});
