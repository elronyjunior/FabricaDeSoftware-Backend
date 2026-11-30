// Ferramentas que a IA pode chamar enquanto escreve um arquivo, para LER o
// projeto sob demanda em vez de receber tudo no prompt:
//
//   listar_arquivos   -> todos os arquivos do plano e o estado de cada um
//   ler_arquivo       -> o conteúdo de um arquivo já escrito (ou um trecho)
//   buscar_no_codigo  -> onde um texto aparece nos arquivos já escritos
//
// Tudo é lido da memória da geração em andamento (o Map `gerados` do
// gerador.js): nada vai ao disco, ao GitHub ou ao banco, e nada é executado.
// As respostas têm teto de tamanho para uma leitura não estourar o contexto.

const MAX_CARACTERES_LEITURA = 15000;
const MAX_RESULTADOS_BUSCA = 30;
const MAX_CARACTERES_LINHA_BUSCA = 200;
const MIN_CARACTERES_BUSCA = 2;

const DEFINICOES = [
  {
    name: 'listar_arquivos',
    description:
      'Lista todos os arquivos do projeto (os do plano e os já criados), dizendo quais já foram escritos e a descrição de cada um. Use para se orientar antes de ler arquivos.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'ler_arquivo',
    description:
      'Lê o conteúdo de um arquivo do projeto que já foi escrito. Use quando precisar dos nomes exatos exportados, assinaturas ou formato de dados de um arquivo que o seu arquivo importa. Pode pedir só um intervalo de linhas.',
    input_schema: {
      type: 'object',
      properties: {
        caminho: { type: 'string', description: 'Caminho do arquivo, exatamente como no plano (ex.: src/models/usuario.js).' },
        linha_inicial: { type: 'integer', minimum: 1, description: 'Opcional: primeira linha a ler (começa em 1).' },
        linha_final: { type: 'integer', minimum: 1, description: 'Opcional: última linha a ler.' },
      },
      required: ['caminho'],
      additionalProperties: false,
    },
  },
  {
    name: 'buscar_no_codigo',
    description:
      'Procura um texto (sem diferenciar maiúsculas) nos arquivos já escritos e devolve as linhas onde ele aparece, com caminho e número da linha. Use para achar onde algo é definido ou usado.',
    input_schema: {
      type: 'object',
      properties: {
        texto: { type: 'string', description: 'Texto a procurar, por exemplo o nome de uma função ou rota.' },
      },
      required: ['texto'],
      additionalProperties: false,
    },
  },
];

function escrito(gerado) {
  return Boolean(gerado && gerado.status !== 'falhou' && gerado.conteudo);
}

function estadoDe(gerado) {
  if (!gerado) return 'ainda não escrito';
  if (gerado.status === 'falhou') return 'falhou na geração (não existe)';
  if (gerado.status === 'truncado') return 'escrito (cortado no final)';
  return 'escrito';
}

// Todos os caminhos conhecidos: os do plano, na ordem das camadas, e os criados
// fora do plano (verificação de consistência).
function caminhosDoProjeto(plano, gerados) {
  const caminhos = [];
  const vistos = new Set();
  for (const camada of plano.camadas) {
    for (const arquivo of camada.arquivos) {
      if (!vistos.has(arquivo.caminho)) {
        vistos.add(arquivo.caminho);
        caminhos.push({ caminho: arquivo.caminho, descricao: arquivo.descricao });
      }
    }
  }
  for (const [caminho, gerado] of gerados) {
    if (!vistos.has(caminho)) {
      vistos.add(caminho);
      caminhos.push({ caminho, descricao: gerado.descricao });
    }
  }
  return caminhos;
}

function listarArquivos({ plano, gerados }) {
  const linhas = caminhosDoProjeto(plano, gerados).map(
    ({ caminho, descricao }) => `- ${caminho} [${estadoDe(gerados.get(caminho))}]${descricao ? ` — ${descricao}` : ''}`
  );
  return linhas.length > 0 ? linhas.join('\n') : '(o projeto ainda não tem arquivos)';
}

