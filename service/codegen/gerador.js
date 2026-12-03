// Orquestra a geração de código em camadas:
//
//   contexto (banco) -> plano (1 chamada JSON) -> camada 1 -> camada 2 -> ...
//
// Camadas rodam em sequência: o código real de uma camada alimenta o prompt
// das seguintes, o que mantém nomes e imports consistentes. Dentro da camada
// os arquivos rodam em paralelo (com teto de concorrência, para não estourar
// rate limit nem custo). Cada arquivo é uma chamada de TEXTO livre - nunca
// JSON. A falha de um arquivo não derruba o job: ele vira status 'falhou' e
// os demais seguem.
const { chatJson, chatText } = require('../ai/claudeService');
const { descreverErroIa, FalhaFatalDaIaError } = require('../ai/errosIa');
const { codegen } = require('../../config/env');
const { montarContextoCodegen } = require('./contexto');
const { validarPlano, PlanoInvalidoError } = require('./plano');
const { buildPromptPlano, buildPromptArquivo, buildPromptArquivoFaltante } = require('./prompts');
const { processarSaidaArquivo } = require('./posProcessamento');
const {
  linguagemDoCaminho,
  validarCaminho,
  detectarConflitos,
  eArquivoAgregador,
  eArquivoIndependente,
} = require('./caminhos');
const { encontrarImportsQuebrados, encontrarPacotesNaoDeclarados } = require('./consistencia');
const { criarLimitador } = require('./limitador');
const { DEFINICOES_FERRAMENTAS, criarExecutor } = require('./ferramentas');
const { somarUso, usoVazio } = require('../ai/loopFerramentas');

const MAX_TOKENS_ARQUIVO = 12000;
const MAX_TOKENS_ARQUIVO_RETRY = 24000;
const ORCAMENTO_DEPENDENCIAS = 45000;
const MAX_CARACTERES_DEPENDENCIA = 12000;
// Reparo de imports quebrados: no máximo 10 arquivos extras, em até 2 rodadas
// (um arquivo criado pode, por sua vez, importar outro que também falta). Num
// teste real o planejador esqueceu os 6 módulos NestJS das features e 6 de teto
// deixou 5 imports sem conserto.
const MAX_ARQUIVOS_REPARO = 10;
const MAX_RODADAS_REPARO = 2;
const ORCAMENTO_IMPORTADORES = 30000;
const AVISO_ARQUIVO_CRIADO_NO_REPARO =
  'Arquivo criado automaticamente na verificação de consistência: outros arquivos o importavam, mas o plano não o incluía.';
const MAX_LINHAS_RESUMO_POR_ARQUIVO = 60;
const MAX_CARACTERES_ERRO = 300;
const ESPERA_ENTRE_TENTATIVAS_MS = process.env.NODE_ENV === 'test' ? 0 : 2000;
// Rodadas de leitura (listar/ler/buscar) que a IA pode fazer por arquivo antes
// de ser obrigada a escrever.
const MAX_RODADAS_FERRAMENTAS = 3;

