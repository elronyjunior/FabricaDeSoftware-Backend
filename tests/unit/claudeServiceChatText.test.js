// chatText com o SDK da Anthropic MOCKADO (nenhuma chamada real/paga).
// O módulo lê a chave de config/env ao ser carregado, então cada teste define
// o ambiente ANTES de carregar claudeService (jest.resetModules + require).

function carregarClaudeService({ chave, resposta, erro } = {}) {
  jest.resetModules();

  if (chave === undefined) {
    delete process.env.Claude_API;
  } else {
    process.env.Claude_API = chave;
  }

  const stream = jest.fn(() => ({
    finalMessage: async () => {
      if (erro) throw erro;
      return resposta;
    },
  }));

  jest.doMock('@anthropic-ai/sdk', () => jest.fn().mockImplementation(() => ({ messages: { stream } })));

  const servico = require('../../service/ai/claudeService');
  return { ...servico, stream };
}

describe('chatText', () => {
  const chaveOriginal = process.env.Claude_API;

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.dontMock('@anthropic-ai/sdk');
    if (chaveOriginal === undefined) delete process.env.Claude_API;
    else process.env.Claude_API = chaveOriginal;
  });

  it('devolve o texto, o stop_reason e o uso', async () => {
    const { chatText } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: {
        content: [{ type: 'text', text: 'const a = 1;\n' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    });

    const resultado = await chatText({ system: 'sys', user: 'oi' });

    expect(resultado).toEqual({
      texto: 'const a = 1;\n',
      stopReason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 5 },
      leituras: [],
    });
  });

  it('com userFixo/userVariavel marca o system e a parte fixa para cache, e soma o uso em onUso', async () => {
    const { chatText, stream } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: {
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 900 },
      },
    });
    const onUso = jest.fn();

    await chatText({ system: 'sys', userFixo: 'FIXO', userVariavel: 'VARIAVEL', onUso });

    const corpo = stream.mock.calls[0][0];
    expect(corpo.system).toEqual([{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }]);
    expect(corpo.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'FIXO', cache_control: { type: 'ephemeral' } },
          { type: 'text', text: 'VARIAVEL' },
        ],
      },
    ]);
    expect(corpo.tools).toBeUndefined();
    expect(onUso).toHaveBeenCalledWith({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 900 }, 1);
  });

  it('com ferramentas, envia as definições e executa o que a IA pedir antes da resposta final', async () => {
    jest.resetModules();
    process.env.Claude_API = 'chave-falsa';
    const respostas = [
      {
        content: [
          { type: 'text', text: 'Vou ler.' },
          { type: 'tool_use', id: 't1', name: 'ler_arquivo', input: { caminho: 'a.js' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 100, output_tokens: 10 },
      },
      { content: [{ type: 'text', text: 'conteudo final' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 20 } },
    ];
    const stream = jest.fn(() => ({ finalMessage: async () => respostas.shift() }));
    jest.doMock('@anthropic-ai/sdk', () => jest.fn().mockImplementation(() => ({ messages: { stream } })));
    const { chatText } = require('../../service/ai/claudeService');
    const executarFerramenta = jest.fn(async () => 'export const a = 1;');
    const ferramentas = [{ name: 'ler_arquivo', description: 'x', input_schema: { type: 'object', properties: {} } }];

    const resultado = await chatText({ system: 'sys', userFixo: 'F', userVariavel: 'V', ferramentas, executarFerramenta });

    expect(stream).toHaveBeenCalledTimes(2);
    expect(stream.mock.calls[0][0].tools).toBe(ferramentas);
    expect(executarFerramenta).toHaveBeenCalledWith('ler_arquivo', { caminho: 'a.js' });
    expect(resultado.texto).toBe('conteudo final'); // o "Vou ler." da primeira rodada não entra
    expect(resultado.usage).toEqual({
      input_tokens: 105,
      output_tokens: 30,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    });
    expect(resultado.leituras).toEqual([{ nome: 'ler_arquivo', entrada: { caminho: 'a.js' } }]);
  });

  it('junta só os blocos de texto da resposta', async () => {
    const { chatText } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: {
        content: [
          { type: 'text', text: 'parte 1 ' },
          { type: 'tool_use', id: 'x', name: 'y', input: {} },
          { type: 'text', text: 'parte 2' },
        ],
        stop_reason: 'end_turn',
      },
    });

    const { texto } = await chatText({ system: 's', user: 'u' });

    expect(texto).toBe('parte 1 parte 2');
  });

  it('repassa o stop_reason "max_tokens" para o chamador decidir', async () => {
    const { chatText } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: { content: [{ type: 'text', text: 'const a = ' }], stop_reason: 'max_tokens' },
    });

    const { stopReason } = await chatText({ system: 's', user: 'u', maxTokens: 10 });

    expect(stopReason).toBe('max_tokens');
  });

  it('monta a requisição: system, mensagem do usuário, esforço e limite de tokens (sem temperature)', async () => {
    const { chatText, stream } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: { content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn' },
    });

    await chatText({ system: 'instruções', user: 'faça isso', temperature: 0.1, maxTokens: 123 });

    expect(stream).toHaveBeenCalledTimes(1);
    const corpo = stream.mock.calls[0][0];
    expect(corpo).toMatchObject({
      system: 'instruções',
      messages: [{ role: 'user', content: 'faça isso' }],
      output_config: { effort: 'low' },
      max_tokens: 123,
    });
    // Os modelos atuais recusam temperature com erro 400.
    expect(corpo).not.toHaveProperty('temperature');
  });

  it('ignora o bloco de pensamento e devolve só o texto', async () => {
    const { chatText } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: {
        content: [
          { type: 'thinking', thinking: '', signature: 'abc' },
          { type: 'text', text: 'conteúdo' },
        ],
        stop_reason: 'end_turn',
      },
    });

    const { texto } = await chatText({ system: 's', user: 'u' });
    expect(texto).toBe('conteúdo');
  });

  it('chatJson lê o JSON mesmo quando a resposta começa com pensamento', async () => {
    const { chatJson, stream } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: {
        content: [
          { type: 'thinking', thinking: '', signature: 'abc' },
          { type: 'text', text: '{"ok": true}' },
        ],
        stop_reason: 'end_turn',
      },
    });
    jest.spyOn(console, 'time').mockImplementation(() => {});
    jest.spyOn(console, 'timeEnd').mockImplementation(() => {});

    await expect(chatJson({ system: 's', user: 'u', temperature: 0.4 })).resolves.toEqual({ ok: true });
    expect(stream.mock.calls[0][0]).not.toHaveProperty('temperature');
  });

  it('usa o modelo padrão, ou o informado quando houver', async () => {
    const { chatText, stream } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: { content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn' },
    });

    await chatText({ system: 's', user: 'u' });
    await chatText({ system: 's', user: 'u', model: 'modelo-rapido' });

    expect(typeof stream.mock.calls[0][0].model).toBe('string');
    expect(stream.mock.calls[0][0].model).not.toBe('modelo-rapido');
    expect(stream.mock.calls[1][0].model).toBe('modelo-rapido');
  });

  it('aceita o histórico completo em "messages"', async () => {
    const { chatText, stream } = carregarClaudeService({
      chave: 'chave-falsa',
      resposta: { content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn' },
    });
    const messages = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
    ];

    await chatText({ system: 's', messages });

    expect(stream.mock.calls[0][0].messages).toBe(messages);
  });

  it('sem chave da Claude configurada, falha sem chamar a API', async () => {
    const { chatText, stream } = carregarClaudeService({ chave: '' });

    await expect(chatText({ system: 's', user: 'u' })).rejects.toThrow('Claude_API não configurada');
    expect(stream).not.toHaveBeenCalled();
  });

  it('propaga o erro da API (o chamador decide se tenta de novo)', async () => {
    const { chatText } = carregarClaudeService({ chave: 'chave-falsa', erro: new Error('429 rate limit') });

    await expect(chatText({ system: 's', user: 'u' })).rejects.toThrow('429 rate limit');
  });
});
