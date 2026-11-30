// Mensagens de erro das rotas de IA: erros da API da Claude (limite de uso,
// chave) viram frases em português em vez do JSON cru do SDK. A IA é mockada.
jest.mock('../../service/ai/claudeService', () => ({
  chatJson: jest.fn(),
  chatJsonConversation: jest.fn(),
  chatText: jest.fn(),
}));

const request = require('supertest');
const app = require('../../app');
const { gerarTokenTeste } = require('../helpers/auth');
const { chatJson } = require('../../service/ai/claudeService');

function erroApi(status, mensagemDaApi) {
  const corpo = { type: 'error', error: { type: 'invalid_request_error', message: mensagemDaApi } };
  return Object.assign(new Error(`${status} ${JSON.stringify(corpo)}`), { status, error: corpo });
}

describe('POST /api/ai/gerar-requisitos - erros da IA', () => {
  const authHeader = `Bearer ${gerarTokenTeste()}`;
  const chamar = () =>
    request(app)
      .post('/api/ai/gerar-requisitos')
      .set('Authorization', authHeader)
      .send({ escopo: 'Um sistema de clima', nomeProjeto: 'Clima' });

  beforeEach(() => {
    chatJson.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('limite de uso da API => 500 com a mensagem em português e a data de renovação', async () => {
    chatJson.mockRejectedValue(
      erroApi(400, 'You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.')
    );

    const res = await chamar();

    expect(res.status).toBe(500);
    expect(res.body.error).toContain('O limite de uso da API da Claude foi atingido');
    expect(res.body.error).toContain('2026-12-01');
    expect(res.body.error).not.toContain('{"type"');
  });

  it('chave inválida => mensagem apontando a variável Claude_API', async () => {
    chatJson.mockRejectedValue(Object.assign(new Error('401 invalid x-api-key'), { status: 401 }));

    const res = await chamar();

    expect(res.status).toBe(500);
    expect(res.body.error).toContain('Claude_API');
  });

  it('erro comum mantém a própria mensagem; sem mensagem, usa o texto padrão da rota', async () => {
    chatJson.mockRejectedValueOnce(new Error('algo deu errado'));
    expect((await chamar()).body.error).toBe('algo deu errado');

    chatJson.mockRejectedValueOnce(new Error(''));
    expect((await chamar()).body.error).toBe('Falha na IA ao gerar requisitos');
  });
});
