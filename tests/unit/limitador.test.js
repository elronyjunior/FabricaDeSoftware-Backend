const { criarLimitador } = require('../../service/codegen/limitador');

function atraso(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('criarLimitador', () => {
  it('nunca passa do teto de tarefas simultâneas', async () => {
    const limitar = criarLimitador(3);
    let ativas = 0;
    let maximoObservado = 0;

    const tarefas = Array.from({ length: 12 }, (_, i) =>
      limitar(async () => {
        ativas += 1;
        maximoObservado = Math.max(maximoObservado, ativas);
        await atraso(5);
        ativas -= 1;
        return i;
      })
    );

    const resultados = await Promise.all(tarefas);

    expect(maximoObservado).toBe(3);
    expect(resultados).toEqual(Array.from({ length: 12 }, (_, i) => i));
  });

  it('atende em ordem de chegada (FIFO)', async () => {
    const limitar = criarLimitador(1);
    const ordem = [];

    await Promise.all(
      [1, 2, 3, 4].map((n) =>
        limitar(async () => {
          await atraso(2);
          ordem.push(n);
        })
      )
    );

    expect(ordem).toEqual([1, 2, 3, 4]);
  });

  it('uma tarefa que falha não trava as seguintes', async () => {
    const limitar = criarLimitador(1);

    const falha = limitar(async () => {
      throw new Error('boom');
    });
    const sucesso = limitar(async () => 'ok');

    await expect(falha).rejects.toThrow('boom');
    await expect(sucesso).resolves.toBe('ok');
  });

  it('aceita tarefa síncrona e que lança de forma síncrona', async () => {
    const limitar = criarLimitador(2);

    await expect(limitar(() => 7)).resolves.toBe(7);
    await expect(
      limitar(() => {
        throw new Error('sync');
      })
    ).rejects.toThrow('sync');
  });

  it('trata teto inválido como 1', async () => {
    const limitar = criarLimitador(0);
    let ativas = 0;
    let maximo = 0;

    await Promise.all(
      [1, 2, 3].map(() =>
        limitar(async () => {
          ativas += 1;
          maximo = Math.max(maximo, ativas);
          await atraso(2);
          ativas -= 1;
        })
      )
    );

    expect(maximo).toBe(1);
  });
});
