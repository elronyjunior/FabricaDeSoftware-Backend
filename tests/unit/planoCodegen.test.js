const { validarPlano, PlanoInvalidoError } = require('../../service/codegen/plano');

const LIMITES = { maxArquivos: 10, maxCamadas: 4 };

function planoBase() {
  return {
    titulo: 'Código-Fonte - API de Clima',
    resumo_arquitetura: 'API REST em camadas.',
    stack: ['Node.js', 'Express'],
    convencoes: ['CommonJS'],
    camadas: [
      {
        nome: 'Banco',
        arquivos: [{ caminho: 'db/schema.sql', descricao: 'Tabelas', depende_de: [] }],
      },
      {
        nome: 'Serviços',
        arquivos: [
          { caminho: 'src/services/clima.js', descricao: 'Serviço', depende_de: ['db/schema.sql'] },
        ],
      },
    ],
  };
}

// Camada com N arquivos "src/<prefixo><i>.js" e a prioridade dada.
function camada(nome, prefixo, quantidade, prioridade) {
  return {
    nome,
    arquivos: Array.from({ length: quantidade }, (_, i) => ({
      caminho: `src/${prefixo}${i}.js`,
      descricao: `${prefixo} ${i}`,
      prioridade,
    })),
  };
}

const caminhosDe = (plano) => plano.camadas.flatMap((c) => c.arquivos.map((a) => a.caminho));

describe('validarPlano - normalização', () => {
  it('normaliza um plano válido', () => {
    const plano = validarPlano(planoBase(), LIMITES);

    expect(plano.titulo).toBe('Código-Fonte - API de Clima');
    expect(plano.stack).toEqual(['Node.js', 'Express']);
    expect(plano.camadas).toHaveLength(2);
    expect(plano.camadas[1].arquivos[0]).toEqual({
      caminho: 'src/services/clima.js',
      descricao: 'Serviço',
      prioridade: 2,
      depende_de: ['db/schema.sql'],
    });
    expect(plano.descartados).toEqual([]);
    expect(plano.ajustes).toEqual([]);
  });

  it('descarta arquivos com caminho inválido sem derrubar o plano', () => {
    const bruto = planoBase();
    bruto.camadas[0].arquivos.push(
      { caminho: '.env', descricao: 'segredos' },
      { caminho: '../fora.js', descricao: 'x' },
      { caminho: 'logo.png', descricao: 'imagem' }
    );

    const plano = validarPlano(bruto, LIMITES);

    expect(plano.camadas[0].arquivos.map((a) => a.caminho)).toEqual(['db/schema.sql']);
    expect(plano.descartados.map((d) => d.caminho)).toEqual(['.env', '../fora.js', 'logo.png']);
  });

  it('descarta caminho repetido (inclusive só por maiúsculas), ficando com o primeiro', () => {
    const bruto = planoBase();
    bruto.camadas[1].arquivos.push({ caminho: 'DB/Schema.sql' }, { caminho: 'src/services/clima.js' });

    const plano = validarPlano(bruto, LIMITES);

    expect(caminhosDe(plano)).toEqual(['db/schema.sql', 'src/services/clima.js']);
    expect(plano.descartados).toEqual([
      { caminho: 'DB/Schema.sql', motivo: 'caminho repetido no plano' },
      { caminho: 'src/services/clima.js', motivo: 'caminho repetido no plano' },
    ]);
  });

  it('só aceita dependência de arquivo de camada ANTERIOR', () => {
    const bruto = planoBase();
    bruto.camadas[1].arquivos.push({
      caminho: 'src/services/outro.js',
      descricao: 'mesma camada',
      // mesma camada, camada futura, caminho inexistente e caminho inseguro
      depende_de: ['src/services/clima.js', 'src/app.js', 'nao/existe.js', '../x.js', 'db/schema.sql'],
    });
    bruto.camadas.push({
      nome: 'App',
      arquivos: [{ caminho: 'src/app.js', descricao: 'app', depende_de: ['src/services/clima.js'] }],
    });

    const plano = validarPlano(bruto, LIMITES);

    expect(plano.camadas[1].arquivos[1].depende_de).toEqual(['db/schema.sql']);
    expect(plano.camadas[2].arquivos[0].depende_de).toEqual(['src/services/clima.js']);
  });

  it('normaliza caminhos ("./") também nas dependências e sem duplicar', () => {
    const bruto = planoBase();
    bruto.camadas[1].arquivos[0].depende_de = ['./db/schema.sql', 'db/schema.sql'];

    const plano = validarPlano(bruto, LIMITES);

    expect(plano.camadas[1].arquivos[0].depende_de).toEqual(['db/schema.sql']);
  });

  it('camada sem arquivo válido some do plano', () => {
    const bruto = planoBase();
    bruto.camadas.push({ nome: 'Vazia', arquivos: [{ caminho: '.env' }] });

    const plano = validarPlano(bruto, LIMITES);

    expect(plano.camadas.map((c) => c.nome)).toEqual(['Banco', 'Serviços']);
  });

  it('prioridade inválida vira 2; 1, 2 e 3 são mantidas', () => {
    const bruto = planoBase();
    bruto.camadas[0].arquivos = [
      { caminho: 'a.js', prioridade: 1 },
      { caminho: 'b.js', prioridade: '3' },
      { caminho: 'c.js', prioridade: 9 },
      { caminho: 'd.js', prioridade: 'alta' },
      { caminho: 'e.js' },
    ];

    const plano = validarPlano(bruto, { maxArquivos: 30, maxCamadas: 6 });

    expect(plano.camadas[0].arquivos.map((a) => a.prioridade)).toEqual([1, 3, 2, 2, 2]);
  });

  it('limita tamanho e quantidade dos campos de texto', () => {
    const bruto = planoBase();
    bruto.stack = Array.from({ length: 50 }, (_, i) => `tech-${i}`);
    bruto.resumo_arquitetura = 'x'.repeat(5000);
    bruto.camadas[0].arquivos[0].descricao = 'd'.repeat(5000);
    bruto.camadas[0].nome = '';

    const plano = validarPlano(bruto, LIMITES);

    expect(plano.stack).toHaveLength(20);
    expect(plano.resumo_arquitetura).toHaveLength(2000);
    expect(plano.camadas[0].arquivos[0].descricao).toHaveLength(700);
    expect(plano.camadas[0].nome).toBe('Camada 1');
  });
});

