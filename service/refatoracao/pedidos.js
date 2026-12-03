// Pedidos, propostas e mudanças de uma sessão de refatoração.
//
//   pedido (texto) -> análise da IA (JSON) -> [conflito com regra de negócio?]
//     -> sim: para e espera a pessoa confirmar (aí altera os requisitos)
//     -> não: reescreve cada arquivo -> proposta com diff em trechos
//   proposta -> a pessoa escolhe arquivos/trechos -> mudança aceita (1 commit)
//   edição manual -> mudança aceita (1 commit)
//
// Tudo roda sobre a cópia de trabalho da sessão; a versão original do código
// nunca é alterada (ao concluir, nasce uma versão nova - ver concluir.js).

const { randomUUID } = require('crypto');
const { chatText } = require('../ai/claudeService');
const { parseJsonFromAi } = require('../ai/jsonParser');
const { descreverErroIa, FalhaFatalDaIaError } = require('../ai/errosIa');
const { somarUso, usoVazio } = require('../ai/loopFerramentas');
const { escreverArquivoComIa } = require('../codegen/gerador');
const { DEFINICOES_FERRAMENTAS, criarExecutor } = require('../codegen/ferramentas');
const { validarCaminho, detectarConflitos, linguagemDoCaminho } = require('../codegen/caminhos');
const { criarLimitador } = require('../codegen/limitador');
const { calcularTrechos, aplicarTrechos, contarLinhas } = require('./diff');
const { listarRegrasDoProjeto, aplicarMudancasDeRegras, normalizarTipo } = require('./requisitos');
const { buildPromptAnalise, buildPromptReescrita, MAX_ARQUIVOS_POR_PEDIDO, MAX_CARACTERES_PEDIDO } = require('./prompts');
const { ErroRefatoracao } = require('./sessaoStore');

