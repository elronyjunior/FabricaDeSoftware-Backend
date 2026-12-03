const pool = require('../../db');
const { createJob, updateJob, getJob } = require('../../service/ai/jobStore');
const { mensagemDeErroIa } = require('../../service/ai/errosIa');
const { resumirContextoParaApp } = require('../../service/codegen/contexto');
const { gerarCodigoProjeto } = require('../../service/codegen/gerador');
const { salvarDocumentoCodigo } = require('../../service/codegen/persistencia');
const {
  DestinoInvalidoError,
  prepararDestino,
  publicarCodigoGerado,
  resumoDoDestino,
} = require('../../service/github/publicacao');
const { projetoAceitaPages } = require('../../service/github/paginas');
const { urlDaPrevia } = require('../../service/codegen/previaPages');

const MAX_INSTRUCOES_EXTRAS = 2000;
const MAX_DOCUMENTOS_FONTE = 20;

// Um job de geração ativo por projeto: cada geração faz dezenas de chamadas
// pagas à IA, então um segundo clique (ou outra aba) não deve disparar outra
// em paralelo. Em memória, como o jobStore.
const jobsAtivosPorProjeto = new Map();

function lerId(valor) {
  const numero = Number(valor);
  return Number.isInteger(numero) && numero > 0 ? numero : null;
}

// O que a tela "Gerar Código com IA" mostra antes de começar: stack detectada,
// documentos que serão usados e quantos requisitos o projeto tem.
exports.contexto = async (req, res) => {
  try {
    const projetoId = lerId(req.params.projetoId);
    if (!projetoId) {
      return res.status(400).json({ message: 'projetoId inválido.' });
    }

    const resumo = await resumirContextoParaApp(projetoId);
    if (!resumo) {
      return res.status(404).json({ message: 'Projeto não encontrado.' });
    }

    res.json(resumo);
  } catch (error) {
    console.error('Erro ao montar contexto de geração de código:', error);
    res.status(500).json({ error: error.message });
  }
};

// Arquivo como ele vai para a tela em tempo real: o mesmo formato de
// conteudo_json.arquivos (ver persistencia.js).
function arquivoParcial(arquivo) {
  return {
    caminho: arquivo.caminho,
    linguagem: arquivo.linguagem,
    descricao: arquivo.descricao || '',
    conteudo: arquivo.conteudo || '',
    status: arquivo.status,
    ...(arquivo.aviso && { aviso: arquivo.aviso }),
    ...(arquivo.erro && { erro: arquivo.erro }),
  };
}

async function processarGeracaoCodigo(jobId, { projetoId, instrucoesExtras, documentosIds, destino }) {
  // O que já saiu da IA, para a tela mostrar enquanto a geração anda: o plano
  // (camadas e caminhos) e os arquivos na ordem em que terminam. A lista só
  // cresce; um arquivo refeito no reparo aparece de novo (o último vale).
  const parcial = {
    formato: 'codigo',
    titulo: null,
    stack: [],
    resumo_arquitetura: '',
    convencoes: [],
    camadas: [],
    arquivos: [],
  };

  const { ctx, plano, arquivos, uso } = await gerarCodigoProjeto({
    projetoId,
    instrucoesExtras,
    documentosIds,
    // A IA já escreve o código pensando na prévia do GitHub Pages pedida.
    publicacao: destino?.pages ? { pages: true, url: urlDaPrevia(destino.owner, destino.nome) } : null,
    onProgresso: (patch) => updateJob(jobId, patch),
    onPlano: (p) => {
      parcial.titulo = p.titulo || null;
      parcial.stack = p.stack;
      parcial.resumo_arquitetura = p.resumo_arquitetura;
      parcial.convencoes = p.convencoes;
      parcial.camadas = p.camadas.map((camada) => ({
        nome: camada.nome,
        arquivos: camada.arquivos.map((arquivo) => arquivo.caminho),
      }));
      updateJob(jobId, { parcial });
    },
    onArquivo: (arquivo) => {
      parcial.arquivos.push(arquivoParcial(arquivo));
      updateJob(jobId, { parcial });
    },
  });

  updateJob(jobId, { stage: 'salvando_documento' });
  const documento = await salvarDocumentoCodigo({ projetoId, ctx, plano, arquivos, instrucoesExtras, uso });

  // O código já está salvo; publicar no GitHub é o passo seguinte e uma falha
  // aqui NÃO faz o job falhar (vai em result.github, e o botão "Publicar no
  // GitHub" serve de nova tentativa).
  let githubResultado = null;
  if (destino) {
    updateJob(jobId, { stage: 'publicando_github' });
    githubResultado = await publicarCodigoGerado({ destino, documentoId: documento.id, arquivos });
    if (githubResultado.ok) documento.arquivo_url = githubResultado.repositorio.url;
  }

  const comProblema = arquivos.filter((arquivo) => arquivo.status !== 'ok').length;
  console.log(`✅ Código gerado e salvo! ${arquivos.length} arquivos (${comProblema} com problema).`);

  updateJob(jobId, {
    status: 'done',
    result: {
      message: 'Código gerado com sucesso!',
      documento,
      resumo: {
        arquivos_total: arquivos.length,
        arquivos_ok: arquivos.length - comProblema,
        arquivos_com_problema: comProblema,
        camadas: plano.camadas.length,
      },
      uso,
      github: githubResultado,
    },
  });
}