describe('validarPlano - recusa (erros estruturais)', () => {
  it('rejeita plano sem camadas ou sem nenhum arquivo válido', () => {
    expect(() => validarPlano({}, LIMITES)).toThrow(PlanoInvalidoError);
    expect(() => validarPlano({ camadas: [] }, LIMITES)).toThrow(PlanoInvalidoError);
    expect(() => validarPlano({ camadas: [{ nome: 'x', arquivos: [{ caminho: '.env' }] }] }, LIMITES)).toThrow(
      /nenhum arquivo/
    );
  });

  it('rejeita o que não é objeto', () => {
    expect(() => validarPlano(null, LIMITES)).toThrow(PlanoInvalidoError);
    expect(() => validarPlano([], LIMITES)).toThrow(PlanoInvalidoError);
    expect(() => validarPlano('texto', LIMITES)).toThrow(PlanoInvalidoError);
  });

  it('rejeita caminho que é arquivo e também pasta de outros arquivos', () => {
    const bruto = planoBase();
    bruto.camadas[1].arquivos.push({ caminho: 'src.js' }, { caminho: 'src.js/x.js' });

    expect(() => validarPlano(bruto, LIMITES)).toThrow(/arquivo e também pasta/);
  });

  it('rejeita quando só os arquivos protegidos já passam do limite', () => {
    const bruto = {
      camadas: [
        {
          nome: 'Tudo',
          arquivos: [
            { caminho: 'README.md' },
            { caminho: 'package.json' },
            { caminho: '.env.example' },
            { caminho: '.gitignore' },
          ],
        },
      ],
    };

    expect(() => validarPlano(bruto, { maxArquivos: 3, maxCamadas: 2 })).toThrow(/4 arquivos e o máximo é 3/);
  });
});