const ACOES = new Set(['alterar', 'criar', 'remover']);
const ARQUIVOS_EM_PARALELO = 3;
const MAX_RODADAS_LEITURA_ANALISE = 6;
const MAX_TOKENS_ANALISE = 8000;
const MAX_ARQUIVOS_NO_PROJETO = 200;
const MAX_CARACTERES_ARQUIVO_MANUAL = 400000;
const MAX_CARACTERES_TITULO = 120;
const MAX_CARACTERES_DESCRICAO = 1200;
// Nunca vão para o repositório por edição (segredos, dependências instaladas).
const PROIBIDOS = [/(^|\/)\.env$/i, /(^|\/)node_modules\//i, /(^|\/)\.git\//i, /^\.github\/workflows\//i];

function texto(valor, maximo) {
  return typeof valor === 'string' ? valor.trim().slice(0, maximo) : '';
}

function caminhoProibido(caminho) {
  return PROIBIDOS.some((padrao) => padrao.test(caminho));
}

// ---------------------------------------------------------------------------
// Leitura da cópia de trabalho pelas ferramentas da IA
// ---------------------------------------------------------------------------

function executorDaSessao(sessao) {
  const arquivos = [...sessao.arquivos.values()];
  const plano = { camadas: [{ nome: 'Projeto', arquivos: arquivos.map((a) => ({ caminho: a.caminho, descricao: a.descricao })) }] };
  const gerados = new Map(arquivos.map((a) => [a.caminho, a]));
  return criarExecutor({ plano, gerados });
}

function projetoDaSessao(sessao) {
  const pagesUrl = sessao.baseRepositorio?.pages_url;
  return {
    nome: sessao.projetoNome || null,
    tipo: sessao.projetoTipo,
    // Versão com prévia no GitHub Pages: a IA não pode quebrar o site.
    pagesUrl: typeof pagesUrl === 'string' && pagesUrl ? pagesUrl : null,
  };
}

// ---------------------------------------------------------------------------
// Validação da análise (a IA é dado não confiável)
// ---------------------------------------------------------------------------

function validarAnalise(bruta, { sessao, regras }) {
  if (!bruta || typeof bruta !== 'object' || Array.isArray(bruta)) {
    throw new ErroRefatoracao('A IA devolveu uma análise inválida. Tente de novo.', { status: 502, codigo: 'resposta_invalida' });
  }

  const analise = {
    pode_fazer: bruta.pode_fazer !== false,
    motivo_recusa: texto(bruta.motivo_recusa, 600),
    entendimento: texto(bruta.entendimento, 600),
    titulo_commit: texto(bruta.titulo_commit, MAX_CARACTERES_TITULO),
    descricao_commit: texto(bruta.descricao_commit, MAX_CARACTERES_DESCRICAO),
    arquivos: [],
    regras: [],
    avisos: [],
  };
  if (!analise.pode_fazer) return analise;

  const vistos = new Set();
  for (const item of Array.isArray(bruta.arquivos) ? bruta.arquivos : []) {
    if (!item || typeof item !== 'object') continue;
    const caminho = validarCaminho(item.caminho);
    if (!caminho.ok || caminhoProibido(caminho.caminho)) {
      analise.avisos.push(`Caminho ignorado (${String(item.caminho).slice(0, 120)}).`);
      continue;
    }
    if (vistos.has(caminho.caminho.toLowerCase())) continue;

    let acao = ACOES.has(item.acao) ? item.acao : 'alterar';
    const existe = sessao.arquivos.has(caminho.caminho);
    if (acao === 'criar' && existe) acao = 'alterar';
    if ((acao === 'alterar' || acao === 'remover') && !existe) {
      if (acao === 'remover') continue;
      acao = 'criar';
    }

    vistos.add(caminho.caminho.toLowerCase());
    analise.arquivos.push({ caminho: caminho.caminho, acao, o_que_mudar: texto(item.o_que_mudar, 2000) || 'Ajustar conforme o pedido.' });
    if (analise.arquivos.length >= MAX_ARQUIVOS_POR_PEDIDO) break;
  }

  // Caminhos novos não podem colidir com os existentes (arquivo x pasta).
  const finais = new Set(sessao.arquivos.keys());
  for (const a of analise.arquivos) {
    if (a.acao === 'remover') finais.delete(a.caminho);
    else finais.add(a.caminho);
  }
  const conflitos = detectarConflitos([...finais]);
  if (conflitos.length > 0) {
    const novos = new Set(analise.arquivos.filter((a) => a.acao === 'criar').map((a) => a.caminho));
    analise.arquivos = analise.arquivos.filter((a) => !novos.has(a.caminho) || !conflitos.some((c) => c.includes(a.caminho)));
    analise.avisos.push(`Arquivo novo ignorado por conflito de caminho: ${conflitos[0]}.`);
  }

  const porId = new Map(regras.map((r) => [r.id, r]));
  for (const item of Array.isArray(bruta.regras) ? bruta.regras : []) {
    if (!item || typeof item !== 'object') continue;
    const proposto = texto(item.texto_proposto, 2000);
    if (!proposto) continue;
    if (item.tipo === 'novo') {
      analise.regras.push({
        tipo: 'novo',
        tipo_requisito: normalizarTipo(item.tipo_requisito),
        texto_proposto: proposto,
        motivo: texto(item.motivo, 600),
      });
      continue;
    }
    const regra = porId.get(Number(item.requisito_id));
    if (!regra || regra.descricao.trim() === proposto) continue;
    if (analise.regras.some((r) => r.requisito_id === regra.id)) continue;
    analise.regras.push({
      tipo: 'alterar',
      requisito_id: regra.id,
      codigo: regra.codigo,
      texto_atual: regra.descricao,
      texto_proposto: proposto,
      motivo: texto(item.motivo, 600),
    });
  }

  if (!analise.titulo_commit) analise.titulo_commit = analise.entendimento.slice(0, MAX_CARACTERES_TITULO) || 'Refatoração';
  return analise;
}

// ---------------------------------------------------------------------------
// Passos da IA
// ---------------------------------------------------------------------------

async function analisar({ sessao, pedido, regras, onUso }) {
  const prompt = buildPromptAnalise({
    base: sessao.base,
    projeto: projetoDaSessao(sessao),
    regras,
    arquivos: sessao.arquivos,
    pedido: pedido.texto,
  });
  const { texto: resposta } = await chatText({
    system: prompt.system,
    user: prompt.user,
    temperature: 0.2,
    maxTokens: MAX_TOKENS_ANALISE,
    rotulo: 'refatoracao:analise',
    ferramentas: DEFINICOES_FERRAMENTAS,
    executarFerramenta: executorDaSessao(sessao),
    maxRodadas: MAX_RODADAS_LEITURA_ANALISE,
    onUso,
  });

  let bruta;
  try {
    bruta = parseJsonFromAi(resposta);
  } catch {
    throw new ErroRefatoracao('A IA devolveu uma análise que não deu para ler. Tente de novo.', {
      status: 502,
      codigo: 'resposta_invalida',
    });
  }
  return validarAnalise(bruta, { sessao, regras });
}

// Reescreve os arquivos e monta a proposta. Arquivo que falhar ou vier cortado
// fica de fora (com aviso): aplicar um arquivo pela metade quebraria o projeto.
async function montarProposta({ sessao, pedido, analise, regras, onUso }) {
  const executar = executorDaSessao(sessao);
  const limitar = criarLimitador(ARQUIVOS_EM_PARALELO);
  const avisos = [...analise.avisos];

  const resultados = await Promise.all(
    analise.arquivos.map((arquivo) =>
      limitar(async () => {
        const atual = sessao.arquivos.get(arquivo.caminho);
        if (arquivo.acao === 'remover') return { arquivo, antigo: atual.conteudo, novo: null };

        const prompt = buildPromptReescrita({
          base: sessao.base,
          projeto: projetoDaSessao(sessao),
          regras,
          pedido: pedido.texto,
          analise,
          arquivo,
          atual: atual?.conteudo,
        });
        const escrito = await escreverArquivoComIa({
          caminho: arquivo.caminho,
          prompt,
          base: { caminho: arquivo.caminho },
          leitura: { executar, onUso },
        });
        if (escrito.status !== 'ok') {
          avisos.push(
            escrito.status === 'truncado'
              ? `${arquivo.caminho} ficou de fora: a IA cortou o arquivo no meio.`
              : `${arquivo.caminho} ficou de fora: ${escrito.erro || 'a IA não conseguiu escrever o arquivo.'}`
          );
          return null;
        }
        return { arquivo, antigo: atual ? atual.conteudo : null, novo: escrito.conteudo };
      })
    )
  );

  const arquivos = [];
  for (const resultado of resultados) {
    if (!resultado) continue;
    const { arquivo, antigo, novo } = resultado;
    if (arquivo.acao === 'alterar' && antigo === novo) continue;
    const trechos = arquivo.acao === 'alterar' ? calcularTrechos(antigo, novo) : [];
    arquivos.push({
      caminho: arquivo.caminho,
      acao: arquivo.acao,
      linguagem: linguagemDoCaminho(arquivo.caminho),
      antigo,
      novo,
      trechos,
      linhas:
        arquivo.acao === 'alterar'
          ? contarLinhas(trechos)
          : arquivo.acao === 'criar'
            ? { adicionadas: novo.split('\n').length, removidas: 0 }
            : { adicionadas: 0, removidas: antigo.split('\n').length },
    });
  }

  if (arquivos.length === 0) return { proposta: null, avisos };

  const proposta = {
    id: randomUUID(),
    pedidoId: pedido.id,
    titulo: analise.titulo_commit,
    descricao: analise.descricao_commit,
    arquivos,
    avisos,
    status: 'aberta',
  };
  sessao.propostas.set(proposta.id, proposta);
  return { proposta, avisos };
}

// ---------------------------------------------------------------------------
// Ciclo do pedido (assíncrono, consultado por polling)
// ---------------------------------------------------------------------------

function falhar(pedido, erro) {
  if (erro instanceof ErroRefatoracao) {
    pedido.status = 'erro';
    pedido.erro = erro.message;
    return;
  }
  // Só erros fatais da IA (limite, chave) têm texto pensado para a pessoa; o
  // resto vai para o log e a tela mostra uma mensagem genérica.
  const diagnostico = erro instanceof FalhaFatalDaIaError ? { fatal: true, mensagem: erro.message } : descreverErroIa(erro);
  pedido.status = 'erro';
  pedido.erro = diagnostico.fatal ? diagnostico.mensagem : 'Falha na IA ao refatorar o código. Tente de novo.';
  if (!diagnostico.fatal) console.error('Falha na refatoração:', erro?.message || erro);
}

async function reescreverEConcluir(sessao, pedido) {
  pedido.status = 'reescrevendo';
  const { proposta, avisos } = await montarProposta({
    sessao,
    pedido,
    analise: pedido.analise,
    regras: pedido.regrasDoProjeto,
    onUso: pedido.onUso,
  });
  pedido.avisos = avisos;
  if (proposta) {
    pedido.propostaId = proposta.id;
    pedido.status = 'pronto';
  } else {
    pedido.status = 'sem_mudancas';
  }
}

async function processar(sessao, pedido) {
  try {
    pedido.regrasDoProjeto = await listarRegrasDoProjeto(sessao.projetoId);
    const analise = await analisar({ sessao, pedido, regras: pedido.regrasDoProjeto, onUso: pedido.onUso });
    pedido.analise = analise;
    pedido.entendimento = analise.entendimento;

    if (!analise.pode_fazer) {
      pedido.status = 'recusado';
      pedido.erro = analise.motivo_recusa || 'A IA não conseguiu atender a este pedido.';
      return;
    }
    if (analise.regras.length > 0) {
      pedido.status = 'conflito';
      return;
    }
    if (analise.arquivos.length === 0) {
      pedido.status = 'sem_mudancas';
      pedido.avisos = analise.avisos;
      return;
    }
    await reescreverEConcluir(sessao, pedido);
  } catch (erro) {
    falhar(pedido, erro);
  } finally {
    if (pedido.status !== 'conflito' && sessao.pedidoAtivo === pedido.id) sessao.pedidoAtivo = null;
  }
}

function exigirSessaoAberta(sessao) {
  if (sessao.concluindo || sessao.concluida) {
    throw new ErroRefatoracao('Esta refatoração já está sendo concluída.', { status: 409, codigo: 'sessao_concluindo' });
  }
}

function exigirLivre(sessao) {
  exigirSessaoAberta(sessao);
  if (sessao.pedidoAtivo) {
    throw new ErroRefatoracao('Aguarde a IA terminar o pedido anterior (ou responda ao aviso de regra de negócio).', {
      status: 409,
      codigo: 'pedido_em_andamento',
    });
  }
}

function iniciarPedido(sessao, textoDoPedido) {
  const pedidoTexto = typeof textoDoPedido === 'string' ? textoDoPedido.trim() : '';
  if (!pedidoTexto) throw new ErroRefatoracao('Escreva o que você quer mudar no código.', { codigo: 'pedido_vazio' });
  if (pedidoTexto.length > MAX_CARACTERES_PEDIDO) {
    throw new ErroRefatoracao(`O pedido passa de ${MAX_CARACTERES_PEDIDO} caracteres. Resuma ou divida em partes.`, {
      codigo: 'pedido_grande',
    });
  }
  exigirLivre(sessao);

  const uso = usoVazio();
  const pedido = {
    id: randomUUID(),
    texto: pedidoTexto,
    status: 'analisando',
    criadoEm: new Date().toISOString(),
    uso,
    onUso: (u) => somarUso(uso, u),
    avisos: [],
  };
  sessao.pedidos.set(pedido.id, pedido);
  sessao.pedidoAtivo = pedido.id;
  // Não espera: o app acompanha por polling.
  pedido.execucao = processar(sessao, pedido);
  return pedido;
}

function obterPedido(sessao, pedidoId) {
  const pedido = sessao.pedidos.get(pedidoId);
  if (!pedido) throw new ErroRefatoracao('Pedido não encontrado nesta sessão.', { status: 404, codigo: 'pedido_nao_encontrado' });
  return pedido;
}

// "Alterar regra e continuar": grava os requisitos e só então reescreve o código.
async function confirmarRegras(sessao, pedidoId, usuarioId) {
  exigirSessaoAberta(sessao);
  const pedido = obterPedido(sessao, pedidoId);
  if (pedido.status !== 'conflito') {
    throw new ErroRefatoracao('Este pedido não está esperando confirmação de regra de negócio.', {
      status: 409,
      codigo: 'sem_conflito',
    });
  }

  pedido.status = 'aplicando_regras';
  try {
    pedido.regrasAplicadas = await aplicarMudancasDeRegras({
      projetoId: sessao.projetoId,
      usuarioId,
      mudancas: pedido.analise.regras,
    });
  } catch (erro) {
    pedido.status = 'conflito';
    throw erro;
  }
  sessao.regrasAlteradas = [...(sessao.regrasAlteradas || []), ...pedido.regrasAplicadas];

  if (pedido.analise.arquivos.length === 0) {
    pedido.status = 'sem_mudancas';
    sessao.pedidoAtivo = null;
    return pedido;
  }

  pedido.status = 'reescrevendo';
  pedido.execucao = (async () => {
    try {
      // As regras novas entram no prompt da reescrita.
      pedido.regrasDoProjeto = await listarRegrasDoProjeto(sessao.projetoId);
      await reescreverEConcluir(sessao, pedido);
    } catch (erro) {
      falhar(pedido, erro);
    } finally {
      if (sessao.pedidoAtivo === pedido.id) sessao.pedidoAtivo = null;
    }
  })();
  return pedido;
}

function cancelarPedido(sessao, pedidoId) {
  const pedido = obterPedido(sessao, pedidoId);
  if (pedido.status !== 'conflito') {
    throw new ErroRefatoracao('Só dá para cancelar um pedido que está esperando a confirmação de regra.', {
      status: 409,
      codigo: 'nao_cancelavel',
    });
  }
  pedido.status = 'cancelado';
  if (sessao.pedidoAtivo === pedido.id) sessao.pedidoAtivo = null;
  return pedido;
}

// ---------------------------------------------------------------------------
// Aplicar proposta (tudo, por arquivo ou por trecho) e edição manual
// ---------------------------------------------------------------------------

function registrarMudanca(sessao, { origem, titulo, descricao, pedidoId, arquivos }) {
  for (const arquivo of arquivos) {
    sessao.tocados.add(arquivo.caminho);
    if (arquivo.acao === 'remover') {
      sessao.arquivos.delete(arquivo.caminho);
      sessao.removidos.add(arquivo.caminho);
      continue;
    }
    const anterior = sessao.arquivos.get(arquivo.caminho);
    sessao.removidos.delete(arquivo.caminho);
    sessao.arquivos.set(arquivo.caminho, {
      caminho: arquivo.caminho,
      linguagem: anterior?.linguagem || linguagemDoCaminho(arquivo.caminho),
      descricao: anterior?.descricao || '',
      conteudo: arquivo.conteudo,
      status: 'ok',
    });
  }
  const mudanca = {
    id: randomUUID(),
    origem,
    titulo,
    descricao,
    ...(pedidoId ? { pedidoId } : {}),
    arquivos: arquivos.map((a) => ({ caminho: a.caminho, acao: a.acao, ...(a.acao === 'remover' ? {} : { conteudo: a.conteudo }) })),
    criadaEm: new Date().toISOString(),
  };
  sessao.mudancas.push(mudanca);
  return mudanca;
}

// `selecao`: 'tudo' ou { [caminho]: 'tudo' | [índices de trecho] }. Arquivos
// fora da seleção ficam como estão.
function aplicarProposta(sessao, propostaId, selecao) {
  exigirSessaoAberta(sessao);
  const proposta = sessao.propostas.get(propostaId);
  if (!proposta) throw new ErroRefatoracao('Proposta não encontrada.', { status: 404, codigo: 'proposta_nao_encontrada' });
  if (proposta.status !== 'aberta') {
    throw new ErroRefatoracao('Esta proposta já foi aplicada ou recusada.', { status: 409, codigo: 'proposta_fechada' });
  }

  const tudo = selecao === 'tudo';
  if (!tudo && (!selecao || typeof selecao !== 'object' || Array.isArray(selecao))) {
    throw new ErroRefatoracao('Seleção inválida.', { codigo: 'selecao_invalida' });
  }

  const arquivos = [];
  for (const arquivo of proposta.arquivos) {
    const escolha = tudo ? 'tudo' : selecao[arquivo.caminho];
    if (escolha === undefined || escolha === null || (Array.isArray(escolha) && escolha.length === 0)) continue;
    if (escolha !== 'tudo' && !Array.isArray(escolha)) {
      throw new ErroRefatoracao(`Seleção inválida para ${arquivo.caminho}.`, { codigo: 'selecao_invalida' });
    }

    // A cópia de trabalho mudou depois da proposta (outra proposta ou edição manual).
    const atual = sessao.arquivos.get(arquivo.caminho);
    const atualConteudo = atual ? atual.conteudo : null;
    if (atualConteudo !== arquivo.antigo) {
      throw new ErroRefatoracao(
        `${arquivo.caminho} mudou depois desta proposta. Peça a refatoração de novo para recalcular.`,
        { status: 409, codigo: 'proposta_desatualizada' }
      );
    }

    if (arquivo.acao === 'remover') {
      arquivos.push({ caminho: arquivo.caminho, acao: 'remover' });
      continue;
    }
    let conteudo = arquivo.novo;
    if (arquivo.acao === 'alterar' && Array.isArray(escolha)) {
      const validos = escolha.filter((i) => Number.isInteger(i) && i >= 0 && i < arquivo.trechos.length);
      if (validos.length === 0) continue;
      conteudo = aplicarTrechos(arquivo.antigo, arquivo.novo, validos);
    }
    if (arquivo.acao === 'alterar' && conteudo === arquivo.antigo) continue;
    arquivos.push({ caminho: arquivo.caminho, acao: arquivo.acao, conteudo });
  }

  if (arquivos.length === 0) {
    throw new ErroRefatoracao('Nada foi selecionado. Marque ao menos um arquivo ou trecho (ou recuse a proposta).', {
      codigo: 'nada_selecionado',
    });
  }

  proposta.status = 'aplicada';
  const parcial = arquivos.length < proposta.arquivos.length || !tudo;
  return registrarMudanca(sessao, {
    origem: 'ia',
    titulo: proposta.titulo,
    descricao: parcial && proposta.descricao ? `${proposta.descricao} (aplicado em parte)` : proposta.descricao,
    pedidoId: proposta.pedidoId,
    arquivos,
  });
}

function recusarProposta(sessao, propostaId) {
  const proposta = sessao.propostas.get(propostaId);
  if (!proposta) throw new ErroRefatoracao('Proposta não encontrada.', { status: 404, codigo: 'proposta_nao_encontrada' });
  if (proposta.status === 'aberta') proposta.status = 'recusada';
  return proposta;
}

// { caminho, conteudo } cria ou altera; { caminho, remover: true } remove.
function edicaoManual(sessao, { caminho: entrada, conteudo, remover, titulo, descricao } = {}) {
  exigirSessaoAberta(sessao);
  const caminho = validarCaminho(entrada);
  if (!caminho.ok) throw new ErroRefatoracao(`Caminho inválido: ${caminho.motivo}.`, { codigo: 'caminho_invalido' });
  if (caminhoProibido(caminho.caminho)) {
    throw new ErroRefatoracao('Este arquivo não pode ir para o repositório (segredos, dependências ou workflows).', {
      codigo: 'caminho_proibido',
    });
  }
  const alvo = caminho.caminho;
  const atual = sessao.arquivos.get(alvo);

  if (remover === true) {
    if (!atual) throw new ErroRefatoracao('Este arquivo não existe.', { status: 404, codigo: 'arquivo_nao_encontrado' });
    return registrarMudanca(sessao, {
      origem: 'manual',
      titulo: texto(titulo, MAX_CARACTERES_TITULO) || `Remoção de ${alvo}`,
      descricao: texto(descricao, MAX_CARACTERES_DESCRICAO) || `O arquivo ${alvo} foi removido à mão.`,
      arquivos: [{ caminho: alvo, acao: 'remover' }],
    });
  }

  if (typeof conteudo !== 'string') throw new ErroRefatoracao('Informe o conteúdo do arquivo.', { codigo: 'conteudo_invalido' });
  if (conteudo.length > MAX_CARACTERES_ARQUIVO_MANUAL) {
    throw new ErroRefatoracao('O arquivo é grande demais para editar aqui.', { codigo: 'conteudo_grande' });
  }
  if (atual && atual.conteudo === conteudo) {
    throw new ErroRefatoracao('Nada mudou neste arquivo.', { codigo: 'sem_mudanca' });
  }
  if (!atual) {
    if (sessao.arquivos.size >= MAX_ARQUIVOS_NO_PROJETO) {
      throw new ErroRefatoracao(`O projeto já tem ${MAX_ARQUIVOS_NO_PROJETO} arquivos.`, { codigo: 'limite_de_arquivos' });
    }
    const conflitos = detectarConflitos([...sessao.arquivos.keys(), alvo]);
    if (conflitos.length > 0) throw new ErroRefatoracao(`Caminho em conflito: ${conflitos[0]}.`, { status: 409, codigo: 'caminho_em_conflito' });
  }

  return registrarMudanca(sessao, {
    origem: 'manual',
    titulo: texto(titulo, MAX_CARACTERES_TITULO) || (atual ? `Edição manual em ${alvo}` : `Novo arquivo ${alvo}`),
    descricao:
      texto(descricao, MAX_CARACTERES_DESCRICAO) || (atual ? `O arquivo ${alvo} foi editado à mão.` : `O arquivo ${alvo} foi criado à mão.`),
    arquivos: [{ caminho: alvo, acao: atual ? 'alterar' : 'criar', conteudo }],
  });
}

// ---------------------------------------------------------------------------
// Forma pública (o que vai para o app)
// ---------------------------------------------------------------------------

function propostaPublica(proposta) {
  if (!proposta) return null;
  return {
    id: proposta.id,
    titulo: proposta.titulo,
    descricao: proposta.descricao,
    status: proposta.status,
    avisos: proposta.avisos,
    arquivos: proposta.arquivos.map((a) => ({
      caminho: a.caminho,
      acao: a.acao,
      linguagem: a.linguagem,
      linhas: a.linhas,
      ...(a.acao === 'alterar' ? { trechos: a.trechos } : {}),
      ...(a.acao === 'criar' ? { conteudo_novo: a.novo } : {}),
    })),
  };
}

function pedidoPublico(sessao, pedido) {
  return {
    id: pedido.id,
    texto: pedido.texto,
    status: pedido.status,
    entendimento: pedido.entendimento || null,
    ...(pedido.status === 'conflito' ? { regras: pedido.analise.regras } : {}),
    ...(pedido.regrasAplicadas ? { regras_aplicadas: pedido.regrasAplicadas } : {}),
    proposta: pedido.propostaId ? propostaPublica(sessao.propostas.get(pedido.propostaId)) : null,
    avisos: pedido.avisos || [],
    erro: pedido.erro || null,
  };
}

function mudancaPublica(mudanca) {
  return {
    id: mudanca.id,
    origem: mudanca.origem,
    titulo: mudanca.titulo,
    descricao: mudanca.descricao,
    arquivos: mudanca.arquivos.map((a) => ({ caminho: a.caminho, acao: a.acao })),
    criada_em: mudanca.criadaEm,
  };
}

function arquivosPublicos(sessao) {
  return [...sessao.arquivos.values()].map((a) => ({
    caminho: a.caminho,
    linguagem: a.linguagem || linguagemDoCaminho(a.caminho),
    status: a.status,
    tocado: sessao.tocados.has(a.caminho),
  }));
}

module.exports = {
  iniciarPedido,
  obterPedido,
  confirmarRegras,
  cancelarPedido,
  aplicarProposta,
  recusarProposta,
  edicaoManual,
  validarAnalise,
  pedidoPublico,
  propostaPublica,
  mudancaPublica,
  arquivosPublicos,
};
