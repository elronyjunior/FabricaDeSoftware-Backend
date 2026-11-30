const Anthropic = require('@anthropic-ai/sdk');
const { claudeApiKey, claudeModel, claudeEffort } = require('../../config/env');
const { parseJsonFromAi } = require('./jsonParser');

const { executarComFerramentas } = require('./loopFerramentas');

const anthropic = new Anthropic({ apiKey: claudeApiKey });

// Campos comuns a toda requisição. Os modelos atuais (Sonnet 5 em diante)
// recusam `temperature` com erro 400, por isso o parâmetro `temperature` das
// funções abaixo é aceito mas não é mais enviado à API.
function camposDoModelo(model) {
  return { model: model || claudeModel, output_config: { effort: claudeEffort } };
}

// Com pensamento adaptativo a resposta pode começar com um bloco `thinking`:
// o texto tem que ser lido pelos blocos do tipo 'text', não pela posição.
function textoDaResposta(response) {
  return (response.content || [])
    .filter((bloco) => bloco.type === 'text')
    .map((bloco) => bloco.text)
    .join('');
}

// `system` como bloco marcado para cache: quando o mesmo system se repete em
// várias chamadas seguidas (geração de código), as seguintes leem do cache.
function systemComCache(system) {
  if (!system || typeof system !== 'string') return system;
  return [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
}

async function requestOnce({ system, messages, temperature, maxTokens, onUso, cache }) {
  console.log('🚀 Iniciando requisição (streaming) para a API do Claude...');
  console.time('⏳ Tempo total da API do Claude');
  const stream = anthropic.messages.stream({
    ...camposDoModelo(),
    max_tokens: maxTokens,
    system: cache ? systemComCache(system) : system,
    messages,
  });
  const response = await stream.finalMessage();
  console.timeEnd('⏳ Tempo total da API do Claude');
  if (onUso) onUso(response.usage, 1);

  const content = textoDaResposta(response);
  console.log(`📊 Tamanho da resposta bruta do Claude: ${content ? content.length : 0} caracteres`);

  if (response.stop_reason === 'max_tokens') {
    console.warn('⚠️  Resposta da IA truncada (max_tokens atingido). Tentando reparar JSON...');
  }

  return content;
}

async function streamAndParse({ system, messages, temperature, maxTokens, onUso, cache }) {
  if (!claudeApiKey) {
    throw new Error('Claude_API não configurada no .env');
  }

  const content = await requestOnce({ system, messages, temperature, maxTokens, onUso, cache });

  try {
    return parseJsonFromAi(content);
  } catch (parseError) {
    // Às vezes o modelo devolve um JSON internamente inválido (ex: aspas não
    // escapadas no meio de uma string) - não é truncamento, então o reparo
    // de parseJsonFromAi não ajuda. Uma segunda tentativa do zero costuma
    // resolver, já que é variação de amostragem, não um erro determinístico
    // do prompt. Só tentamos uma vez a mais - se falhar de novo, propaga.
    console.warn('⚠️  JSON da IA malformado mesmo após reparo, tentando novamente do zero:', parseError.message);
    const retryContent = await requestOnce({ system, messages, temperature, maxTokens, onUso, cache });
    return parseJsonFromAi(retryContent);
  }
}

// onUso(usage, chamadas): opcional, recebe o `usage` de cada requisição feita
// (inclusive a segunda tentativa), para quem quer somar o gasto de tokens.
async function chatJson({ system, user, temperature = 0.4, maxTokens = 16000, onUso }) {
  return streamAndParse({
    system,
    messages: [{ role: 'user', content: user }],
    temperature,
    maxTokens,
    onUso,
  });
}

// Igual a chatJson, mas aceita o histórico completo da conversa (várias
// mensagens user/assistant) em vez de um único turno. O Claude não tem
// sessão própria - "lembrar" significa reenviar tudo que já foi dito a cada
// chamada. Quem monta e guarda esse histórico é o chamador (ver
// chatSessionStore.js); esta função só fala com a API.
async function chatJsonConversation({ system, messages, temperature = 0.4, maxTokens = 16000 }) {
  return streamAndParse({ system, messages, temperature, maxTokens });
}

// Texto livre, sem JSON: usado para gerar o conteúdo de arquivos de código.
// Código dentro de uma string JSON quebra por aspas/quebras de linha mal
// escapadas (o mesmo problema dos rótulos do Mermaid), então aqui a saída da
// IA é o próprio arquivo. Devolve também o stop_reason: 'max_tokens' significa
// que o arquivo foi cortado no meio e o chamador decide o que fazer.
//
// Pode rodar várias vezes em paralelo (por isso não usa console.time, que
// avisa quando o mesmo rótulo é reutilizado) e aceita um modelo próprio, para
// permitir um modelo mais rápido só na geração de código (CLAUDE_MODEL_CODEGEN).
//
// Opcionais da geração de código:
// - userFixo + userVariavel: a mensagem do usuário em dois blocos; o fixo
//   (igual em todas as chamadas do projeto) vai marcado para cache, e o system
//   também. Sem eles, usa `user` como antes.
// - ferramentas + executarFerramenta: a IA pode pedir leituras (tool use) antes
//   de responder; o laço fica em loopFerramentas.js (teto em maxRodadas).
// - onUso(usage, chamadas): recebe o gasto de tokens somado da chamada.
async function chatText({
  system,
  user,
  userFixo,
  userVariavel,
  messages,
  temperature = 0.2,
  maxTokens = 8000,
  model,
  rotulo = 'texto',
  ferramentas,
  executarFerramenta,
  maxRodadas,
  onUso,
}) {
  if (!claudeApiKey) {
    throw new Error('Claude_API não configurada no .env');
  }

  const comCache = typeof userFixo === 'string';
  const mensagens =
    messages ||
    (comCache
      ? [
          {
            role: 'user',
            content: [
              { type: 'text', text: userFixo, cache_control: { type: 'ephemeral' } },
              { type: 'text', text: userVariavel || '' },
            ],
          },
        ]
      : [{ role: 'user', content: user }]);

  const params = {
    ...camposDoModelo(model),
    max_tokens: maxTokens,
    system: comCache ? systemComCache(system) : system,
    ...(Array.isArray(ferramentas) && ferramentas.length > 0 ? { tools: ferramentas } : {}),
  };
  const enviar = (corpo) => anthropic.messages.stream(corpo).finalMessage();

  const inicio = Date.now();
  const resultado =
    params.tools && executarFerramenta
      ? await executarComFerramentas({ enviar, params, mensagens, executar: executarFerramenta, maxRodadas })
      : await enviar({ ...params, messages: mensagens }).then((response) => ({
          texto: textoDaResposta(response),
          stopReason: response.stop_reason,
          usage: response.usage,
          chamadas: 1,
          leituras: [],
        }));

  const segundos = ((Date.now() - inicio) / 1000).toFixed(1);
  const cache = resultado.usage?.cache_read_input_tokens ? `, cache lido: ${resultado.usage.cache_read_input_tokens} tokens` : '';
  const leituras = resultado.leituras.length ? `, ${resultado.leituras.length} leitura(s)` : '';
  console.log(
    `📝 [${rotulo}] ${resultado.texto.length} caracteres em ${segundos}s (stop_reason: ${resultado.stopReason}${leituras}${cache})`
  );
  if (onUso) onUso(resultado.usage, resultado.chamadas);

  return {
    texto: resultado.texto,
    stopReason: resultado.stopReason,
    usage: resultado.usage,
    leituras: resultado.leituras,
  };
}

module.exports = { chatJson, chatJsonConversation, chatText };