describe('validarPlano - plano acima do limite de arquivos é reduzido', () => {
  it('remove primeiro os de maior número de prioridade e informa o ajuste', () => {
    const bruto = {
      camadas: [
        {
          nome: 'Tudo',
          arquivos: [
            { caminho: 'src/a1.js', prioridade: 1 },
            { caminho: 'src/b3.js', prioridade: 3 },
            { caminho: 'src/c2.js', prioridade: 2 },
            { caminho: 'src/d3.js', prioridade: 3 },
            { caminho: 'src/e1.js', prioridade: 1 },
          ],
        },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 3, maxCamadas: 4 });

    expect(caminhosDe(plano)).toEqual(['src/a1.js', 'src/c2.js', 'src/e1.js']);
    expect(plano.descartados.map((d) => d.caminho).sort()).toEqual(['src/b3.js', 'src/d3.js']);
    expect(plano.descartados[0].motivo).toMatch(/limite de arquivos/);
    expect(plano.ajustes).toHaveLength(1);
    expect(plano.ajustes[0]).toMatch(/2 arquivos de menor prioridade foram removidos .* 3 arquivos/);
  });

  it('em empate de prioridade, corta os das camadas mais tardias primeiro', () => {
    const bruto = { camadas: [camada('Base', 'base', 3, 2), camada('Meio', 'meio', 3, 2), camada('Fim', 'fim', 3, 2)] };

    const plano = validarPlano(bruto, { maxArquivos: 7, maxCamadas: 6 });

    expect(caminhosDe(plano)).toEqual([
      'src/base0.js', 'src/base1.js', 'src/base2.js',
      'src/meio0.js', 'src/meio1.js', 'src/meio2.js',
      'src/fim0.js',
    ]);
  });

  it('testes e documentação extra saem antes de qualquer outro arquivo', () => {
    const bruto = {
      camadas: [
        {
          nome: 'Código',
          arquivos: [
            { caminho: 'src/app.js', prioridade: 3 },
            { caminho: 'src/util.js', prioridade: 3 },
          ],
        },
        {
          nome: 'Extras',
          arquivos: [
            { caminho: 'tests/app.test.js', prioridade: 1 },
            { caminho: 'src/util.spec.ts', prioridade: 1 },
            { caminho: 'docs/guia.md', prioridade: 1 },
            { caminho: 'CHANGELOG.md', prioridade: 1 },
          ],
        },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 2, maxCamadas: 4 });

    // mesmo com prioridade 1 declarada, testes/docs saem antes do código prioridade 3
    expect(caminhosDe(plano)).toEqual(['src/app.js', 'src/util.js']);
  });

  it('README, manifestos, .env.example e .gitignore nunca são cortados por limite', () => {
    const bruto = {
      camadas: [
        camada('Código', 'cod', 6, 3),
        {
          nome: 'Fecho',
          arquivos: [
            { caminho: 'README.md', prioridade: 3 },
            { caminho: 'package.json', prioridade: 3 },
            { caminho: '.env.example', prioridade: 3 },
            { caminho: '.gitignore', prioridade: 3 },
          ],
        },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 6, maxCamadas: 4 });

    expect(caminhosDe(plano)).toEqual(
      expect.arrayContaining(['README.md', 'package.json', '.env.example', '.gitignore'])
    );
    expect(caminhosDe(plano)).toHaveLength(6);
  });

  it('em empate de prioridade, não corta o arquivo que outro ainda cita na descrição', () => {
    // o webhook.module vem DEPOIS na camada (o corte "pelo fim" o levaria), mas o
    // app.js o cita: o enfeite, que ninguém referencia, sai no lugar dele
    const bruto = {
      camadas: [
        {
          nome: 'Base',
          arquivos: [
            { caminho: 'src/enfeite.js', prioridade: 3, descricao: 'Enfeite' },
            { caminho: 'src/webhook.module.js', prioridade: 3, descricao: 'Módulo de webhooks' },
          ],
        },
        { nome: 'App', arquivos: [{ caminho: 'src/app.js', prioridade: 1, descricao: 'Registra o webhook.module e o resto' }] },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 2, maxCamadas: 4 });

    expect(caminhosDe(plano)).toEqual(['src/webhook.module.js', 'src/app.js']);
  });

  it('em empate de prioridade, não corta o arquivo que outro declara em depende_de', () => {
    const bruto = {
      camadas: [
        {
          nome: 'Base',
          arquivos: [
            { caminho: 'src/solto.js', prioridade: 3 },
            { caminho: 'src/usado.js', prioridade: 3 },
          ],
        },
        { nome: 'App', arquivos: [{ caminho: 'src/app.js', prioridade: 1, depende_de: ['src/usado.js'] }] },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 2, maxCamadas: 4 });

    expect(caminhosDe(plano)).toEqual(['src/usado.js', 'src/app.js']);
  });

  it('a prioridade continua mandando: o de prioridade 3 sai mesmo sendo referenciado', () => {
    const bruto = {
      camadas: [
        {
          nome: 'Base',
          arquivos: [
            { caminho: 'src/essencial.js', prioridade: 1 },
            { caminho: 'src/complemento.js', prioridade: 3 },
          ],
        },
        { nome: 'App', arquivos: [{ caminho: 'src/app.js', prioridade: 1, depende_de: ['src/complemento.js'] }] },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 2, maxCamadas: 4 });

    expect(caminhosDe(plano)).toEqual(['src/essencial.js', 'src/app.js']);
  });

  it('nomes curtos demais na descrição não contam como citação', () => {
    const bruto = {
      camadas: [
        {
          nome: 'Base',
          arquivos: [
            { caminho: 'src/solto.js', prioridade: 3, descricao: 'x' },
            { caminho: 'src/main.js', prioridade: 3, descricao: 'ponto de entrada' },
          ],
        },
        { nome: 'App', arquivos: [{ caminho: 'src/app.js', prioridade: 1, descricao: 'chama o main para iniciar' }] },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 2, maxCamadas: 4 });

    // "main" tem menos de 6 letras: não vale como referência, então vale o corte pelo fim
    expect(caminhosDe(plano)).toEqual(['src/solto.js', 'src/app.js']);
  });

  it('dependências para arquivos removidos somem do plano', () => {
    const bruto = {
      camadas: [
        {
          nome: 'Base',
          arquivos: [
            { caminho: 'src/essencial.js', prioridade: 1 },
            { caminho: 'src/enfeite.js', prioridade: 3 },
          ],
        },
        {
          nome: 'App',
          arquivos: [
            { caminho: 'src/app.js', prioridade: 1, depende_de: ['src/essencial.js', 'src/enfeite.js'] },
          ],
        },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 2, maxCamadas: 4 });

    expect(caminhosDe(plano)).toEqual(['src/essencial.js', 'src/app.js']);
    expect(plano.camadas[1].arquivos[0].depende_de).toEqual(['src/essencial.js']);
  });

  it('camada que ficou vazia depois do corte some e não conta no limite de camadas', () => {
    const bruto = {
      camadas: [
        camada('Código', 'cod', 3, 1),
        camada('Só extras', 'extra', 2, 3),
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 3, maxCamadas: 1 });

    expect(plano.camadas.map((c) => c.nome)).toEqual(['Código']);
    expect(plano.ajustes.join(' ')).not.toMatch(/fusão|fusões/);
  });

  it('reproduz o caso real: 42 arquivos em 9 camadas para um teto de 30 e 6', () => {
    const camadas = [];
    // 9 camadas: 7 de código (5 arquivos), 1 de testes (4) e 1 de fecho (3 protegidos)
    for (let i = 0; i < 7; i += 1) camadas.push(camada(`Código ${i}`, `c${i}_`, 5, i < 5 ? 1 : 2));
    camadas.push({
      nome: 'Testes',
      arquivos: Array.from({ length: 4 }, (_, i) => ({ caminho: `tests/t${i}.test.js`, prioridade: 2 })),
    });
    camadas.push({
      nome: 'Fecho',
      arquivos: [{ caminho: 'README.md' }, { caminho: 'package.json' }, { caminho: '.env.example' }],
    });

    const plano = validarPlano({ camadas }, { maxArquivos: 30, maxCamadas: 6 });

    expect(caminhosDe(plano)).toHaveLength(30);
    expect(plano.camadas.length).toBeLessThanOrEqual(6);
    // os testes saíram primeiro e o fecho continua inteiro e por último
    expect(caminhosDe(plano).some((c) => c.startsWith('tests/'))).toBe(false);
    expect(plano.camadas[plano.camadas.length - 1].arquivos.map((a) => a.caminho)).toEqual([
      'README.md',
      'package.json',
      '.env.example',
    ]);
    expect(plano.ajustes.length).toBeGreaterThanOrEqual(1);
  });
});

