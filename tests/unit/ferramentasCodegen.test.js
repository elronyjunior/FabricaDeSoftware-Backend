const {
  DEFINICOES_FERRAMENTAS,
  criarExecutor,
  MAX_CARACTERES_LEITURA,
  MAX_RESULTADOS_BUSCA,
} = require('../../service/codegen/ferramentas');

const PLANO = {
  camadas: [
    { nome: 'Base', arquivos: [{ caminho: 'src/db.js', descricao: 'Conexão com o banco' }] },
    {
      nome: 'Rotas',
      arquivos: [
        { caminho: 'src/rotas.js', descricao: 'Rotas da API' },
        { caminho: 'src/ruim.js', descricao: 'Falhou' },
      ],
    },
  ],
};

function novoEstado() {
  return new Map([
    ['src/db.js', { status: 'ok', conteudo: "const { Pool } = require('pg');\nfunction conectar() {}\nmodule.exports = { conectar };" }],
    ['src/ruim.js', { status: 'falhou', conteudo: '', erro: 'x' }],
    ['src/extra.js', { status: 'ok', conteudo: 'export const extra = 1;', descricao: 'Criado no reparo' }],
  ]);
}

describe('definições das ferramentas', () => {
  it('tem as três ferramentas com schema de objeto', () => {
    expect(DEFINICOES_FERRAMENTAS.map((f) => f.name)).toEqual(['listar_arquivos', 'ler_arquivo', 'buscar_no_codigo']);
    for (const f of DEFINICOES_FERRAMENTAS) {
      expect(f.input_schema.type).toBe('object');
      expect(typeof f.description).toBe('string');
    }
  });
});

describe('executor das ferramentas', () => {
  it('listar_arquivos mostra plano + extras com o estado de cada um', async () => {
    const executar = criarExecutor({ plano: PLANO, gerados: novoEstado() });

    const lista = await executar('listar_arquivos', {});

    expect(lista).toContain('- src/db.js [escrito] — Conexão com o banco');
    expect(lista).toContain('- src/rotas.js [ainda não escrito] — Rotas da API');
    expect(lista).toContain('- src/ruim.js [falhou na geração (não existe)]');
    expect(lista).toContain('- src/extra.js [escrito] — Criado no reparo');
  });

  it('ler_arquivo devolve o conteúdo numerado e aceita intervalo de linhas', async () => {
    const executar = criarExecutor({ plano: PLANO, gerados: novoEstado() });

    const inteiro = await executar('ler_arquivo', { caminho: 'src/db.js' });
    expect(inteiro).toContain('=== src/db.js ===');
    expect(inteiro).toContain('   3| module.exports = { conectar };');

    const trecho = await executar('ler_arquivo', { caminho: './src/db.js', linha_inicial: 2, linha_final: 2 });
    expect(trecho).toContain('(linhas 2-2 de 3)');
    expect(trecho).toContain('   2| function conectar() {}');
    expect(trecho).not.toContain('require');
  });

  it('ler_arquivo de arquivo ainda não escrito devolve a descrição do plano', async () => {
    const executar = criarExecutor({ plano: PLANO, gerados: novoEstado() });

    expect(await executar('ler_arquivo', { caminho: 'src/rotas.js' })).toContain('ainda não foi escrito');
  });

  it('ler_arquivo de caminho inexistente vira erro (que volta para a IA)', async () => {
    const executar = criarExecutor({ plano: PLANO, gerados: novoEstado() });

    await expect(executar('ler_arquivo', { caminho: 'nao/existe.js' })).rejects.toThrow('não existe no projeto');
    await expect(executar('ler_arquivo', {})).rejects.toThrow('Informe o caminho');
  });

  it('ler_arquivo corta leituras gigantes', async () => {
    const gerados = new Map([['src/db.js', { status: 'ok', conteudo: 'x'.repeat(MAX_CARACTERES_LEITURA * 2) }]]);
    const executar = criarExecutor({ plano: PLANO, gerados });

    const r = await executar('ler_arquivo', { caminho: 'src/db.js' });
    expect(r).toContain('leitura cortada');
    expect(r.length).toBeLessThan(MAX_CARACTERES_LEITURA + 300);
  });

  it('buscar_no_codigo acha linhas sem diferenciar maiúsculas e ignora arquivos que falharam', async () => {
    const executar = criarExecutor({ plano: PLANO, gerados: novoEstado() });

    expect(await executar('buscar_no_codigo', { texto: 'CONECTAR' })).toBe(
      'src/db.js:2: function conectar() {}\nsrc/db.js:3: module.exports = { conectar };'
    );
    expect(await executar('buscar_no_codigo', { texto: 'inexistente' })).toContain('Nenhum arquivo escrito contém');
    await expect(executar('buscar_no_codigo', { texto: 'a' })).rejects.toThrow('pelo menos 2');
  });

  it('buscar_no_codigo limita a quantidade de resultados', async () => {
    const muitas = Array.from({ length: MAX_RESULTADOS_BUSCA + 10 }, () => 'alvo').join('\n');
    const executar = criarExecutor({ plano: PLANO, gerados: new Map([['src/db.js', { status: 'ok', conteudo: muitas }]]) });

    const r = await executar('buscar_no_codigo', { texto: 'alvo' });
    expect(r.split('\n').filter((l) => l.startsWith('src/db.js:'))).toHaveLength(MAX_RESULTADOS_BUSCA);
    expect(r).toContain('mais resultados omitidos');
  });

  it('lê sempre o estado ATUAL da geração', async () => {
    const gerados = novoEstado();
    const executar = criarExecutor({ plano: PLANO, gerados });

    gerados.set('src/rotas.js', { status: 'ok', conteudo: "router.get('/x')" });

    expect(await executar('ler_arquivo', { caminho: 'src/rotas.js' })).toContain("router.get('/x')");
  });

  it('ferramenta desconhecida vira erro', async () => {
    const executar = criarExecutor({ plano: PLANO, gerados: novoEstado() });
    await expect(executar('apagar_tudo', {})).rejects.toThrow('Ferramenta desconhecida');
  });
});
