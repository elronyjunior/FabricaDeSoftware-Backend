// Versão dos commits da refatoração, no padrão do repositório do app: o título
// do commit é só "vX.Y.Z" e o corpo é um parágrafo em português. A próxima
// versão parte do último título vX.Y.Z do branch; sem nenhum, a geração inicial
// conta como v0.1.0. Cada commit soma 1 no patch.

const PADRAO_VERSAO = /^v(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?![\w.])/;
const VERSAO_INICIAL = { major: 0, minor: 1, patch: 0 };

function lerVersao(mensagem) {
  if (typeof mensagem !== 'string') return null;
  const titulo = mensagem.split('\n')[0].trim();
  const achou = PADRAO_VERSAO.exec(titulo);
  if (!achou) return null;
  return { major: Number(achou[1]), minor: Number(achou[2]), patch: Number(achou[3]) };
}

// `mensagens`: do commit mais recente para o mais antigo.
function ultimaVersao(mensagens) {
  for (const mensagem of mensagens || []) {
    const versao = lerVersao(mensagem);
    if (versao) return versao;
  }
  return null;
}

function formatar({ major, minor, patch }) {
  return `v${major}.${minor}.${patch}`;
}

// As próximas `quantidade` versões depois da última encontrada.
function proximasVersoes(mensagens, quantidade) {
  const base = ultimaVersao(mensagens) || VERSAO_INICIAL;
  return Array.from({ length: quantidade }, (_, i) => formatar({ ...base, patch: base.patch + i + 1 }));
}

// Mensagem completa: título "vX.Y.Z", linha em branco e o parágrafo.
function mensagemDoCommit(versao, { titulo, descricao }) {
  const partes = [titulo, descricao]
    .map((texto) => (typeof texto === 'string' ? texto.trim() : ''))
    .filter(Boolean)
    .map((texto) => (/[.!?]$/.test(texto) ? texto : `${texto}.`));
  return partes.length > 0 ? `${versao}\n\n${partes.join(' ')}` : versao;
}

module.exports = { lerVersao, ultimaVersao, proximasVersoes, mensagemDoCommit, VERSAO_INICIAL };
