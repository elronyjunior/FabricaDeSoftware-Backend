// Laço de "ferramentas" (tool use) da API do Claude, independente do SDK:
// quem chama entrega `enviar(params)` (que faz a requisição e devolve a
// mensagem final) e `executar(nome, entrada)` (que roda a ferramenta aqui no
// servidor). Assim o laço é testável sem rede.
//
//   requisição -> IA pede ferramentas (stop_reason 'tool_use') -> executamos
//   -> devolvemos os resultados -> nova requisição -> ... -> resposta final
//
// Regras:
// - Só o texto da ÚLTIMA resposta vale como resultado: o que a IA escreve antes
//   de pedir uma leitura ("vou ler o arquivo X") não entra no arquivo gerado.
// - Teto de rodadas: passado o limite, as ferramentas pedidas recebem um erro
//   dizendo para escrever a resposta já, e a IA tem UMA última chance.
// - Cache do prompt: o prefixo fixo (ferramentas, system e o primeiro bloco do
//   usuário) já vem marcado por quem chama; aqui só mantemos um marcador móvel
//   no fim da conversa, para cada rodada reaproveitar a anterior. A API aceita
//   no máximo 4 marcadores por requisição.

const MAX_RODADAS_PADRAO = 3;
const MSG_LIMITE =
  'Limite de leituras atingido. Não peça mais ferramentas: escreva agora a resposta final com o que você já tem.';

// Soma o `usage` de cada resposta (os campos de cache podem vir ausentes).
function somarUso(total, uso) {
  if (!uso) return total;
  for (const campo of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) {
    total[campo] = (total[campo] || 0) + (Number(uso[campo]) || 0);
  }
  return total;
}

function usoVazio() {
  return { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
}

// Cópia das mensagens com o marcador de cache SÓ no último bloco da última
// mensagem do usuário (os marcadores das rodadas anteriores saem, para não
// passar de 4 no total). Não altera o array original.
function comMarcadorMovel(mensagens) {
  const copia = mensagens.map((m) => ({ ...m, content: Array.isArray(m.content) ? m.content.map((b) => ({ ...b })) : m.content }));
  for (let i = 1; i < copia.length; i += 1) {
    const msg = copia[i];
    if (msg.role === 'user' && Array.isArray(msg.content)) {
      for (const bloco of msg.content) delete bloco.cache_control;
    }
  }
  const ultima = copia[copia.length - 1];
  if (copia.length > 1 && ultima.role === 'user' && Array.isArray(ultima.content) && ultima.content.length > 0) {
    ultima.content[ultima.content.length - 1].cache_control = { type: 'ephemeral' };
  }
  return copia;
}

function textoDe(mensagem) {
  return (mensagem.content || [])
    .filter((bloco) => bloco.type === 'text')
    .map((bloco) => bloco.text)
    .join('');
}

function resultadoDaFerramenta(bloco, conteudo, erro) {
  return {
    type: 'tool_result',
    tool_use_id: bloco.id,
    content: String(conteudo),
    ...(erro ? { is_error: true } : {}),
  };
}

// params: o corpo da requisição SEM `messages` de ferramentas (model, system,
// tools, max_tokens...). mensagens: a conversa inicial.
// Devolve { texto, stopReason, usage, chamadas, leituras: [{ nome, entrada }] }.
async function executarComFerramentas({ enviar, params, mensagens, executar, maxRodadas = MAX_RODADAS_PADRAO }) {
  const conversa = [...mensagens];
  const usage = usoVazio();
  const leituras = [];
  let chamadas = 0;

  for (let rodada = 0; ; rodada += 1) {
    const resposta = await enviar({ ...params, messages: comMarcadorMovel(conversa) });
    chamadas += 1;
    somarUso(usage, resposta.usage);

    const pedidos = (resposta.content || []).filter((bloco) => bloco.type === 'tool_use');
    if (resposta.stop_reason !== 'tool_use' || pedidos.length === 0) {
      return { texto: textoDe(resposta), stopReason: resposta.stop_reason, usage, chamadas, leituras };
    }

    const passouDoLimite = rodada >= maxRodadas;
    const resultados = [];
    for (const pedido of pedidos) {
      if (passouDoLimite) {
        resultados.push(resultadoDaFerramenta(pedido, MSG_LIMITE, true));
        continue;
      }
      leituras.push({ nome: pedido.name, entrada: pedido.input });
      try {
        resultados.push(resultadoDaFerramenta(pedido, await executar(pedido.name, pedido.input || {})));
      } catch (erro) {
        resultados.push(resultadoDaFerramenta(pedido, erro?.message || 'Falha ao executar a ferramenta.', true));
      }
    }

    conversa.push({ role: 'assistant', content: resposta.content });
    conversa.push({ role: 'user', content: resultados });

    // Depois do aviso de limite, a IA tem só esta última resposta: se ainda
    // assim pedir ferramenta, devolvemos o que houver de texto.
    if (passouDoLimite) {
      const final = await enviar({ ...params, messages: comMarcadorMovel(conversa) });
      chamadas += 1;
      somarUso(usage, final.usage);
      return { texto: textoDe(final), stopReason: final.stop_reason, usage, chamadas, leituras };
    }
  }
}

module.exports = { executarComFerramentas, somarUso, usoVazio, comMarcadorMovel, MSG_LIMITE, MAX_RODADAS_PADRAO };
