// Classificação dos erros da API da Claude (SDK @anthropic-ai/sdk).
//
// O SDK lança APIError com `status` (HTTP) e `error` (o corpo já em objeto):
//   { type: 'error', error: { type: 'invalid_request_error', message: '...' } }
// e uma `message` no formato '400 {"type":"error",...}' - texto que não deve
// chegar ao usuário.
//
// Alguns erros são do ACESSO à API e não de uma requisição isolada: limite de
// gastos do workspace atingido, créditos acabados, chave inválida/revogada.
// Repetir a chamada, ou seguir chamando para os próximos arquivos, só produz
// mais falhas iguais - quem está gerando muitas chamadas deve parar na hora e
// mostrar uma mensagem que diga o que fazer. Num teste real, o limite de gastos
// do workspace estourou no meio de uma geração e os arquivos restantes viraram
// "falhou" com o JSON cru do erro.

const PADRAO_LIMITE_OU_CREDITO =
  /usage limits?|spend(?:ing)? limits?|credit balance|billing|out of credits|insufficient (?:funds|credits?)/i;

// A frase legível que a API devolve dentro do corpo do erro, se houver.
function mensagemDaApi(erro) {
  const texto = erro?.error?.error?.message ?? erro?.error?.message;
  return typeof texto === 'string' && texto.trim() ? texto.trim() : null;
}

// { fatal, codigo, mensagem }:
//   fatal    - true se continuar chamando a API não adianta (cota, créditos, chave)
//   codigo   - 'ia_limite_atingido' | 'ia_nao_autorizada' | null
//   mensagem - texto em português (ou a frase da API / mensagem do erro, nos demais casos)
function descreverErroIa(erro) {
  const status = erro?.status;
  const daApi = mensagemDaApi(erro);

  if ((status === 400 || status === 402) && PADRAO_LIMITE_OU_CREDITO.test(daApi || erro?.message || '')) {
    return {
      fatal: true,
      codigo: 'ia_limite_atingido',
      mensagem: `O limite de uso da API da Claude foi atingido${daApi ? ` (${daApi})` : ''}. Aumente o limite ou adicione créditos no console da Anthropic e tente novamente.`,
    };
  }

  if (status === 401) {
    return {
      fatal: true,
      codigo: 'ia_nao_autorizada',
      mensagem: 'A chave da API da Claude é inválida ou foi revogada. Confira a variável Claude_API no .env do servidor.',
    };
  }

  if (status === 403) {
    return {
      fatal: true,
      codigo: 'ia_nao_autorizada',
      mensagem: 'A chave da API da Claude não tem permissão para esta operação. Confira a chave configurada no servidor.',
    };
  }

  return {
    fatal: false,
    codigo: null,
    mensagem: daApi || erro?.message || (typeof erro === 'string' ? erro : ''),
  };
}

// Mensagem para mostrar ao usuário; `padrao` entra quando o erro não traz texto.
function mensagemDeErroIa(erro, padrao) {
  return descreverErroIa(erro).mensagem || padrao;
}

// Erro fatal já traduzido, para atravessar as camadas de código que
// normalmente engolem a falha de um arquivo e seguem com os outros.
class FalhaFatalDaIaError extends Error {
  constructor(mensagem, codigo) {
    super(mensagem);
    this.name = 'FalhaFatalDaIaError';
    this.codigo = codigo;
  }
}

module.exports = { descreverErroIa, mensagemDeErroIa, FalhaFatalDaIaError };
