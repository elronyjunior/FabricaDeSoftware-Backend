// Laço de ferramentas (tool use) sem rede: `enviar` é uma função falsa que
// devolve respostas prontas, na ordem.
const { executarComFerramentas, comMarcadorMovel, MSG_LIMITE } = require('../../service/ai/loopFerramentas');

function respostaTexto(texto, usage = { input_tokens: 1, output_tokens: 1 }) {
  return { content: [{ type: 'text', text: texto }], stop_reason: 'end_turn', usage };
}

function respostaFerramenta(id, nome, entrada, usage = { input_tokens: 1, output_tokens: 1 }) {
  return {
    content: [{ type: 'tool_use', id, name: nome, input: entrada }],
    stop_reason: 'tool_use',
    usage,
  };
}

function enviarEmSequencia(respostas) {
  const fila = [...respostas];
  return jest.fn(async () => fila.shift());
}

const PARAMS = { model: 'modelo', max_tokens: 100, tools: [{ name: 'ler_arquivo' }] };
const INICIAL = [{ role: 'user', content: [{ type: 'text', text: 'FIXO', cache_control: { type: 'ephemeral' } }] }];

describe('executarComFerramentas', () => {
  it('sem pedido de ferramenta, devolve a primeira resposta', async () => {
    const enviar = enviarEmSequencia([respostaTexto('arquivo')]);
    const executar = jest.fn();

    const r = await executarComFerramentas({ enviar, params: PARAMS, mensagens: INICIAL, executar });

    expect(r.texto).toBe('arquivo');
    expect(r.chamadas).toBe(1);
    expect(executar).not.toHaveBeenCalled();
  });

  it('executa as ferramentas pedidas, devolve os resultados e soma o uso de todas as rodadas', async () => {
    const enviar = enviarEmSequencia([
      respostaFerramenta('t1', 'ler_arquivo', { caminho: 'a.js' }, { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 80 }),
      respostaTexto('final', { input_tokens: 10, output_tokens: 50, cache_read_input_tokens: 90 }),
    ]);
    const executar = jest.fn(async () => 'CONTEUDO DE a.js');

    const r = await executarComFerramentas({ enviar, params: PARAMS, mensagens: INICIAL, executar });

    expect(r.texto).toBe('final');
    expect(r.chamadas).toBe(2);
    expect(r.usage).toEqual({ input_tokens: 110, output_tokens: 55, cache_creation_input_tokens: 0, cache_read_input_tokens: 170 });
    expect(r.leituras).toEqual([{ nome: 'ler_arquivo', entrada: { caminho: 'a.js' } }]);

    const segunda = enviar.mock.calls[1][0];
    expect(segunda.tools).toBe(PARAMS.tools);
    expect(segunda.messages).toHaveLength(3);
    expect(segunda.messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't1', content: 'CONTEUDO DE a.js' });
  });

  it('erro da ferramenta volta para a IA como is_error, sem derrubar a chamada', async () => {
    const enviar = enviarEmSequencia([respostaFerramenta('t1', 'ler_arquivo', { caminho: 'x' }), respostaTexto('final')]);
    const executar = jest.fn(async () => {
      throw new Error('O arquivo "x" não existe no projeto.');
    });

    const r = await executarComFerramentas({ enviar, params: PARAMS, mensagens: INICIAL, executar });

    expect(r.texto).toBe('final');
    const resultado = enviar.mock.calls[1][0].messages[2].content[0];
    expect(resultado).toMatchObject({ is_error: true, content: 'O arquivo "x" não existe no projeto.' });
  });

  it('passado o teto de rodadas, responde com o aviso de limite e dá uma última chance', async () => {
    const enviar = enviarEmSequencia([
      respostaFerramenta('t1', 'ler_arquivo', { caminho: 'a' }),
      respostaFerramenta('t2', 'ler_arquivo', { caminho: 'b' }),
      respostaTexto('escrito sem mais leituras'),
    ]);
    const executar = jest.fn(async () => 'ok');

    const r = await executarComFerramentas({ enviar, params: PARAMS, mensagens: INICIAL, executar, maxRodadas: 1 });

    expect(executar).toHaveBeenCalledTimes(1); // só a primeira leitura roda
    expect(r.texto).toBe('escrito sem mais leituras');
    expect(r.chamadas).toBe(3);
    const aviso = enviar.mock.calls[2][0].messages[4].content[0];
    expect(aviso).toMatchObject({ tool_use_id: 't2', is_error: true, content: MSG_LIMITE });
  });

  it('se a IA insistir em ferramentas depois do limite, devolve o texto que houver', async () => {
    const enviar = enviarEmSequencia([
      respostaFerramenta('t1', 'ler_arquivo', {}),
      respostaFerramenta('t2', 'ler_arquivo', {}),
      respostaFerramenta('t3', 'ler_arquivo', {}),
    ]);

    const r = await executarComFerramentas({ enviar, params: PARAMS, mensagens: INICIAL, executar: async () => 'ok', maxRodadas: 1 });

    expect(r.texto).toBe('');
    expect(r.stopReason).toBe('tool_use');
    expect(enviar).toHaveBeenCalledTimes(3);
  });
});

describe('comMarcadorMovel', () => {
  it('mantém o marcador da primeira mensagem e deixa só UM marcador móvel, no fim', () => {
    const conversa = [
      INICIAL[0],
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'x', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a', cache_control: { type: 'ephemeral' } }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'x', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: 'b' }] },
    ];

    const copia = comMarcadorMovel(conversa);

    expect(copia[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(copia[2].content[0].cache_control).toBeUndefined();
    expect(copia[4].content[0].cache_control).toEqual({ type: 'ephemeral' });
    // não altera o original
    expect(conversa[2].content[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(conversa[4].content[0].cache_control).toBeUndefined();
  });
});
