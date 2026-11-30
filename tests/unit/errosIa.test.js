const { descreverErroIa, mensagemDeErroIa, FalhaFatalDaIaError } = require('../../service/ai/errosIa');

// Imita o APIError do SDK da Anthropic: `status`, `error` (corpo) e uma
// `message` no formato '400 {"type":"error",...}'.
function erroApi(status, mensagemDaApi, tipo = 'invalid_request_error') {
  const corpo = { type: 'error', error: { type: tipo, message: mensagemDaApi } };
  return Object.assign(new Error(`${status} ${JSON.stringify(corpo)}`), { status, error: corpo });
}

const LIMITE_DO_WORKSPACE =
  'You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.';

describe('descreverErroIa - erros fatais (repetir não adianta)', () => {
  it('limite de gastos do workspace (o caso real: 400 invalid_request_error)', () => {
    const info = descreverErroIa(erroApi(400, LIMITE_DO_WORKSPACE));

    expect(info.fatal).toBe(true);
    expect(info.codigo).toBe('ia_limite_atingido');
    expect(info.mensagem).toContain('O limite de uso da API da Claude foi atingido');
    expect(info.mensagem).toContain('2026-12-01'); // a data de renovação da própria Anthropic
    expect(info.mensagem).toContain('console da Anthropic');
    expect(info.mensagem).not.toContain('{"type"'); // nada de JSON cru para o usuário
  });

  it('créditos acabados', () => {
    const info = descreverErroIa(
      erroApi(400, 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.')
    );

    expect(info).toMatchObject({ fatal: true, codigo: 'ia_limite_atingido' });
  });

  it('402 de cobrança', () => {
    expect(descreverErroIa(erroApi(402, 'Billing issue on your account', 'billing_error'))).toMatchObject({
      fatal: true,
      codigo: 'ia_limite_atingido',
    });
  });

  it('reconhece o limite mesmo sem o corpo estruturado (só a message do erro)', () => {
    const erro = Object.assign(new Error('400 You have reached your usage limits'), { status: 400 });

    const info = descreverErroIa(erro);

    expect(info.fatal).toBe(true);
    expect(info.mensagem).toBe(
      'O limite de uso da API da Claude foi atingido. Aumente o limite ou adicione créditos no console da Anthropic e tente novamente.'
    );
  });

  it('chave inválida (401) e sem permissão (403)', () => {
    const invalida = descreverErroIa(erroApi(401, 'invalid x-api-key', 'authentication_error'));
    const semPermissao = descreverErroIa(erroApi(403, 'permission denied', 'permission_error'));

    expect(invalida).toMatchObject({ fatal: true, codigo: 'ia_nao_autorizada' });
    expect(invalida.mensagem).toContain('Claude_API');
    expect(semPermissao).toMatchObject({ fatal: true, codigo: 'ia_nao_autorizada' });
    expect(semPermissao.mensagem).toMatch(/permissão/);
  });
});

describe('descreverErroIa - erros que NÃO são fatais', () => {
  it('prompt grande demais (400 comum): usa a frase da API', () => {
    const info = descreverErroIa(erroApi(400, 'prompt is too long: 250000 tokens > 200000 maximum'));

    expect(info).toEqual({
      fatal: false,
      codigo: null,
      mensagem: 'prompt is too long: 250000 tokens > 200000 maximum',
    });
  });

  it('rate limit (429) e sobrecarga (529) valem nova tentativa, não parada', () => {
    expect(descreverErroIa(erroApi(429, 'rate limited', 'rate_limit_error')).fatal).toBe(false);
    expect(descreverErroIa(erroApi(529, 'Overloaded', 'overloaded_error')).fatal).toBe(false);
    expect(descreverErroIa(erroApi(500, 'Internal server error', 'api_error')).fatal).toBe(false);
  });

  it('erro comum do nosso código mantém a mensagem', () => {
    expect(descreverErroIa(new Error('boom'))).toEqual({ fatal: false, codigo: null, mensagem: 'boom' });
  });

  it('aceita valores que não são Error', () => {
    expect(descreverErroIa('falhou feio').mensagem).toBe('falhou feio');
    expect(descreverErroIa(null)).toEqual({ fatal: false, codigo: null, mensagem: '' });
    expect(descreverErroIa(undefined).mensagem).toBe('');
  });
});

describe('mensagemDeErroIa', () => {
  it('traduz erro fatal, mantém a mensagem dos demais e cai no padrão se não houver texto', () => {
    expect(mensagemDeErroIa(erroApi(400, LIMITE_DO_WORKSPACE), 'padrão')).toContain('limite de uso da API da Claude');
    expect(mensagemDeErroIa(new Error('algo'), 'padrão')).toBe('algo');
    expect(mensagemDeErroIa(new Error(''), 'padrão')).toBe('padrão');
    expect(mensagemDeErroIa(undefined, 'padrão')).toBe('padrão');
  });
});

describe('FalhaFatalDaIaError', () => {
  it('carrega mensagem e código', () => {
    const erro = new FalhaFatalDaIaError('acabou o limite', 'ia_limite_atingido');

    expect(erro).toBeInstanceOf(Error);
    expect(erro.name).toBe('FalhaFatalDaIaError');
    expect(erro.message).toBe('acabou o limite');
    expect(erro.codigo).toBe('ia_limite_atingido');
  });
});