function lerArquivo({ plano, gerados }, { caminho, linha_inicial: inicio, linha_final: fim }) {
  if (typeof caminho !== 'string' || !caminho.trim()) {
    throw new Error('Informe o caminho do arquivo.');
  }
  const alvo = caminho.trim().replace(/^\.?\//, '');
  const gerado = gerados.get(alvo);

  if (!escrito(gerado)) {
    const doPlano = caminhosDoProjeto(plano, gerados).find((c) => c.caminho === alvo);
    if (!doPlano) {
      throw new Error(`O arquivo "${alvo}" não existe no projeto. Use listar_arquivos para ver os caminhos válidos.`);
    }
    return `O arquivo "${alvo}" ainda não foi escrito (${estadoDe(gerado)}). Siga a descrição dele no plano: ${doPlano.descricao || '(sem descrição)'}`;
  }

  const linhas = gerado.conteudo.split('\n');
  const de = Number.isInteger(inicio) && inicio >= 1 ? inicio : 1;
  const ate = Number.isInteger(fim) && fim >= de ? Math.min(fim, linhas.length) : linhas.length;
  let trecho = linhas
    .slice(de - 1, ate)
    .map((linha, i) => `${String(de + i).padStart(4)}| ${linha}`)
    .join('\n');

  let aviso = '';
  if (trecho.length > MAX_CARACTERES_LEITURA) {
    trecho = trecho.slice(0, MAX_CARACTERES_LEITURA);
    aviso = `\n[... leitura cortada em ${MAX_CARACTERES_LEITURA} caracteres: peça um intervalo de linhas menor ...]`;
  }
  const intervalo = de === 1 && ate === linhas.length ? '' : ` (linhas ${de}-${ate} de ${linhas.length})`;
  return `=== ${alvo}${intervalo} ===\n${trecho}${aviso}`;
}

function buscarNoCodigo({ gerados }, { texto }) {
  if (typeof texto !== 'string' || texto.trim().length < MIN_CARACTERES_BUSCA) {
    throw new Error(`Informe um texto de busca com pelo menos ${MIN_CARACTERES_BUSCA} caracteres.`);
  }
  const procurado = texto.trim().toLowerCase();
  const achados = [];

  for (const [caminho, gerado] of gerados) {
    if (!escrito(gerado)) continue;
    const linhas = gerado.conteudo.split('\n');
    for (let i = 0; i < linhas.length; i += 1) {
      if (linhas[i].toLowerCase().includes(procurado)) {
        achados.push(`${caminho}:${i + 1}: ${linhas[i].trim().slice(0, MAX_CARACTERES_LINHA_BUSCA)}`);
        if (achados.length >= MAX_RESULTADOS_BUSCA) {
          return `${achados.join('\n')}\n[... mais resultados omitidos: refine a busca ...]`;
        }
      }
    }
  }
  return achados.length > 0 ? achados.join('\n') : `Nenhum arquivo escrito contém "${texto.trim()}".`;
}

// Executor ligado a UMA geração: lê sempre o estado atual de `gerados`.
function criarExecutor({ plano, gerados }) {
  const estado = { plano, gerados };
  return async function executar(nome, entrada) {
    switch (nome) {
      case 'listar_arquivos':
        return listarArquivos(estado);
      case 'ler_arquivo':
        return lerArquivo(estado, entrada || {});
      case 'buscar_no_codigo':
        return buscarNoCodigo(estado, entrada || {});
      default:
        throw new Error(`Ferramenta desconhecida: ${nome}.`);
    }
  };
}

module.exports = {
  DEFINICOES_FERRAMENTAS: DEFINICOES,
  criarExecutor,
  // expostos para teste
  listarArquivos,
  lerArquivo,
  buscarNoCodigo,
  MAX_CARACTERES_LEITURA,
  MAX_RESULTADOS_BUSCA,
};
