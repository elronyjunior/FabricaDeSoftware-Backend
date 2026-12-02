// Diff por linhas em "trechos" para a refatoração: cada trecho é um bloco
// contínuo de linhas removidas e/ou adicionadas entre linhas iguais. A pessoa
// escolhe quais trechos aceitar e aplicarTrechos monta o arquivo final a partir
// do original: trecho escolhido entra com as linhas novas, o resto fica como
// estava. Nada de "patch com fuzz": o diff é recalculado de forma determinística
// sobre o mesmo par (antigo, novo), então os índices sempre batem.

const { diffArrays } = require('diff');

// Linhas iguais mostradas antes e depois de cada trecho (só para exibição).
const LINHAS_DE_CONTEXTO = 3;

function linhasDe(texto) {
  return (typeof texto === 'string' ? texto : '').split('\n');
}

// [{ igual: true, linhas }] | [{ igual: false, removidas, adicionadas }]
function blocosDoDiff(antigo, novo) {
  const blocos = [];
  for (const parte of diffArrays(linhasDe(antigo), linhasDe(novo))) {
    if (!parte.added && !parte.removed) {
      blocos.push({ igual: true, linhas: parte.value });
      continue;
    }
    let ultimo = blocos[blocos.length - 1];
    if (!ultimo || ultimo.igual) {
      ultimo = { igual: false, removidas: [], adicionadas: [] };
      blocos.push(ultimo);
    }
    (parte.removed ? ultimo.removidas : ultimo.adicionadas).push(...parte.value);
  }
  return blocos;
}

// Trechos para a tela: posição (linha antiga/nova, começando em 1), linhas
// removidas/adicionadas e um pouco de contexto.
function calcularTrechos(antigo, novo) {
  const blocos = blocosDoDiff(antigo, novo);
  const trechos = [];
  let linhaAntiga = 1;
  let linhaNova = 1;

  blocos.forEach((bloco, i) => {
    if (bloco.igual) {
      linhaAntiga += bloco.linhas.length;
      linhaNova += bloco.linhas.length;
      return;
    }
    const anterior = blocos[i - 1];
    const seguinte = blocos[i + 1];
    trechos.push({
      indice: trechos.length,
      linha_antiga: linhaAntiga,
      linha_nova: linhaNova,
      removidas: bloco.removidas,
      adicionadas: bloco.adicionadas,
      contexto_antes: anterior?.igual ? anterior.linhas.slice(-LINHAS_DE_CONTEXTO) : [],
      contexto_depois: seguinte?.igual ? seguinte.linhas.slice(0, LINHAS_DE_CONTEXTO) : [],
    });
    linhaAntiga += bloco.removidas.length;
    linhaNova += bloco.adicionadas.length;
  });

  return trechos;
}

// O arquivo com só os trechos escolhidos aplicados (índices de calcularTrechos).
function aplicarTrechos(antigo, novo, indices) {
  const escolhidos = new Set(indices);
  const saida = [];
  let indice = 0;
  for (const bloco of blocosDoDiff(antigo, novo)) {
    if (bloco.igual) {
      saida.push(...bloco.linhas);
      continue;
    }
    saida.push(...(escolhidos.has(indice) ? bloco.adicionadas : bloco.removidas));
    indice += 1;
  }
  return saida.join('\n');
}

// Contagem para resumos ("+12 −3").
function contarLinhas(trechos) {
  let adicionadas = 0;
  let removidas = 0;
  for (const trecho of trechos) {
    adicionadas += trecho.adicionadas.length;
    removidas += trecho.removidas.length;
  }
  return { adicionadas, removidas };
}

module.exports = { calcularTrechos, aplicarTrechos, contarLinhas, LINHAS_DE_CONTEXTO };
