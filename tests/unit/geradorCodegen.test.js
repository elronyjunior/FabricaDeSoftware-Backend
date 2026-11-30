// Gerador de código com a IA e o banco mockados: só a orquestração em camadas.
jest.mock('../../service/ai/claudeService', () => ({
  chatJson: jest.fn(),
  chatJsonConversation: jest.fn(),
  chatText: jest.fn(),
}));
jest.mock('../../service/codegen/contexto', () => ({
  montarContextoCodegen: jest.fn(),
}));

const { chatJson, chatText } = require('../../service/ai/claudeService');
const { montarContextoCodegen } = require('../../service/codegen/contexto');
const { codegen } = require('../../config/env');
const { FalhaFatalDaIaError } = require('../../service/ai/errosIa');
const {
  gerarCodigoProjeto,
  gerarArquivo,
  selecionarDependencias,
  extrairResumo,
} = require('../../service/codegen/gerador');

const CTX = {
  projeto: {
    id: 1,
    nome_projeto: 'API de Clima',
    descricao: 'd',
    modelo_projeto: 'm',
    tipo: 'API',
    complexidade: 'media',
    escopo: 'e',
  },
  tecnologias: [{ nome: 'Node.js', categoria: 'Backend' }],
  requisitos: [{ tipo: 'Funcional', prioridade: 'Alta', titulo: 'RF-001 Consultar', descricao: 'x' }],
  documentos: [],
};

function planoBruto() {
  return {
    titulo: 'Código-Fonte - API de Clima',
    resumo_arquitetura: 'API em camadas',
    stack: ['Node.js'],
    convencoes: ['CommonJS'],
    camadas: [
      { nome: 'Banco', arquivos: [{ caminho: 'db/schema.sql', descricao: 'tabelas', depende_de: [] }] },
      {
        nome: 'Serviços',
        arquivos: [
          { caminho: 'src/clima.js', descricao: 'serviço', depende_de: ['db/schema.sql'] },
          { caminho: 'src/util.js', descricao: 'util', depende_de: [] },
        ],
      },
      {
        nome: 'App',
        arquivos: [{ caminho: 'src/app.js', descricao: 'app', depende_de: ['src/clima.js'] }],
      },
      {
        // manifestos ficam na última camada, para enxergarem o que o código usa
        nome: 'Empacotamento',
        arquivos: [{ caminho: 'package.json', descricao: 'manifesto', depende_de: ['src/app.js'] }],
      },
    ],
  };
}

const CONTEUDOS = {
  'db/schema.sql': 'CREATE TABLE clima (id int);',
  'src/clima.js': "const pg = require('pg');\nmodule.exports = {};",
  'src/util.js': 'module.exports = {};',
  'src/app.js': "const express = require('express');\nconst port = process.env.PORT;",
  'package.json': '{ "name": "api-clima" }',
};

// O prompt do arquivo termina com "- Caminho: <alvo>"; o mock responde com o
// conteúdo combinado para esse alvo.
function caminhoAlvo(user) {
  return /- Caminho: (.+)\n/.exec(user)[1].trim();
}

