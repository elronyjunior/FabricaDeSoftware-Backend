// Limitador de concorrência: executa no máximo `maximo` tarefas assíncronas ao
// mesmo tempo, as demais esperam numa fila (FIFO). Existe só para a geração de
// código não disparar dezenas de chamadas simultâneas à IA (rate limit 429 e
// custo) - não vale puxar o p-limit como dependência por ~15 linhas.
function criarLimitador(maximo) {
  const limite = Math.max(1, Math.floor(maximo) || 1);
  let ativos = 0;
  const fila = [];

  function proximo() {
    if (ativos >= limite || fila.length === 0) return;

    const { tarefa, resolve, reject } = fila.shift();
    ativos += 1;

    Promise.resolve()
      .then(tarefa)
      .then(resolve, reject)
      .finally(() => {
        ativos -= 1;
        proximo();
      });
  }

  return function executar(tarefa) {
    return new Promise((resolve, reject) => {
      fila.push({ tarefa, resolve, reject });
      proximo();
    });
  };
}

module.exports = { criarLimitador };