describe('validarPlano - plano acima do limite de camadas é reduzido', () => {
  it('funde as camadas vizinhas de menor tamanho', () => {
    const bruto = {
      camadas: [
        camada('A', 'a', 5, 1),
        camada('B', 'b', 1, 1),
        camada('C', 'c', 1, 1),
        camada('D', 'd', 5, 1),
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 30, maxCamadas: 3 });

    expect(plano.camadas.map((c) => c.nome)).toEqual(['A', 'B + C', 'D']);
    expect(plano.camadas[1].arquivos.map((a) => a.caminho)).toEqual(['src/b0.js', 'src/c0.js']);
    expect(plano.ajustes[0]).toMatch(/1 fusão de camadas vizinhas .* 3 camadas/);
  });

  it('mantém separada a última camada quando só tem README/manifestos', () => {
    const bruto = {
      camadas: [
        camada('A', 'a', 2, 1),
        camada('B', 'b', 2, 1),
        camada('C', 'c', 2, 1),
        { nome: 'Fecho', arquivos: [{ caminho: 'README.md' }, { caminho: 'package.json' }] },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 30, maxCamadas: 3 });

    expect(plano.camadas).toHaveLength(3);
    expect(plano.camadas[2].nome).toBe('Fecho');
    expect(plano.camadas[2].arquivos.map((a) => a.caminho)).toEqual(['README.md', 'package.json']);
  });

  it('com limite de uma camada, funde tudo (inclusive o fecho)', () => {
    const bruto = {
      camadas: [camada('A', 'a', 2, 1), { nome: 'Fecho', arquivos: [{ caminho: 'README.md' }] }],
    };

    const plano = validarPlano(bruto, { maxArquivos: 30, maxCamadas: 1 });

    expect(plano.camadas).toHaveLength(1);
    expect(caminhosDe(plano)).toEqual(['src/a0.js', 'src/a1.js', 'README.md']);
  });

  it('depois de fundir, dependências entre arquivos da mesma camada são removidas', () => {
    const bruto = {
      camadas: [
        { nome: 'A', arquivos: [{ caminho: 'src/a.js' }] },
        { nome: 'B', arquivos: [{ caminho: 'src/b.js', depende_de: ['src/a.js'] }] },
        { nome: 'C', arquivos: [{ caminho: 'src/c.js', depende_de: ['src/a.js', 'src/b.js'] }] },
      ],
    };

    const plano = validarPlano(bruto, { maxArquivos: 30, maxCamadas: 2 });

    // A + B fundidas (menor par); c.js depende das duas, que continuam anteriores
    expect(plano.camadas.map((c) => c.nome)).toEqual(['A + B', 'C']);
    expect(plano.camadas[0].arquivos.map((a) => a.depende_de)).toEqual([[], []]);
    expect(plano.camadas[1].arquivos[0].depende_de).toEqual(['src/a.js', 'src/b.js']);
  });

  it('nome da camada fundida respeita o tamanho máximo', () => {
    const longo = 'N'.repeat(80);
    const bruto = { camadas: [{ nome: longo, arquivos: [{ caminho: 'a.js' }] }, { nome: longo, arquivos: [{ caminho: 'b.js' }] }] };

    const plano = validarPlano(bruto, { maxArquivos: 30, maxCamadas: 1 });

    expect(plano.camadas[0].nome.length).toBeLessThanOrEqual(80);
  });
});
