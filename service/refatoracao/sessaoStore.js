// Sessões de refatoração: em memória (como jobStore/chatSessionStore), sem
// histórico salvo no banco. Cada sessão guarda a cópia de trabalho dos arquivos
// de UMA versão do código, as propostas da IA e as mudanças já aceitas (que
// viram commits ao concluir). Expira depois de 2 h sem uso.

const { randomUUID } = require('crypto');

const TTL_MS = 2 * 60 * 60 * 1000;
const VARREDURA_MS = 10 * 60 * 1000;
const MAX_SESSOES_POR_USUARIO = 5;

const sessoes = new Map();

class ErroRefatoracao extends Error {
  constructor(message, { status = 400, codigo = 'refatoracao_invalida' } = {}) {
    super(message);
    this.name = 'ErroRefatoracao';
    this.status = status;
    this.codigo = codigo;
  }
}

function varrer(agora = Date.now()) {
  for (const [id, sessao] of sessoes) {
    if (sessao.expiraEm <= agora) sessoes.delete(id);
  }
}
setInterval(varrer, VARREDURA_MS).unref();

// `arquivos`: [{ caminho, linguagem, descricao, conteudo, status, aviso?, erro? }]
// da versão base. `base`: o conteudo_json da versão (sem os arquivos e sem o
// repositório, que vem à parte em `repositorio`).
function criarSessao({ usuarioId, documentoId, projetoId, projetoNome, projetoTipo, base, arquivos, repositorio }) {
  varrer();
  const doUsuario = [...sessoes.values()]
    .filter((s) => s.usuarioId === usuarioId)
    .sort((a, b) => a.usadaEm - b.usadaEm);
  // Passou do teto: a sessão mais antiga do usuário sai (ele abriu outra aba).
  while (doUsuario.length >= MAX_SESSOES_POR_USUARIO) sessoes.delete(doUsuario.shift().id);

  const agora = Date.now();
  const sessao = {
    id: randomUUID(),
    usuarioId,
    documentoId,
    projetoId,
    projetoNome: projetoNome ?? null,
    projetoTipo: projetoTipo ?? null,
    base,
    arquivos: new Map(arquivos.map((a) => [a.caminho, { ...a }])),
    // Como a versão base estava (para saber o que existe no repositório remoto).
    arquivosBase: arquivos.map((a) => ({ caminho: a.caminho, status: a.status || 'ok' })),
    // Repositório do GitHub da versão base (ou null): destino dos commits.
    baseRepositorio: repositorio && typeof repositorio === 'object' && !Array.isArray(repositorio) ? repositorio : null,
    regrasAlteradas: [],
    // Caminhos que a refatoração mexeu (o status antigo de falha deixa de valer).
    tocados: new Set(),
    removidos: new Set(),
    pedidos: new Map(),
    propostas: new Map(),
    mudancas: [],
    pedidoAtivo: null,
    concluindo: false,
    concluida: false,
    criadaEm: agora,
    usadaEm: agora,
    expiraEm: agora + TTL_MS,
  };
  sessoes.set(sessao.id, sessao);
  return sessao;
}

// Lança 404 tanto para sessão inexistente quanto de outro usuário (não revela
// que a sessão existe).
function obterSessao(id, usuarioId) {
  const sessao = sessoes.get(id);
  if (!sessao || sessao.expiraEm <= Date.now() || sessao.usuarioId !== usuarioId) {
    if (sessao && sessao.expiraEm <= Date.now()) sessoes.delete(id);
    throw new ErroRefatoracao('A sessão de refatoração expirou ou não existe. Abra a refatoração de novo.', {
      status: 404,
      codigo: 'sessao_nao_encontrada',
    });
  }
  const agora = Date.now();
  sessao.usadaEm = agora;
  sessao.expiraEm = agora + TTL_MS;
  return sessao;
}

function removerSessao(id) {
  return sessoes.delete(id);
}

// Para testes.
function limparSessoes() {
  sessoes.clear();
}

module.exports = {
  ErroRefatoracao,
  criarSessao,
  obterSessao,
  removerSessao,
  limparSessoes,
  TTL_MS,
  MAX_SESSOES_POR_USUARIO,
};
