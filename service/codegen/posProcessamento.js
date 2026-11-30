// Limpeza e checagem da saída crua da IA para UM arquivo de código.
//
// O prompt pede "só o conteúdo do arquivo", mas o modelo às vezes ainda
// embrulha tudo numa cerca de markdown ou abre com uma frase de apresentação.
// Aqui normalizamos isso e detectamos arquivos cortados (max_tokens) ou
// grandes demais, sem nunca executar nem interpretar o código gerado.

const MAX_CARACTERES_ARQUIVO = 120000;

const ABERTURA_DE_CERCA = /^(`{3,}|~{3,})[^\n`]*$/;

function eAberturaDeCerca(linha) {
  return ABERTURA_DE_CERCA.test(linha.trim());
}

function fechaCerca(linha, abertura) {
  const caractere = abertura[0];
  const tamanho = abertura.match(/^(`+|~+)/)[1].length;
  const regex = new RegExp(`^\\${caractere}{${tamanho},}$`);
  return regex.test(linha.trim());
}

// Remove a cerca de markdown que embrulha o arquivo INTEIRO (e uma frase de
// apresentação logo antes dela). Cercas que aparecem dentro do arquivo - o
// README tem blocos de código de verdade - não são tocadas: só mexemos quando
// a primeira linha útil já é uma abertura de cerca.
function removerCercaExterna(texto) {
  const linhas = texto.split('\n');

  let inicio = 0;
  while (inicio < linhas.length && linhas[inicio].trim() === '') inicio += 1;
  if (inicio >= linhas.length) return texto;

  // "Aqui está o arquivo:" + cerca na linha seguinte -> descarta a frase.
  const primeira = linhas[inicio].trim();
  if (!eAberturaDeCerca(primeira) && primeira.endsWith(':') && primeira.length < 200) {
    let proxima = inicio + 1;
    while (proxima < linhas.length && linhas[proxima].trim() === '') proxima += 1;
    if (proxima < linhas.length && eAberturaDeCerca(linhas[proxima])) {
      inicio = proxima;
    }
  }

  if (!eAberturaDeCerca(linhas[inicio])) return texto;

  const abertura = linhas[inicio].trim();
  let fim = -1;
  for (let i = linhas.length - 1; i > inicio; i -= 1) {
    if (fechaCerca(linhas[i], abertura)) {
      fim = i;
      break;
    }
  }

  // Sem cerca de fechamento (saída cortada): remove só a abertura.
  return linhas.slice(inicio + 1, fim === -1 ? undefined : fim).join('\n');
}

function normalizarConteudo(texto) {
  let conteudo = String(texto || '')
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n');

  conteudo = removerCercaExterna(conteudo);
  conteudo = conteudo.trimEnd();

  return conteudo ? `${conteudo}\n` : '';
}

// JSON com comentários é normal nestes arquivos, então não os validamos.
const JSON_COM_COMENTARIOS = /^(tsconfig|jsconfig|\.eslintrc|\.babelrc)/i;

// Checagens baratas que pegam defeitos comuns. Devolve um aviso (texto) ou null;
// aviso não reprova o arquivo, só aparece para quem for revisar o código.
function verificarSintaxeBasica(caminho, conteudo) {
  const nome = caminho.split('/').pop();
  const minusculo = caminho.toLowerCase();

  if (minusculo.endsWith('.json') && !JSON_COM_COMENTARIOS.test(nome)) {
    try {
      JSON.parse(conteudo);
    } catch (erro) {
      return `JSON inválido: ${erro.message}`;
    }
  }

  if (!minusculo.endsWith('.md') && !minusculo.endsWith('.txt') && !minusculo.endsWith('.rst')) {
    if (/^\s*(`{3,}|~{3,})/m.test(conteudo)) {
      return 'O arquivo contém uma cerca de markdown (```) que provavelmente não deveria estar lá.';
    }
  }

  return null;
}

// Resultado final de um arquivo a partir da saída crua da IA.
//   status 'ok'       - completo
//   status 'truncado' - a IA bateu em max_tokens ou o arquivo passou do teto de tamanho
//   status 'falhou'   - a IA devolveu vazio
function processarSaidaArquivo({ texto, stopReason, caminho }) {
  let conteudo = normalizarConteudo(texto);

  if (!conteudo) {
    return { conteudo: '', status: 'falhou', erro: 'A IA devolveu um arquivo vazio.' };
  }

  let status = 'ok';
  let truncadoPor = null;
  const avisos = [];

  if (stopReason === 'max_tokens') {
    status = 'truncado';
    truncadoPor = 'max_tokens';
    avisos.push('A resposta da IA foi cortada antes de terminar; o arquivo pode estar incompleto.');
  }

  if (conteudo.length > MAX_CARACTERES_ARQUIVO) {
    const corte = conteudo.lastIndexOf('\n', MAX_CARACTERES_ARQUIVO);
    conteudo = `${conteudo.slice(0, corte > 0 ? corte : MAX_CARACTERES_ARQUIVO)}\n`;
    status = 'truncado';
    truncadoPor = truncadoPor || 'tamanho';
    avisos.push(`O arquivo passou de ${MAX_CARACTERES_ARQUIVO} caracteres e foi cortado.`);
  }

  const aviso = verificarSintaxeBasica(caminho, conteudo);
  if (aviso) avisos.push(aviso);

  return {
    conteudo,
    status,
    ...(truncadoPor && { truncadoPor }),
    ...(avisos.length > 0 && { aviso: avisos.join(' ') }),
  };
}

module.exports = {
  normalizarConteudo,
  removerCercaExterna,
  verificarSintaxeBasica,
  processarSaidaArquivo,
  MAX_CARACTERES_ARQUIVO,
};
