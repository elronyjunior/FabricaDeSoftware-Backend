// "state" do OAuth do GitHub: valor aleatório, de uso único e com validade curta,
// que liga a volta do GitHub (callback) ao usuário que iniciou a conexão.
//
// O callback é aberto pelo navegador, sem o header Authorization, então a única
// proteção dele é este state: sem ele (ou com ele vencido/já usado) ninguém
// consegue gravar uma conexão. Fica só em memória, como service/ai/jobStore.js:
// vive 10 minutos e some se o servidor reiniciar (a pessoa só clica em conectar
// de novo). Com mais de uma instância do servidor, o callback precisaria cair na
// mesma instância que gerou o state.

const crypto = require('crypto');

const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRADAS = 1000;
const TAMANHO_STATE_BYTES = 32;

// state -> { usuarioId, expiraEm }. O Map mantém a ordem de inserção e o TTL é
// fixo, então as entradas já ficam ordenadas por validade: as mais antigas (que
// são as primeiras a vencer) estão sempre no começo.
const estados = new Map();

// Limpeza preguiçosa (sem timer): a cada novo state, joga fora o que já venceu.
function descartarVencidos(agora) {
  for (const [state, entrada] of estados) {
    if (entrada.expiraEm > agora) break;
    estados.delete(state);
  }
}

function criarState(usuarioId) {
  const agora = Date.now();
  descartarVencidos(agora);

  // Teto de entradas: se alguém (ou um bug) pedir states sem parar, descartamos
  // os mais antigos em vez de deixar a memória crescer.
  while (estados.size >= MAX_ENTRADAS) {
    estados.delete(estados.keys().next().value);
  }

  const state = crypto.randomBytes(TAMANHO_STATE_BYTES).toString('base64url');
  estados.set(state, { usuarioId, expiraEm: agora + TTL_MS });
  return state;
}

// Devolve o id do usuário dono do state, ou null se ele não existe, já foi
// usado ou venceu. Uso único: o state é removido na primeira tentativa, mesmo
// que esteja vencido.
function consumirState(state) {
  if (typeof state !== 'string' || !state) return null;

  const entrada = estados.get(state);
  if (!entrada) return null;

  estados.delete(state);
  if (entrada.expiraEm <= Date.now()) return null;

  return entrada.usuarioId;
}

// Quantidade de states guardados (inclui os vencidos ainda não descartados).
function tamanho() {
  return estados.size;
}

module.exports = { criarState, consumirState, tamanho, TTL_MS, MAX_ENTRADAS };
