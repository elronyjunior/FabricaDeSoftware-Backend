// Refatoração de código com IA: uma conversa sem histórico salvo sobre UMA
// versão do código. As regras ficam em service/refatoracao/; aqui só a casca
// HTTP (validação de entrada, dono da sessão e forma das respostas).

const pool = require('../../db');
const { validarConteudoDocumento } = require('../../service/documentos/validarConteudoDocumento');
const { TIPO_CODIGO_FONTE } = require('../../service/codegen/persistencia');
const { ErroRefatoracao, criarSessao, obterSessao, removerSessao } = require('../../service/refatoracao/sessaoStore');
const pedidos = require('../../service/refatoracao/pedidos');
const { concluirSessao, repositorioPublicado } = require('../../service/refatoracao/concluir');

function lerId(valor) {
  const numero = Number(valor);
  return Number.isInteger(numero) && numero > 0 ? numero : null;
}

function usuarioDe(req) {
  const id = req.user ? req.user.id : undefined;
  return id === undefined || id === null || id === '' ? null : id;
}

function responderErro(res, erro, contexto) {
  if (erro instanceof ErroRefatoracao) {
    return res.status(erro.status).json({ codigo: erro.codigo, message: erro.message });
  }
  console.error(`Erro na refatoração (${contexto}):`, erro);
  return res.status(500).json({ message: 'Erro interno na refatoração. Tente de novo.' });
}

// Envolve um handler que trabalha sobre uma sessão já validada.
function comSessao(contexto, fn) {
  return async (req, res) => {
    const usuarioId = usuarioDe(req);
    if (usuarioId === null) return res.status(401).json({ message: 'Usuário não identificado.' });
    try {
      const sessao = obterSessao(req.params.sessaoId, usuarioId);
      return await fn({ req, res, sessao, usuarioId });
    } catch (erro) {
      return responderErro(res, erro, contexto);
    }
  };
}

function estadoPublico(sessao) {
  return {
    sessao_id: sessao.id,
    documento_id: sessao.documentoId,
    arquivos: pedidos.arquivosPublicos(sessao),
    mudancas: sessao.mudancas.map(pedidos.mudancaPublica),
    pedido_ativo: sessao.pedidoAtivo,
    expira_em: new Date(sessao.expiraEm).toISOString(),
  };
}

// POST /api/codigo/:documentoId/refatoracao
exports.abrir = async (req, res) => {
  const usuarioId = usuarioDe(req);
  if (usuarioId === null) return res.status(401).json({ message: 'Usuário não identificado.' });
  const documentoId = lerId(req.params.documentoId);
  if (!documentoId) return res.status(404).json({ message: 'Documento não encontrado.' });

  try {
    const resultado = await pool.query(
      `SELECT d.id, d.projeto_id, d.tipo, d.conteudo_json, p.nome_projeto, p.tipo AS projeto_tipo
       FROM documentos d LEFT JOIN projetos p ON p.id = d.projeto_id
       WHERE d.id = $1`,
      [documentoId]
    );
    const documento = resultado.rows[0];
    if (!documento) return res.status(404).json({ message: 'Documento não encontrado.' });

    const conteudo = documento.conteudo_json;
    if (documento.tipo !== TIPO_CODIGO_FONTE || !conteudo || typeof conteudo !== 'object' || conteudo.formato !== 'codigo') {
      return res.status(400).json({
        codigo: 'nao_e_codigo',
        message: 'Só dá para refatorar documentos de código-fonte gerados pela IA.',
      });
    }
    const problema = validarConteudoDocumento(conteudo);
    if (problema) return res.status(400).json({ message: `Conteúdo do documento inválido: ${problema}` });

    const { arquivos, repositorio, ...base } = conteudo;
    const sessao = criarSessao({
      usuarioId,
      documentoId,
      projetoId: Number(documento.projeto_id),
      projetoNome: documento.nome_projeto,
      projetoTipo: documento.projeto_tipo,
      base,
      arquivos,
      repositorio: repositorio ?? null,
    });

    return res.status(201).json({
      ...estadoPublico(sessao),
      github: {
        repositorio: sessao.baseRepositorio
          ? { url: sessao.baseRepositorio.url, branch: sessao.baseRepositorio.branch || null }
          : null,
        // Os commits só sobem se a versão base terminou de ser publicada.
        pode_publicar: repositorioPublicado(sessao.baseRepositorio),
      },
    });
  } catch (erro) {
    return responderErro(res, erro, 'abrir');
  }
};