// GET /api/ai/gerar-codigo/status/:jobId?desde=N
// Status do job e, em `parcial`, o código que já saiu: `parcial.arquivos` traz
// só os arquivos a partir da posição N (o app manda quantos já recebeu, para
// não baixar o mesmo código a cada 2 s) e `parcial.total_arquivos` diz quantos
// existem ao todo. Sem `desde`, vem tudo.
exports.status = (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job não encontrado ou expirado' });
  }
  if (!job.parcial) return res.json(job);

  const total = job.parcial.arquivos.length;
  const pedido = Number(req.query?.desde);
  // Fora do intervalo (ex.: o app se reanexou a outro job): manda tudo.
  const desde = Number.isInteger(pedido) && pedido >= 0 && pedido <= total ? pedido : 0;

  res.json({
    ...job,
    parcial: {
      ...job.parcial,
      arquivos: job.parcial.arquivos.slice(desde),
      desde,
      total_arquivos: total,
    },
  });
};

// Inicia a geração em segundo plano e responde na hora com o jobId; o app
// acompanha por GET /api/ai/gerar-codigo/status/:jobId (exports.status).
//
// `repositorio` (opcional) diz onde o código vai ficar no GitHub do usuário:
//   { tipo: 'novo', nome, privado?, descricao?, pages? }  (pages: só projeto Web)
//   { tipo: 'existente', nome_completo: 'dono/repositorio' }  (vai num branch novo)
// Ele é validado ANTES de começar (conexão, nome livre, permissão), para não
// gastar com a IA e só descobrir no fim que o destino não serve.
exports.gerar = async (req, res) => {
  try {
    const { instrucoesExtras, documentosIds, repositorio } = req.body || {};

    const projetoId = lerId(req.body?.projetoId);
    if (!projetoId) {
      return res.status(400).json({ message: 'projetoId é obrigatório.' });
    }

    if (
      instrucoesExtras != null &&
      (typeof instrucoesExtras !== 'string' || instrucoesExtras.length > MAX_INSTRUCOES_EXTRAS)
    ) {
      return res
        .status(400)
        .json({ message: `instrucoesExtras deve ser texto de até ${MAX_INSTRUCOES_EXTRAS} caracteres.` });
    }

    let ids;
    if (documentosIds != null) {
      if (
        !Array.isArray(documentosIds) ||
        documentosIds.length > MAX_DOCUMENTOS_FONTE ||
        documentosIds.some((id) => !lerId(id))
      ) {
        return res.status(400).json({
          message: `documentosIds deve ser uma lista de até ${MAX_DOCUMENTOS_FONTE} ids de documentos.`,
        });
      }
      ids = documentosIds.map(lerId);
    }

    const projeto = await pool.query('SELECT tipo FROM projetos WHERE id = $1', [projetoId]);
    if (projeto.rows.length === 0) {
      return res.status(404).json({ message: 'Projeto não encontrado.' });
    }

    // Já existe uma geração deste projeto? Responde antes de ir ao GitHub.
    const jobExistente = jobsAtivosPorProjeto.get(projetoId);
    if (jobExistente && getJob(jobExistente)?.status === 'processing') {
      return res.status(409).json({
        message: 'Já existe uma geração de código em andamento para este projeto.',
        jobId: jobExistente,
      });
    }

    let destino = null;
    if (repositorio != null) {
      try {
        destino = await prepararDestino({
          usuarioId: req.user?.id,
          repositorio,
          aceitaPages: projetoAceitaPages(projeto.rows[0].tipo),
        });
      } catch (erro) {
        if (erro instanceof DestinoInvalidoError) {
          return res.status(erro.status).json({ codigo: erro.codigo, message: erro.message });
        }
        throw erro;
      }
    }

    // Verificar e registrar sem nenhum await no meio, para duas requisições
    // simultâneas não passarem juntas pela checagem.
    const jobAtivo = jobsAtivosPorProjeto.get(projetoId);
    if (jobAtivo && getJob(jobAtivo)?.status === 'processing') {
      return res.status(409).json({
        message: 'Já existe uma geração de código em andamento para este projeto.',
        jobId: jobAtivo,
      });
    }

    const jobId = createJob();
    jobsAtivosPorProjeto.set(projetoId, jobId);
    updateJob(jobId, { repositorio: resumoDoDestino(destino) });
    res.status(202).json({ jobId, status: 'processing', repositorio: resumoDoDestino(destino) });

    processarGeracaoCodigo(jobId, { projetoId, instrucoesExtras, documentosIds: ids, destino })
      .catch((error) => {
        console.error('Erro ao gerar código com IA:', error);
        // Erros da API (limite de uso, chave...) viram uma frase em português em
        // vez do JSON cru do SDK.
        updateJob(jobId, { status: 'error', error: mensagemDeErroIa(error, 'Falha na IA ao gerar o código') });
      })
      .finally(() => {
        if (jobsAtivosPorProjeto.get(projetoId) === jobId) jobsAtivosPorProjeto.delete(projetoId);
      });
  } catch (error) {
    console.error('Erro ao iniciar geração de código:', error);
    res.status(500).json({ error: error.message });
  }
};