function esperar(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

// ---------------------------------------------------------------------------
// Planejamento
// ---------------------------------------------------------------------------

// Plano acima dos limites de arquivos/camadas NÃO é rejeitado: validarPlano o
// reduz sozinho por prioridade (ver plano.js). Só um plano estruturalmente
// quebrado (sem arquivos aproveitáveis, caminho que é arquivo e pasta...) ganha
// uma segunda chance: a própria IA recebe os motivos da rejeição e corrige.
async function planejar(ctx, { instrucoesExtras, onUso }) {
  const limites = { maxArquivos: codegen.maxArquivos, maxCamadas: codegen.maxCamadas };
  let problemas = null;

  for (let tentativa = 1; tentativa <= 2; tentativa += 1) {
    const prompt = buildPromptPlano(ctx, { ...limites, instrucoesExtras, problemasAnteriores: problemas });
    const bruto = await chatJson({
      system: prompt.system,
      user: prompt.user,
      temperature: prompt.temperature,
      maxTokens: prompt.maxTokens,
      onUso,
    });

    try {
      const plano = validarPlano(bruto, limites);
      plano.ajustes.forEach((ajuste) => console.log(`ℹ️  Plano ajustado: ${ajuste}`));
      return plano;
    } catch (erro) {
      if (!(erro instanceof PlanoInvalidoError)) throw erro;
      problemas = erro.problemas;
      console.warn(`⚠️  Plano de código rejeitado (tentativa ${tentativa}/2): ${erro.message}`);
      if (tentativa === 2) {
        throw new Error(`A IA não conseguiu montar um plano de arquivos válido. ${erro.message}`);
      }
    }
  }

  throw new Error('Falha ao planejar o código.'); // inalcançável; satisfaz o fluxo
}

// ---------------------------------------------------------------------------
// Dependências de um arquivo (o que entra no prompt dele)
// ---------------------------------------------------------------------------

const LINHA_DE_IMPORT = /^\s*(import\s|from\s+\S+\s+import\s|using\s|use\s|#include\s|require\s|(?:const|let|var)\s.*\brequire\s*\()/;
const LINHA_DE_AMBIENTE = /process\.env\.|os\.environ|os\.getenv|getenv\(|System\.getenv|Platform\.environment|ENV\[|\benv\(['"]/;
// O que o arquivo oferece para os outros: exports, classes, funções de topo e
// rotas. Junto com os imports, é o "mapa" de um arquivo sem o código inteiro.
const LINHA_DE_EXPORT = /^\s*(export\s|module\.exports|exports\.\w+\s*=|(public\s+|abstract\s+|final\s+)*(class|interface|enum)\s+\w|def\s+\w|func\s+\w|@(Controller|Module|Injectable|Entity|Get|Post|Put|Patch|Delete)\b|(router|app)\.(get|post|put|patch|delete)\s*\()/;

// Resumo barato de um arquivo: imports, exports e uso de variáveis de
// ambiente. Basta para manifestos de dependências, .env.example e README
// saberem o que o código usa, e para um arquivo sem dependências declaradas
// saber o que a camada anterior oferece - sem repetir o código inteiro no
// prompt (o resto, a IA lê com as ferramentas se precisar).
function extrairResumo(conteudo) {
  const linhas = [];
  for (const linha of conteudo.split('\n')) {
    if (LINHA_DE_IMPORT.test(linha) || LINHA_DE_EXPORT.test(linha) || LINHA_DE_AMBIENTE.test(linha)) {
      linhas.push(linha.trim().slice(0, 200));
      if (linhas.length >= MAX_LINHAS_RESUMO_POR_ARQUIVO) break;
    }
  }
  return linhas;
}

function selecionarDependencias({ arquivo, camadaIndice, plano, gerados }) {
  const completas = [];
  const resumoImports = [];

  if (eArquivoIndependente(arquivo.caminho)) {
    return { completas, resumoImports };
  }

  const geradoUtil = (caminho) => {
    const gerado = gerados.get(caminho);
    return gerado && gerado.status !== 'falhou' && gerado.conteudo ? gerado : null;
  };

  // Manifestos, README e .env.example resumem o projeto todo: precisam ver o
  // que TODOS os arquivos anteriores usam, mas não o código completo deles.
  if (eArquivoAgregador(arquivo.caminho)) {
    for (let i = 0; i < camadaIndice; i += 1) {
      for (const anterior of plano.camadas[i].arquivos) {
        const gerado = geradoUtil(anterior.caminho);
        if (gerado) {
          resumoImports.push({ caminho: anterior.caminho, imports: extrairResumo(gerado.conteudo) });
        }
      }
    }
    return { completas, resumoImports };
  }

  let orcamento = ORCAMENTO_DEPENDENCIAS;
  const incluir = (caminho) => {
    const gerado = geradoUtil(caminho);
    if (!gerado || completas.some((c) => c.caminho === caminho)) return;

    const truncado = gerado.conteudo.length > MAX_CARACTERES_DEPENDENCIA;
    const conteudo = truncado ? gerado.conteudo.slice(0, MAX_CARACTERES_DEPENDENCIA) : gerado.conteudo;
    if (conteudo.length > orcamento) return;

    orcamento -= conteudo.length;
    completas.push({ caminho, conteudo, truncado });
  };

  for (const caminho of arquivo.depende_de) incluir(caminho);

  // O plano não declarou dependências: mostra o RESUMO (imports/exports) da
  // camada imediatamente anterior, que é onde costuma estar o que este arquivo
  // importa. O código completo, a IA lê com ler_arquivo se precisar.
  if (arquivo.depende_de.length === 0 && camadaIndice > 0) {
    for (const anterior of plano.camadas[camadaIndice - 1].arquivos) {
      const gerado = geradoUtil(anterior.caminho);
      if (gerado) resumoImports.push({ caminho: anterior.caminho, imports: extrairResumo(gerado.conteudo) });
    }
  }

  return { completas, resumoImports };
}

// ---------------------------------------------------------------------------
// Um arquivo
// ---------------------------------------------------------------------------

function mensagemDeErro(erro) {
  return (descreverErroIa(erro).mensagem || 'Falha desconhecida').slice(0, MAX_CARACTERES_ERRO);
}

// Chama a IA para UM arquivo, com até duas tentativas: refaz com mais espaço se
// a resposta foi cortada por max_tokens e tenta de novo se a chamada falhou.
// Só lança FalhaFatalDaIaError (limite de uso/créditos/chave: repetir não
// adianta); qualquer outro problema vira { ...base, status: 'falhou', erro }.
// `leitura` (opcional): { executar, onUso } - liga as ferramentas de leitura e
// a soma de tokens desta geração.
async function escreverArquivoComIa({ caminho, prompt, base, leitura = {} }) {
  let maxTokens = MAX_TOKENS_ARQUIVO;
  let truncado = null; // melhor resultado parcial, se a IA cortar nas duas tentativas
  let ultimoErro = null;

  for (let tentativa = 1; tentativa <= 2; tentativa += 1) {
    try {
      const { texto, stopReason } = await chatText({
        system: prompt.system,
        user: prompt.user,
        userFixo: prompt.userFixo,
        userVariavel: prompt.userVariavel,
        temperature: prompt.temperature,
        maxTokens,
        model: codegen.modelo || undefined,
        rotulo: caminho,
        ...(leitura.executar
          ? { ferramentas: DEFINICOES_FERRAMENTAS, executarFerramenta: leitura.executar, maxRodadas: MAX_RODADAS_FERRAMENTAS }
          : {}),
        onUso: leitura.onUso,
      });

      const resultado = processarSaidaArquivo({ texto, stopReason, caminho });

      if (resultado.status === 'ok') return { ...base, ...resultado };

      if (resultado.status === 'truncado') {
        truncado = resultado;
        // Cortou por max_tokens: vale tentar de novo com mais espaço. Se foi o
        // teto de tamanho do arquivo, repetir só gastaria tempo e dinheiro.
        if (resultado.truncadoPor !== 'max_tokens') break;
        maxTokens = MAX_TOKENS_ARQUIVO_RETRY;
        continue;
      }

      ultimoErro = resultado.erro;
    } catch (erro) {
      const diagnostico = descreverErroIa(erro);
      if (diagnostico.fatal) throw new FalhaFatalDaIaError(diagnostico.mensagem, diagnostico.codigo);

      ultimoErro = mensagemDeErro(erro);
      console.warn(`⚠️  Falha ao gerar ${caminho} (tentativa ${tentativa}/2): ${ultimoErro}`);
      if (tentativa < 2) await esperar(ESPERA_ENTRE_TENTATIVAS_MS);
    }
  }

  if (truncado) {
    const { truncadoPor, ...resto } = truncado;
    return { ...base, ...resto };
  }
  return { ...base, conteudo: '', status: 'falhou', erro: ultimoErro || 'Falha desconhecida' };
}

// Só lança FalhaFatalDaIaError; o pior caso de um arquivo vira { status: 'falhou', erro }.
async function gerarArquivo({ ctx, plano, camadaIndice, arquivo, gerados, instrucoesExtras, leitura }) {
  const base = {
    caminho: arquivo.caminho,
    linguagem: linguagemDoCaminho(arquivo.caminho),
    descricao: arquivo.descricao,
  };

  try {
    const dependencias = selecionarDependencias({ arquivo, camadaIndice, plano, gerados });
    const prompt = buildPromptArquivo({ ctx, plano, camadaIndice, arquivo, dependencias, instrucoesExtras });
    return await escreverArquivoComIa({ caminho: arquivo.caminho, prompt, base, leitura });
  } catch (erro) {
    if (erro instanceof FalhaFatalDaIaError) throw erro;
    return { ...base, conteudo: '', status: 'falhou', erro: mensagemDeErro(erro) };
  }
}

// ---------------------------------------------------------------------------
// Verificação de consistência e reparo
// ---------------------------------------------------------------------------

// Depois de todas as camadas, procura imports relativos que apontam para
// arquivos que não existem (o plano esqueceu um arquivo que outro importa, ou
// o corte por limite removeu um arquivo ainda referenciado) e gera SÓ esses
// arquivos, usando o código de quem os importa como especificação. O que não
// der para consertar vira um aviso no arquivo que importa. É checagem estática
// (service/codegen/consistencia.js): nada do código gerado é executado.
async function repararImportsQuebrados({ ctx, plano, gerados, instrucoesExtras, limitar, onProgresso, leitura, onArquivo = () => {} }) {
  const novos = [];
  let gerouNoReparo = 0;
  let anunciou = false;

  const verificaveis = () =>
    [...gerados.values()].filter((a) => a.status !== 'falhou' && a.conteudo).map((a) => ({ caminho: a.caminho, conteudo: a.conteudo }));

  for (let rodada = 1; rodada <= MAX_RODADAS_REPARO && gerouNoReparo < MAX_ARQUIVOS_REPARO; rodada += 1) {
    const arquivos = verificaveis();
    const existentes = new Set(arquivos.map((a) => a.caminho));
    const existentesMinusculos = new Set([...existentes].map((c) => c.toLowerCase()));

    const porDestino = new Map();
    for (const quebrado of encontrarImportsQuebrados(arquivos, existentes)) {
      const { destino } = quebrado;
      if (!destino || !validarCaminho(destino).ok) continue;
      if (existentesMinusculos.has(destino.toLowerCase())) continue;
      if (!porDestino.has(destino)) porDestino.set(destino, []);
      porDestino.get(destino).push(quebrado);
    }

    const alvos = [...porDestino.entries()]
      // um destino que seria arquivo e pasta ao mesmo tempo não vale a pena
      .filter(([destino]) => detectarConflitos([...existentes, destino]).length === 0)
      .slice(0, MAX_ARQUIVOS_REPARO - gerouNoReparo);
    if (alvos.length === 0) break;

    if (!anunciou) {
      onProgresso({ stage: 'verificando_consistencia' });
      anunciou = true;
    }
    gerouNoReparo += alvos.length;

    await Promise.all(
      alvos.map(([destino, quebrados]) =>
        limitar(async () => {
          // Quem importa (cada um uma vez), com o trecho do import e o código dele.
          const importadores = [];
          let orcamento = ORCAMENTO_IMPORTADORES;
          for (const origem of new Set(quebrados.map((q) => q.origem))) {
            const conteudo = gerados.get(origem).conteudo.slice(0, MAX_CARACTERES_DEPENDENCIA);
            if (conteudo.length > orcamento && importadores.length > 0) continue;
            orcamento -= conteudo.length;
            importadores.push({
              caminho: origem,
              trechos: quebrados.filter((q) => q.origem === origem).map((q) => q.trecho),
              conteudo,
            });
          }

          const base = {
            caminho: destino,
            linguagem: linguagemDoCaminho(destino),
            descricao: 'Criado na verificação de consistência: outros arquivos o importavam.',
          };

          let resultado;
          try {
            const prompt = buildPromptArquivoFaltante({ ctx, plano, caminho: destino, importadores, instrucoesExtras });
            resultado = await escreverArquivoComIa({ caminho: destino, prompt, base, leitura });
          } catch (erro) {
            resultado = { ...base, conteudo: '', status: 'falhou', erro: mensagemDeErro(erro) };
          }

          const jaPlanejado = gerados.has(destino); // falhou antes: o reparo é uma nova chance
          if (resultado.status === 'falhou' && !jaPlanejado) return; // não polui o plano com um arquivo que nunca existiu
          if (resultado.status !== 'falhou') {
            resultado.aviso = [resultado.aviso, AVISO_ARQUIVO_CRIADO_NO_REPARO].filter(Boolean).join(' ');
          }
          gerados.set(destino, resultado);
          avisarArquivo(onArquivo, resultado);
          if (!jaPlanejado && resultado.status !== 'falhou') novos.push(destino);
        })
      )
    );
  }

  if (novos.length > 0) {
    plano.camadas.push({
      nome: 'Complementos (imports que faltavam)',
      arquivos: novos.map((caminho) => ({
        caminho,
        descricao: gerados.get(caminho).descricao,
        prioridade: 1,
        depende_de: [],
      })),
    });
  }

  // O que continua quebrado vira aviso no arquivo que importa.
  const arquivos = verificaveis();
  const existentes = new Set(arquivos.map((a) => a.caminho));
  for (const quebrado of encontrarImportsQuebrados(arquivos, existentes)) {
    anexarAviso(
      gerados.get(quebrado.origem),
      `Importa "${quebrado.especificador}", mas esse arquivo não existe no projeto.`
    );
  }

  // Os arquivos criados acima podem usar pacotes que o package.json (escrito
  // antes deles) não lista - e o próprio plano pode ter esquecido algum.
  const manifesto = gerados.get('package.json');
  if (manifesto && manifesto.status !== 'falhou' && manifesto.conteudo) {
    const faltando = encontrarPacotesNaoDeclarados(arquivos, manifesto.conteudo);
    if (faltando.length > 0) {
      const lista = faltando.slice(0, 10).map((f) => f.pacote).join(', ');
      anexarAviso(
        manifesto,
        `O código importa pacotes que não estão nas dependências deste package.json: ${lista}${faltando.length > 10 ? ' e outros' : ''}.`
      );
    }
  }

  return { criados: novos };
}

// Um callback de quem acompanha (tela em tempo real) nunca derruba a geração.
function avisarArquivo(onArquivo, arquivo) {
  try {
    onArquivo(arquivo);
  } catch (erro) {
    console.error('Falha ao repassar um arquivo gerado (a geração segue):', erro && erro.message);
  }
}

function anexarAviso(arquivo, aviso) {
  arquivo.aviso = arquivo.aviso ? `${arquivo.aviso} ${aviso}` : aviso;
}

// ---------------------------------------------------------------------------
// Projeto inteiro
// ---------------------------------------------------------------------------

// onProgresso recebe patches para o jobStore: { stage } e, durante a geração,
// { stage: 'gerando_codigo', progress: { camada, camadasTotal, camadaNome,
// arquivosConcluidos, arquivosTotal } }.
// Para a tela mostrar o código enquanto ele sai: onPlano(plano) assim que o
// plano fica pronto, e onArquivo(arquivo) a cada arquivo terminado (inclusive
// os criados ou refeitos na verificação de consistência - o mesmo caminho
// pode vir de novo, e a versão mais recente vale).
// `publicacao`: { pages: true, url } quando o usuário pediu a prévia no GitHub
// Pages; os prompts orientam a IA a escrever um código que o Pages publica.
async function gerarCodigoProjeto({
  projetoId,
  instrucoesExtras,
  documentosIds,
  publicacao = null,
  onProgresso = () => {},
  onPlano = () => {},
  onArquivo = () => {},
}) {
  onProgresso({ stage: 'montando_contexto' });
  const ctx = await montarContextoCodegen(projetoId, { documentosIds });
  if (!ctx) throw new Error('Projeto não encontrado');
  ctx.publicacao = publicacao?.pages ? { pages: true, url: publicacao.url ?? null } : null;

  // Gasto de tokens da geração inteira (plano, arquivos, leituras e reparo).
  const uso = { chamadas: 0, leituras: 0, ...usoVazio() };
  const onUso = (usage, chamadas = 1) => {
    somarUso(uso, usage);
    uso.chamadas += chamadas;
  };

  onProgresso({ stage: 'planejando_arquitetura' });
  const plano = await planejar(ctx, { instrucoesExtras, onUso });
  try {
    onPlano(plano);
  } catch (erro) {
    console.error('Falha ao repassar o plano (a geração segue):', erro && erro.message);
  }

  const camadasTotal = plano.camadas.length;
  const arquivosTotal = plano.camadas.reduce((soma, camada) => soma + camada.arquivos.length, 0);
  const gerados = new Map();
  const limitar = criarLimitador(codegen.concorrencia);
  let arquivosConcluidos = 0;

  // Ferramentas de leitura ligadas ao estado desta geração.
  const executarLeitura = criarExecutor({ plano, gerados });
  const leitura = {
    executar: async (nome, entrada) => {
      uso.leituras += 1;
      return executarLeitura(nome, entrada);
    },
    onUso,
  };

  const emitirProgresso = (camadaIndice) =>
    onProgresso({
      stage: 'gerando_codigo',
      progress: {
        camada: camadaIndice + 1,
        camadasTotal,
        camadaNome: plano.camadas[camadaIndice].nome,
        arquivosConcluidos,
        arquivosTotal,
      },
    });

  // Erro que torna inútil seguir chamando a IA (limite de uso, créditos, chave):
  // os arquivos que ainda estavam na fila não fazem mais chamadas e o job
  // termina com a mensagem do erro, SEM salvar um documento cheio de arquivos
  // "falhou".
  let falhaFatal = null;

  for (let camadaIndice = 0; camadaIndice < camadasTotal; camadaIndice += 1) {
    const camada = plano.camadas[camadaIndice];
    emitirProgresso(camadaIndice);

    await Promise.all(
      camada.arquivos.map((arquivo) =>
        limitar(async () => {
          if (falhaFatal) return;

          let resultado;
          try {
            resultado = await gerarArquivo({ ctx, plano, camadaIndice, arquivo, gerados, instrucoesExtras, leitura });
          } catch (erro) {
            if (erro instanceof FalhaFatalDaIaError) {
              falhaFatal = falhaFatal || erro;
              return;
            }
            throw erro;
          }

          gerados.set(arquivo.caminho, resultado);
          avisarArquivo(onArquivo, resultado);
          arquivosConcluidos += 1;
          emitirProgresso(camadaIndice);
        })
      )
    );

    if (falhaFatal) throw falhaFatal;

    // Se NENHUM arquivo da primeira camada saiu, algo está errado de forma
    // geral (chave inválida, sem crédito, API fora): abortar poupa dezenas de
    // chamadas que falhariam do mesmo jeito.
    if (camadaIndice === 0) {
      const primeiros = camada.arquivos.map((a) => gerados.get(a.caminho));
      if (primeiros.every((r) => r.status === 'falhou')) {
        throw new Error(`Não foi possível gerar nenhum arquivo da primeira camada: ${primeiros[0].erro}`);
      }
    }
  }

  // Um erro aqui (bug, não da IA) não pode jogar fora o código já gerado: a
  // verificação é um bônus de qualidade, não requisito para entregar.
  try {
    await repararImportsQuebrados({ ctx, plano, gerados, instrucoesExtras, limitar, onProgresso, leitura, onArquivo });
  } catch (erro) {
    console.error('Falha na verificação de consistência (o código gerado foi mantido):', mensagemDeErro(erro));
  }

  const arquivos = plano.camadas.flatMap((camada) => camada.arquivos.map((a) => gerados.get(a.caminho)));

  console.log(
    `💰 Geração do projeto ${projetoId}: ${uso.chamadas} chamadas, ${uso.leituras} leituras, ` +
      `entrada ${uso.input_tokens} + cache escrito ${uso.cache_creation_input_tokens} + cache lido ${uso.cache_read_input_tokens}, ` +
      `saída ${uso.output_tokens} tokens.`
  );

  return { ctx, plano, arquivos, uso };
}

module.exports = {
  gerarCodigoProjeto,
  // usado também pela refatoração (service/refatoracao)
  escreverArquivoComIa,
  // expostos para teste
  planejar,
  gerarArquivo,
  repararImportsQuebrados,
  selecionarDependencias,
  extrairResumo,
};