// GET /api/refatoracao/:sessaoId
exports.estado = comSessao('estado', async ({ res, sessao }) => res.json(estadoPublico(sessao)));

// GET /api/refatoracao/:sessaoId/arquivo?caminho=...
exports.arquivo = comSessao('arquivo', async ({ req, res, sessao }) => {
  const caminho = typeof req.query.caminho === 'string' ? req.query.caminho : '';
  const arquivo = sessao.arquivos.get(caminho);
  if (!arquivo) return res.status(404).json({ codigo: 'arquivo_nao_encontrado', message: 'Arquivo não encontrado.' });
  return res.json({
    caminho: arquivo.caminho,
    linguagem: arquivo.linguagem,
    conteudo: arquivo.conteudo,
    status: arquivo.status,
    tocado: sessao.tocados.has(arquivo.caminho),
  });
});

// POST /api/refatoracao/:sessaoId/pedidos { texto }
exports.novoPedido = comSessao('pedido', async ({ req, res, sessao }) => {
  const pedido = pedidos.iniciarPedido(sessao, req.body?.texto);
  return res.status(202).json(pedidos.pedidoPublico(sessao, pedido));
});

// GET /api/refatoracao/:sessaoId/pedidos/:pedidoId
exports.statusPedido = comSessao('status', async ({ req, res, sessao }) => {
  const pedido = pedidos.obterPedido(sessao, req.params.pedidoId);
  return res.json(pedidos.pedidoPublico(sessao, pedido));
});

// POST /api/refatoracao/:sessaoId/pedidos/:pedidoId/confirmar-regras
exports.confirmarRegras = comSessao('confirmar-regras', async ({ req, res, sessao, usuarioId }) => {
  const pedido = await pedidos.confirmarRegras(sessao, req.params.pedidoId, usuarioId);
  return res.status(202).json(pedidos.pedidoPublico(sessao, pedido));
});

// POST /api/refatoracao/:sessaoId/pedidos/:pedidoId/cancelar
exports.cancelarPedido = comSessao('cancelar', async ({ req, res, sessao }) => {
  const pedido = pedidos.cancelarPedido(sessao, req.params.pedidoId);
  return res.json(pedidos.pedidoPublico(sessao, pedido));
});

// POST /api/refatoracao/:sessaoId/propostas/:propostaId/aplicar { selecao }
exports.aplicarProposta = comSessao('aplicar', async ({ req, res, sessao }) => {
  const mudanca = pedidos.aplicarProposta(sessao, req.params.propostaId, req.body?.selecao ?? 'tudo');
  return res.json({ mudanca: pedidos.mudancaPublica(mudanca), ...estadoPublico(sessao) });
});

// POST /api/refatoracao/:sessaoId/propostas/:propostaId/recusar
exports.recusarProposta = comSessao('recusar', async ({ req, res, sessao }) => {
  const proposta = pedidos.recusarProposta(sessao, req.params.propostaId);
  return res.json({ proposta: pedidos.propostaPublica(proposta) });
});

// POST /api/refatoracao/:sessaoId/edicao-manual { caminho, conteudo | remover, titulo?, descricao? }
exports.edicaoManual = comSessao('edicao-manual', async ({ req, res, sessao }) => {
  const mudanca = pedidos.edicaoManual(sessao, req.body || {});
  return res.json({ mudanca: pedidos.mudancaPublica(mudanca), ...estadoPublico(sessao) });
});

// POST /api/refatoracao/:sessaoId/concluir { publicar }
exports.concluir = comSessao('concluir', async ({ req, res, sessao, usuarioId }) => {
  const resultado = await concluirSessao(sessao, { publicar: req.body?.publicar === true, usuarioId });
  removerSessao(sessao.id);
  return res.status(201).json(resultado);
});

// DELETE /api/refatoracao/:sessaoId
exports.descartar = comSessao('descartar', async ({ res, sessao }) => {
  if (sessao.concluindo) {
    return res.status(409).json({ codigo: 'sessao_concluindo', message: 'A refatoração está sendo concluída.' });
  }
  removerSessao(sessao.id);
  return res.status(204).end();
});