function mockarIaFeliz() {
  chatJson.mockResolvedValue(planoBruto());
  chatText.mockImplementation(async ({ user }) => ({
    texto: CONTEUDOS[caminhoAlvo(user)],
    stopReason: 'end_turn',
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
  chatJson.mockReset();
  chatText.mockReset();
  montarContextoCodegen.mockResolvedValue(CTX);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('gerarCodigoProjeto', () => {
  it('cada arquivo recebe as ferramentas de leitura, a parte fixa separada (cache) e soma o uso', async () => {
    mockarIaFeliz();
    chatJson.mockImplementation(async ({ onUso }) => {
      onUso({ input_tokens: 1000, output_tokens: 300 }, 1);
      return planoBruto();
    });
    const implementacao = chatText.getMockImplementation();
    chatText.mockImplementation(async (args) => {
      args.onUso({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 900 }, 1);
      return implementacao(args);
    });

    const { uso } = await gerarCodigoProjeto({ projetoId: 1 });

    const chamadas = chatText.mock.calls.map(([args]) => args);
    expect(chamadas.every((a) => a.ferramentas.map((f) => f.name).join() === 'listar_arquivos,ler_arquivo,buscar_no_codigo')).toBe(true);
    // A parte fixa (contexto + plano) é a MESMA em todas as chamadas: é o que o cache reaproveita.
    expect(new Set(chamadas.map((a) => a.userFixo)).size).toBe(1);
    expect(chamadas.every((a) => a.userVariavel.includes('ARQUIVO A ESCREVER AGORA'))).toBe(true);

    // As ferramentas leem o estado da geração: no fim, todos os arquivos estão escritos.
    const lista = await chamadas[0].executarFerramenta('listar_arquivos', {});
    expect(lista).toContain('- db/schema.sql [escrito]');
    expect(lista).not.toContain('ainda não escrito');

    expect(uso).toEqual({
      chamadas: 1 + chamadas.length,
      leituras: 1, // a chamada a listar_arquivos acima
      input_tokens: 1000 + 10 * chamadas.length,
      output_tokens: 300 + 5 * chamadas.length,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 900 * chamadas.length,
    });
  });

  it('gera todos os arquivos em ordem do plano e reporta progresso', async () => {
    mockarIaFeliz();
    const patches = [];

    const { plano, arquivos, ctx } = await gerarCodigoProjeto({
      projetoId: 1,
      onProgresso: (patch) => patches.push(patch),
    });

    expect(ctx).toBe(CTX);
    expect(plano.camadas).toHaveLength(4);
    expect(arquivos.map((a) => a.caminho)).toEqual([
      'db/schema.sql',
      'src/clima.js',
      'src/util.js',
      'src/app.js',
      'package.json',
    ]);
    expect(arquivos.every((a) => a.status === 'ok')).toBe(true);
    expect(arquivos[0]).toMatchObject({ linguagem: 'sql', descricao: 'tabelas', conteudo: 'CREATE TABLE clima (id int);\n' });

    expect(patches[0]).toEqual({ stage: 'montando_contexto' });
    expect(patches[1]).toEqual({ stage: 'planejando_arquitetura' });

    const progressos = patches.filter((p) => p.stage === 'gerando_codigo').map((p) => p.progress);
    const ultimo = progressos[progressos.length - 1];
    expect(ultimo).toEqual({
      camada: 4,
      camadasTotal: 4,
      camadaNome: 'Empacotamento',
      arquivosConcluidos: 5,
      arquivosTotal: 5,
    });
    // arquivosConcluidos nunca diminui
    for (let i = 1; i < progressos.length; i += 1) {
      expect(progressos[i].arquivosConcluidos).toBeGreaterThanOrEqual(progressos[i - 1].arquivosConcluidos);
    }
  });

  it('camadas seguintes enxergam o código REAL das anteriores', async () => {
    mockarIaFeliz();

    await gerarCodigoProjeto({ projetoId: 1 });

    const promptDe = (caminho) =>
      chatText.mock.calls.map(([args]) => args.user).find((user) => caminhoAlvo(user) === caminho);

    // clima.js depende de db/schema.sql
    expect(promptDe('src/clima.js')).toContain('CREATE TABLE clima (id int);');
    // app.js depende de clima.js
    expect(promptDe('src/app.js')).toContain("const pg = require('pg');");
    // package.json (agregador) recebe o resumo de imports/env dos anteriores
    expect(promptDe('package.json')).toContain("const express = require('express');");
    expect(promptDe('package.json')).toContain('process.env.PORT');
    // o primeiro arquivo não tem código anterior
    expect(promptDe('db/schema.sql')).toContain('nenhum: este arquivo não depende de código já escrito');
  });

  it('respeita o teto de concorrência dentro da camada', async () => {
    const original = codegen.concorrencia;
    codegen.concorrencia = 2;

    try {
      const bruto = {
        ...planoBruto(),
        camadas: [
          {
            nome: 'Tudo',
            arquivos: Array.from({ length: 7 }, (_, i) => ({ caminho: `src/f${i}.js`, descricao: 'f', depende_de: [] })),
          },
        ],
      };
      chatJson.mockResolvedValue(bruto);

      let ativas = 0;
      let maximo = 0;
      chatText.mockImplementation(async () => {
        ativas += 1;
        maximo = Math.max(maximo, ativas);
        await new Promise((resolve) => setTimeout(resolve, 10));
        ativas -= 1;
        return { texto: 'const x = 1;', stopReason: 'end_turn' };
      });

      const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

      expect(arquivos).toHaveLength(7);
      expect(maximo).toBe(2);
    } finally {
      codegen.concorrencia = original;
    }
  });

  it('a falha de UM arquivo não derruba o job', async () => {
    chatJson.mockResolvedValue(planoBruto());
    chatText.mockImplementation(async ({ user }) => {
      const alvo = caminhoAlvo(user);
      if (alvo === 'src/util.js') throw new Error('429 rate limit');
      return { texto: CONTEUDOS[alvo], stopReason: 'end_turn' };
    });

    const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    const util = arquivos.find((a) => a.caminho === 'src/util.js');
    expect(util).toMatchObject({ status: 'falhou', conteudo: '' });
    expect(util.erro).toContain('429 rate limit');
    expect(arquivos.filter((a) => a.status === 'ok')).toHaveLength(4);
  });

  it('aborta quando NENHUM arquivo da primeira camada sai', async () => {
    chatJson.mockResolvedValue(planoBruto());
    chatText.mockRejectedValue(new Error('credit balance is too low'));

    await expect(gerarCodigoProjeto({ projetoId: 1 })).rejects.toThrow(/primeira camada.*credit balance/);
    // não gastou chamadas nas camadas seguintes: 2 tentativas só do 1º arquivo
    expect(chatText).toHaveBeenCalledTimes(2);
  });

  it('um plano estruturalmente quebrado é corrigido pela IA numa segunda chamada', async () => {
    const quebrado = { ...planoBruto(), camadas: [{ nome: 'Só inválidos', arquivos: [{ caminho: '.env' }, { caminho: '../x.js' }] }] };
    chatJson.mockResolvedValueOnce(quebrado).mockResolvedValueOnce(planoBruto());
    chatText.mockImplementation(async ({ user }) => ({ texto: CONTEUDOS[caminhoAlvo(user)], stopReason: 'end_turn' }));

    const { plano } = await gerarCodigoProjeto({ projetoId: 1 });

    expect(plano.camadas).toHaveLength(4);
    expect(chatJson).toHaveBeenCalledTimes(2);
    expect(chatJson.mock.calls[0][0].user).not.toContain('o plano anterior foi REJEITADO');
    expect(chatJson.mock.calls[1][0].user).toContain('o plano anterior foi REJEITADO');
    expect(chatJson.mock.calls[1][0].user).toContain('nenhum arquivo com caminho válido');
  });

  it('plano acima dos limites é REDUZIDO por prioridade, sem nova chamada à IA', async () => {
    // 8 camadas x 5 arquivos = 40 arquivos (limites: 30 arquivos e 6 camadas)
    const grande = {
      ...planoBruto(),
      camadas: Array.from({ length: 8 }, (_, c) => ({
        nome: `Camada ${c + 1}`,
        arquivos: Array.from({ length: 5 }, (_, i) => ({
          caminho: `src/c${c}_${i}.js`,
          descricao: 'x',
          prioridade: c < 4 ? 1 : 3,
        })),
      })),
    };
    chatJson.mockResolvedValue(grande);
    chatText.mockResolvedValue({ texto: 'const x = 1;', stopReason: 'end_turn' });

    const { plano, arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    expect(chatJson).toHaveBeenCalledTimes(1);
    expect(arquivos).toHaveLength(30);
    expect(plano.camadas.length).toBeLessThanOrEqual(6);
    expect(plano.ajustes.length).toBeGreaterThanOrEqual(1);
    expect(plano.descartados).toHaveLength(10);
    // os 20 de prioridade 1 (camadas 1-4) ficaram todos
    expect(arquivos.filter((a) => /src\/c[0-3]_/.test(a.caminho))).toHaveLength(20);
    expect(chatText).toHaveBeenCalledTimes(30);
  });

  it('falha com mensagem clara se o plano continua inválido na segunda tentativa', async () => {
    chatJson.mockResolvedValue({ camadas: [] });

    await expect(gerarCodigoProjeto({ projetoId: 1 })).rejects.toThrow(/plano de arquivos válido/);
    expect(chatJson).toHaveBeenCalledTimes(2);
    expect(chatText).not.toHaveBeenCalled();
  });

  it('projeto inexistente', async () => {
    montarContextoCodegen.mockResolvedValue(null);

    await expect(gerarCodigoProjeto({ projetoId: 999 })).rejects.toThrow('Projeto não encontrado');
    expect(chatJson).not.toHaveBeenCalled();
  });

  it('repassa as instruções extras ao planejamento e aos arquivos', async () => {
    mockarIaFeliz();

    await gerarCodigoProjeto({ projetoId: 1, instrucoesExtras: 'Usar TypeScript' });

    expect(chatJson.mock.calls[0][0].user).toContain('Usar TypeScript');
    expect(chatText.mock.calls[0][0].user).toContain('Usar TypeScript');
  });
});

describe('erros fatais da API (limite de uso, créditos, chave)', () => {
  // Imita o APIError do SDK: status HTTP + corpo estruturado + message com JSON cru.
  function erroDeLimite() {
    const corpo = {
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.',
      },
    };
    return Object.assign(new Error(`400 ${JSON.stringify(corpo)}`), { status: 400, error: corpo });
  }

  it('já na primeira chamada: aborta com a mensagem em português, sem repetir a tentativa', async () => {
    chatJson.mockResolvedValue(planoBruto());
    chatText.mockRejectedValue(erroDeLimite());

    const execucao = gerarCodigoProjeto({ projetoId: 1 });

    await expect(execucao).rejects.toBeInstanceOf(FalhaFatalDaIaError);
    await expect(execucao).rejects.toThrow(/O limite de uso da API da Claude foi atingido.*2026-12-01/);
    expect(chatText).toHaveBeenCalledTimes(1); // nenhuma segunda tentativa
  });

  it('no meio da geração: para de chamar a IA e não entrega um código cheio de arquivos "falhou"', async () => {
    const original = codegen.concorrencia;
    codegen.concorrencia = 2;

    try {
      // camada 1 com 1 arquivo (ok); camada 2 com 8 arquivos, o 1º dispara o erro fatal
      chatJson.mockResolvedValue({
        ...planoBruto(),
        camadas: [
          { nome: 'Base', arquivos: [{ caminho: 'src/base.js', descricao: 'b', depende_de: [] }] },
          {
            nome: 'Resto',
            arquivos: Array.from({ length: 8 }, (_, i) => ({ caminho: `src/r${i}.js`, descricao: 'r', depende_de: [] })),
          },
        ],
      });
      chatText.mockImplementation(async ({ user }) => {
        if (caminhoAlvo(user) === 'src/r0.js') throw erroDeLimite();
        return { texto: 'const x = 1;', stopReason: 'end_turn' };
      });

      await expect(gerarCodigoProjeto({ projetoId: 1 })).rejects.toBeInstanceOf(FalhaFatalDaIaError);

      // 1 (base) + no máximo 2 em andamento na camada 2: os 6 da fila nunca chamam a IA
      expect(chatText.mock.calls.length).toBeLessThanOrEqual(3);
    } finally {
      codegen.concorrencia = original;
    }
  });

  it('chave inválida (401) também aborta', async () => {
    chatJson.mockResolvedValue(planoBruto());
    chatText.mockRejectedValue(Object.assign(new Error('401 invalid x-api-key'), { status: 401 }));

    await expect(gerarCodigoProjeto({ projetoId: 1 })).rejects.toThrow(/chave da API da Claude é inválida/);
    expect(chatText).toHaveBeenCalledTimes(1);
  });

  it('um erro comum de um arquivo (não fatal) continua só falhando aquele arquivo', async () => {
    chatJson.mockResolvedValue(planoBruto());
    chatText.mockImplementation(async ({ user }) => {
      if (caminhoAlvo(user) === 'src/util.js') {
        throw Object.assign(new Error('529 overloaded'), { status: 529, error: { error: { message: 'Overloaded' } } });
      }
      return { texto: CONTEUDOS[caminhoAlvo(user)], stopReason: 'end_turn' };
    });

    const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    const util = arquivos.find((a) => a.caminho === 'src/util.js');
    expect(util).toMatchObject({ status: 'falhou', erro: 'Overloaded' }); // frase da API, sem o JSON cru
    expect(arquivos.filter((a) => a.status === 'ok')).toHaveLength(4);
  });

  it('erro fatal no planejamento chega ao chamador (que o traduz para o usuário)', async () => {
    chatJson.mockRejectedValue(erroDeLimite());

    await expect(gerarCodigoProjeto({ projetoId: 1 })).rejects.toMatchObject({ status: 400 });
    expect(chatText).not.toHaveBeenCalled();
  });

  it('limite atingido durante o reparo de imports: o código já gerado é mantido, com aviso no importador', async () => {
    chatJson.mockResolvedValue({
      ...planoBruto(),
      camadas: [
        { nome: 'Base', arquivos: [{ caminho: 'src/db.ts', descricao: 'db', depende_de: [] }] },
        { nome: 'App', arquivos: [{ caminho: 'src/app.ts', descricao: 'app', depende_de: ['src/db.ts'] }] },
      ],
    });
    chatText.mockImplementation(async ({ user }) => {
      if (user.includes('ARQUIVO QUE FALTA NO PROJETO')) throw erroDeLimite();
      return {
        texto: caminhoAlvo(user) === 'src/db.ts' ? 'export const db = 1;' : "import { x } from './nao-existe';\nexport const a = x;",
        stopReason: 'end_turn',
      };
    });

    const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    expect(arquivos.map((a) => a.caminho)).toEqual(['src/db.ts', 'src/app.ts']);
    expect(arquivos.every((a) => a.status === 'ok')).toBe(true);
    expect(arquivos.find((a) => a.caminho === 'src/app.ts').aviso).toContain('"./nao-existe"');
  });
});

describe('verificação de consistência (imports quebrados)', () => {
  // Plano de TypeScript: o app.module importa um arquivo que o plano esqueceu.
  const PLANO_TS = {
    titulo: 'Código-Fonte - Teste',
    resumo_arquitetura: 'API',
    stack: ['Node.js', 'NestJS'],
    convencoes: ['ESM'],
    camadas: [
      { nome: 'Base', arquivos: [{ caminho: 'src/db.ts', descricao: 'conexão', depende_de: [] }] },
      {
        nome: 'App',
        arquivos: [{ caminho: 'src/app.module.ts', descricao: 'módulo raiz', depende_de: ['src/db.ts'] }],
      },
    ],
  };

  const CODIGOS_TS = {
    'src/db.ts': 'export const db = 1;',
    'src/app.module.ts':
      "import { db } from './db';\nimport { JwtStrategy } from './auth/jwt.strategy';\nexport class AppModule { s = JwtStrategy; d = db; }",
  };

  const ehPedidoDeArquivoFaltante = (user) => user.includes('ARQUIVO QUE FALTA NO PROJETO');

  function mockarTs({ faltantes = {}, falhar = [] } = {}) {
    chatJson.mockResolvedValue(PLANO_TS);
    chatText.mockImplementation(async ({ user }) => {
      const alvo = caminhoAlvo(user);
      if (falhar.includes(alvo)) throw new Error('boom');
      const texto = ehPedidoDeArquivoFaltante(user) ? faltantes[alvo] : CODIGOS_TS[alvo];
      return { texto, stopReason: 'end_turn' };
    });
  }

  it('gera o arquivo que faltava, usando o código de quem o importa como especificação', async () => {
    mockarTs({ faltantes: { 'src/auth/jwt.strategy.ts': 'export class JwtStrategy {}' } });
    const patches = [];

    const { plano, arquivos } = await gerarCodigoProjeto({ projetoId: 1, onProgresso: (p) => patches.push(p) });

    const criado = arquivos.find((a) => a.caminho === 'src/auth/jwt.strategy.ts');
    expect(criado).toMatchObject({ status: 'ok', conteudo: 'export class JwtStrategy {}\n', linguagem: 'typescript' });
    expect(criado.aviso).toMatch(/criado automaticamente/i);

    // entra no plano numa camada final, para camadas e arquivos continuarem batendo
    const ultima = plano.camadas[plano.camadas.length - 1];
    expect(ultima.nome).toBe('Complementos (imports que faltavam)');
    expect(ultima.arquivos.map((a) => a.caminho)).toEqual(['src/auth/jwt.strategy.ts']);
    expect(arquivos.map((a) => a.caminho)).toEqual(['src/db.ts', 'src/app.module.ts', 'src/auth/jwt.strategy.ts']);

    // o importador não ganha aviso: o problema foi resolvido
    expect(arquivos.find((a) => a.caminho === 'src/app.module.ts').aviso).toBeUndefined();

    // o pedido leva o import e o código de quem importa
    const pedido = chatText.mock.calls.map(([args]) => args.user).find(ehPedidoDeArquivoFaltante);
    expect(pedido).toContain("`import { JwtStrategy } from './auth/jwt.strategy'`");
    expect(pedido).toContain('=== src/app.module.ts ===');
    expect(pedido).toContain('export class AppModule');
    expect(pedido).toContain('- Caminho: src/auth/jwt.strategy.ts');

    expect(patches.some((p) => p.stage === 'verificando_consistencia')).toBe(true);
  });

  it('projeto consistente: nenhuma chamada extra e nenhuma etapa de verificação anunciada', async () => {
    chatJson.mockResolvedValue(PLANO_TS);
    chatText.mockImplementation(async ({ user }) => ({
      texto: caminhoAlvo(user) === 'src/db.ts' ? 'export const db = 1;' : "import { db } from './db';\nexport class AppModule {}",
      stopReason: 'end_turn',
    }));
    const patches = [];

    const { arquivos } = await gerarCodigoProjeto({ projetoId: 1, onProgresso: (p) => patches.push(p) });

    expect(chatText).toHaveBeenCalledTimes(2);
    expect(arquivos).toHaveLength(2);
    expect(patches.some((p) => p.stage === 'verificando_consistencia')).toBe(false);
  });

  it('se não conseguir gerar o que falta, avisa no arquivo que importa e não polui o plano', async () => {
    mockarTs({ falhar: ['src/auth/jwt.strategy.ts'] });

    const { plano, arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    expect(arquivos.map((a) => a.caminho)).toEqual(['src/db.ts', 'src/app.module.ts']);
    expect(plano.camadas.map((c) => c.nome)).toEqual(['Base', 'App']);
    expect(arquivos.find((a) => a.caminho === 'src/app.module.ts').aviso).toBe(
      'Importa "./auth/jwt.strategy", mas esse arquivo não existe no projeto.'
    );
  });

  it('um arquivo criado no reparo que importa outro inexistente ganha uma segunda rodada', async () => {
    mockarTs({
      faltantes: {
        'src/auth/jwt.strategy.ts': "import { Opcoes } from './opcoes';\nexport class JwtStrategy { o = Opcoes; }",
        'src/auth/opcoes.ts': 'export const Opcoes = {};',
      },
    });

    const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    expect(arquivos.map((a) => a.caminho)).toEqual([
      'src/db.ts',
      'src/app.module.ts',
      'src/auth/jwt.strategy.ts',
      'src/auth/opcoes.ts',
    ]);
    expect(arquivos.every((a) => a.status === 'ok')).toBe(true);
  });

  it('limita a 10 os arquivos criados no reparo', async () => {
    const importa = Array.from({ length: 13 }, (_, i) => `import { M${i} } from './faltando/m${i}';`).join('\n');
    chatJson.mockResolvedValue(PLANO_TS);
    chatText.mockImplementation(async ({ user }) => {
      const alvo = caminhoAlvo(user);
      if (ehPedidoDeArquivoFaltante(user)) return { texto: `export const x = '${alvo}';`, stopReason: 'end_turn' };
      return { texto: alvo === 'src/db.ts' ? 'export const db = 1;' : importa, stopReason: 'end_turn' };
    });

    const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    const criados = arquivos.filter((a) => a.caminho.startsWith('src/faltando/'));
    expect(criados).toHaveLength(10);
    // o que passou do limite continua avisado no importador
    const aviso = arquivos.find((a) => a.caminho === 'src/app.module.ts').aviso;
    expect(aviso.match(/não existe no projeto/g)).toHaveLength(3);
  });

  it('dá uma nova chance a um arquivo planejado que falhou, se alguém o importa', async () => {
    // db.ts fica na MESMA camada de base.ts (se a camada inteira falhasse, o job abortaria)
    chatJson.mockResolvedValue({
      ...PLANO_TS,
      camadas: [
        {
          nome: 'Base',
          arquivos: [
            { caminho: 'src/base.ts', descricao: 'base', depende_de: [] },
            { caminho: 'src/db.ts', descricao: 'conexão', depende_de: [] },
          ],
        },
        { nome: 'App', arquivos: [{ caminho: 'src/app.module.ts', descricao: 'módulo raiz', depende_de: ['src/db.ts'] }] },
      ],
    });
    let tentativasDoDb = 0;
    chatText.mockImplementation(async ({ user }) => {
      const alvo = caminhoAlvo(user);
      if (alvo === 'src/db.ts') {
        tentativasDoDb += 1;
        if (!ehPedidoDeArquivoFaltante(user)) throw new Error('falha na geração normal'); // as 2 tentativas normais
        return { texto: 'export const db = 1;', stopReason: 'end_turn' };
      }
      if (alvo === 'src/base.ts') return { texto: 'export const base = 1;', stopReason: 'end_turn' };
      return { texto: "import { db } from './db';\nexport class AppModule { d = db; }", stopReason: 'end_turn' };
    });

    const { plano, arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    const db = arquivos.find((a) => a.caminho === 'src/db.ts');
    expect(db.status).toBe('ok');
    expect(db.conteudo).toBe('export const db = 1;\n');
    // substituído no lugar: não vira arquivo novo nem camada nova
    expect(arquivos.map((a) => a.caminho)).toEqual(['src/base.ts', 'src/db.ts', 'src/app.module.ts']);
    expect(plano.camadas.map((c) => c.nome)).toEqual(['Base', 'App']);
    expect(tentativasDoDb).toBe(3); // 2 da geração normal + 1 do reparo
  });

  it('só verifica JavaScript/TypeScript: outras stacks passam sem chamadas extras', async () => {
    chatJson.mockResolvedValue({
      ...PLANO_TS,
      camadas: [{ nome: 'App', arquivos: [{ caminho: 'app/main.py', descricao: 'entrada' }] }],
    });
    chatText.mockResolvedValue({ texto: 'from .modelos import x', stopReason: 'end_turn' });

    const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    expect(arquivos).toHaveLength(1);
    expect(chatText).toHaveBeenCalledTimes(1);
    expect(arquivos[0].aviso).toBeUndefined();
  });

  describe('pacotes importados x package.json', () => {
    const planoComManifesto = () => ({
      ...PLANO_TS,
      camadas: [
        ...PLANO_TS.camadas,
        { nome: 'Fecho', arquivos: [{ caminho: 'package.json', descricao: 'manifesto', depende_de: ['src/app.module.ts'] }] },
      ],
    });

    function mockarComManifesto(manifesto) {
      chatJson.mockResolvedValue(planoComManifesto());
      chatText.mockImplementation(async ({ user }) => {
        const alvo = caminhoAlvo(user);
        const texto = {
          'src/db.ts': 'export const db = 1;',
          'src/app.module.ts': "import { db } from './db';\nimport { v4 } from 'uuid';\nexport class AppModule { d = db; v = v4; }",
          'package.json': manifesto,
        }[alvo];
        return { texto, stopReason: 'end_turn' };
      });
    }

    it('avisa no package.json quando o código importa um pacote que ele não lista', async () => {
      mockarComManifesto('{ "dependencies": { "express": "^4.0.0" } }');

      const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

      const manifesto = arquivos.find((a) => a.caminho === 'package.json');
      expect(manifesto.status).toBe('ok');
      expect(manifesto.aviso).toBe(
        'O código importa pacotes que não estão nas dependências deste package.json: uuid.'
      );
    });

    it('sem aviso quando todos os pacotes estão declarados', async () => {
      mockarComManifesto('{ "dependencies": { "uuid": "^9.0.0" } }');

      const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

      expect(arquivos.find((a) => a.caminho === 'package.json').aviso).toBeUndefined();
    });
  });

  it('um erro inesperado na verificação não derruba o código já gerado', async () => {
    mockarTs();
    // o pedido do arquivo faltante quebra de forma síncrona dentro do reparo
    chatText.mockImplementation(async ({ user }) => {
      if (ehPedidoDeArquivoFaltante(user)) throw new Error('boom no reparo');
      return { texto: CODIGOS_TS[caminhoAlvo(user)], stopReason: 'end_turn' };
    });

    const { arquivos } = await gerarCodigoProjeto({ projetoId: 1 });

    expect(arquivos.map((a) => a.caminho)).toEqual(['src/db.ts', 'src/app.module.ts']);
    expect(arquivos.every((a) => a.status === 'ok')).toBe(true);
  });
});

describe('gerarArquivo', () => {
  const plano = {
    resumo_arquitetura: '',
    stack: [],
    convencoes: [],
    camadas: [{ nome: 'Única', arquivos: [{ caminho: 'src/a.js', descricao: 'a', depende_de: [] }] }],
  };
  const arquivo = plano.camadas[0].arquivos[0];

  function gerar() {
    return gerarArquivo({ ctx: CTX, plano, camadaIndice: 0, arquivo, gerados: new Map() });
  }

  it('arquivo cortado por max_tokens é refeito com mais espaço', async () => {
    chatText
      .mockResolvedValueOnce({ texto: 'const a = ', stopReason: 'max_tokens' })
      .mockResolvedValueOnce({ texto: 'const a = 1;', stopReason: 'end_turn' });

    const resultado = await gerar();

    expect(resultado).toMatchObject({ status: 'ok', conteudo: 'const a = 1;\n' });
    expect(chatText.mock.calls[0][0].maxTokens).toBe(12000);
    expect(chatText.mock.calls[1][0].maxTokens).toBe(24000);
  });

  it('cortado nas duas tentativas => truncado, mantendo o conteúdo parcial', async () => {
    chatText.mockResolvedValue({ texto: 'const a = ', stopReason: 'max_tokens' });

    const resultado = await gerar();

    expect(resultado.status).toBe('truncado');
    expect(resultado.conteudo).toBe('const a =\n');
    expect(resultado.aviso).toMatch(/cortada/);
    expect(resultado).not.toHaveProperty('truncadoPor');
    expect(chatText).toHaveBeenCalledTimes(2);
  });

  it('erro de rede numa tentativa é superado na seguinte', async () => {
    chatText
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce({ texto: 'const a = 1;', stopReason: 'end_turn' });

    const resultado = await gerar();

    expect(resultado.status).toBe('ok');
    expect(chatText).toHaveBeenCalledTimes(2);
  });

  it('falha nas duas tentativas => falhou com a mensagem do erro', async () => {
    chatText.mockRejectedValue(new Error('boom'));

    const resultado = await gerar();

    expect(resultado).toMatchObject({ status: 'falhou', conteudo: '', erro: 'boom' });
  });

  it('saída vazia nas duas tentativas => falhou', async () => {
    chatText.mockResolvedValue({ texto: '   ', stopReason: 'end_turn' });

    const resultado = await gerar();

    expect(resultado.status).toBe('falhou');
    expect(resultado.erro).toMatch(/vazio/);
  });

  it('usa o modelo de geração de código quando configurado', async () => {
    const original = codegen.modelo;
    codegen.modelo = 'modelo-rapido';
    chatText.mockResolvedValue({ texto: 'x', stopReason: 'end_turn' });

    try {
      await gerar();
      expect(chatText.mock.calls[0][0].model).toBe('modelo-rapido');
    } finally {
      codegen.modelo = original;
    }
  });

  it('mensagem de erro enorme é cortada', async () => {
    chatText.mockRejectedValue(new Error('e'.repeat(2000)));

    const resultado = await gerar();

    expect(resultado.erro.length).toBeLessThanOrEqual(300);
  });
});

describe('selecionarDependencias', () => {
  const plano = {
    camadas: [
      { nome: 'A', arquivos: [{ caminho: 'db/schema.sql' }, { caminho: 'src/ruim.js' }] },
      { nome: 'B', arquivos: [{ caminho: 'src/clima.js' }] },
      { nome: 'C', arquivos: [{ caminho: 'src/app.js' }, { caminho: 'README.md' }, { caminho: '.gitignore' }] },
    ],
  };
  const gerados = new Map([
    ['db/schema.sql', { status: 'ok', conteudo: 'SQL' }],
    ['src/ruim.js', { status: 'falhou', conteudo: '' }],
    ['src/clima.js', { status: 'ok', conteudo: "const x = require('x');\nconst y = 2;" }],
  ]);

  it('inclui o código completo das dependências declaradas e ignora as que falharam', () => {
    const arquivo = { caminho: 'src/app.js', depende_de: ['src/clima.js', 'src/ruim.js'] };

    const { completas } = selecionarDependencias({ arquivo, camadaIndice: 2, plano, gerados });

    expect(completas.map((c) => c.caminho)).toEqual(['src/clima.js']);
  });

  it('sem dependências declaradas, mostra só o RESUMO da camada imediatamente anterior', () => {
    const arquivo = { caminho: 'src/app.js', depende_de: [] };

    const { completas, resumoImports } = selecionarDependencias({ arquivo, camadaIndice: 2, plano, gerados });

    // O código completo não vai mais no prompt: a IA lê com ler_arquivo se precisar.
    expect(completas).toEqual([]);
    expect(resumoImports).toEqual([{ caminho: 'src/clima.js', imports: ["const x = require('x');"] }]);
  });

  it('primeira camada e .gitignore não recebem dependências', () => {
    expect(
      selecionarDependencias({ arquivo: { caminho: 'db/schema.sql', depende_de: [] }, camadaIndice: 0, plano, gerados })
    ).toEqual({ completas: [], resumoImports: [] });
    expect(
      selecionarDependencias({ arquivo: { caminho: '.gitignore', depende_de: [] }, camadaIndice: 2, plano, gerados })
    ).toEqual({ completas: [], resumoImports: [] });
  });

  it('agregadores recebem só o resumo de imports de todos os arquivos anteriores', () => {
    const { completas, resumoImports } = selecionarDependencias({
      arquivo: { caminho: 'README.md', depende_de: ['src/clima.js'] },
      camadaIndice: 2,
      plano,
      gerados,
    });

    expect(completas).toEqual([]);
    expect(resumoImports.map((r) => r.caminho)).toEqual(['db/schema.sql', 'src/clima.js']);
    expect(resumoImports[1].imports).toEqual(["const x = require('x');"]);
  });

  it('corta dependência gigante e respeita o orçamento total', () => {
    const grande = 'x'.repeat(30000);
    const muitos = new Map();
    const camadaA = [];
    for (let i = 0; i < 6; i += 1) {
      camadaA.push({ caminho: `src/g${i}.js` });
      muitos.set(`src/g${i}.js`, { status: 'ok', conteudo: grande });
    }
    const planoGrande = { camadas: [{ nome: 'A', arquivos: camadaA }, { nome: 'B', arquivos: [{ caminho: 'src/app.js' }] }] };

    const { completas } = selecionarDependencias({
      arquivo: { caminho: 'src/app.js', depende_de: camadaA.map((a) => a.caminho) },
      camadaIndice: 1,
      plano: planoGrande,
      gerados: muitos,
    });

    expect(completas.every((c) => c.truncado && c.conteudo.length === 12000)).toBe(true);
    const total = completas.reduce((soma, c) => soma + c.conteudo.length, 0);
    expect(total).toBeLessThanOrEqual(45000);
    expect(completas.length).toBe(3);
  });
});

describe('extrairResumo', () => {
  it('pega imports e uso de variáveis de ambiente de várias linguagens', () => {
    const codigo = [
      "const express = require('express');",
      "import axios from 'axios';",
      'from flask import Flask',
      'using System.Text;',
      '#include <stdio.h>',
      'const porta = process.env.PORT;',
      "senha = os.environ['DB_PASSWORD']",
      'function qualquerCoisa() { return 1; }',
    ].join('\n');

    const resumo = extrairResumo(codigo);

    expect(resumo).toHaveLength(7);
    expect(resumo).not.toContain('function qualquerCoisa() { return 1; }');
  });

  it('inclui as linhas de export, classes e rotas (o "mapa" do arquivo)', () => {
    const codigo = [
      "import { Router } from 'express';",
      'function interna() {}',
      'export function listarClimas() {}',
      'module.exports = { interna };',
      "router.get('/clima', listarClimas);",
      'export class ServicoClima {}',
      '  const variavelLocal = 1;',
    ].join('\n');

    expect(extrairResumo(codigo)).toEqual([
      "import { Router } from 'express';",
      'export function listarClimas() {}',
      'module.exports = { interna };',
      "router.get('/clima', listarClimas);",
      'export class ServicoClima {}',
    ]);
  });

  it('limita a quantidade de linhas por arquivo', () => {
    const codigo = Array.from({ length: 200 }, (_, i) => `import m${i} from 'm${i}';`).join('\n');

    expect(extrairResumo(codigo)).toHaveLength(60);
  });
});
