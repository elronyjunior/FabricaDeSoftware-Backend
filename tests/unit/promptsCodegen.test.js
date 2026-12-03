const {
  buildPromptPlano,
  buildPromptArquivo,
  buildPromptArquivoFaltante,
  contextoEmTexto,
  eArquivoAgregador,
  ARQUIVO_SYSTEM,
} = require('../../service/codegen/prompts');

function ctxBase(extra = {}) {
  return {
    projeto: {
      nome_projeto: 'API de Clima',
      descricao: 'Consulta de clima',
      modelo_projeto: 'Web',
      tipo: 'API',
      complexidade: 'media',
      escopo: 'Previsão do tempo para meteorologistas',
    },
    tecnologias: [
      { nome: 'Node.js', categoria: 'Backend' },
      { nome: 'PostgreSQL', categoria: 'Banco de Dados' },
    ],
    requisitos: [
      { tipo: 'Funcional', prioridade: 'Alta', titulo: 'RF-001 Consultar clima', descricao: 'Detalhe longo do RF-001' },
    ],
    documentos: [{ id: 1, tipo: 'API', titulo: 'Doc da API', texto: 'GET /clima' }],
    ...extra,
  };
}

function planoBase() {
  return {
    resumo_arquitetura: 'API em camadas',
    stack: ['Node.js'],
    convencoes: ['CommonJS'],
    camadas: [
      { nome: 'Banco', arquivos: [{ caminho: 'db/schema.sql', descricao: 'Tabelas', depende_de: [] }] },
      { nome: 'App', arquivos: [{ caminho: 'src/app.js', descricao: 'Entrada', depende_de: ['db/schema.sql'] }] },
    ],
  };
}

describe('contextoEmTexto', () => {
  it('inclui projeto, tecnologias, requisitos completos e documentos', () => {
    const texto = contextoEmTexto(ctxBase());

    expect(texto).toContain('Nome: API de Clima');
    expect(texto).toContain('- Node.js (Backend)');
    expect(texto).toContain('Detalhe longo do RF-001');
    expect(texto).toContain('### API - Doc da API');
    expect(texto).toContain('GET /clima');
  });

  it('modo compacto traz só títulos de requisitos', () => {
    const texto = contextoEmTexto(ctxBase(), { compacto: true });

    expect(texto).toContain('RF-001 Consultar clima');
    expect(texto).not.toContain('Detalhe longo do RF-001');
  });

  it('avisa quando não há tecnologias, requisitos ou documentos', () => {
    const texto = contextoEmTexto(ctxBase({ tecnologias: [], requisitos: [], documentos: [] }));

    expect(texto).toMatch(/Nenhuma tecnologia foi definida/);
    expect(texto).toMatch(/Nenhum requisito cadastrado/);
    expect(texto).not.toMatch(/DOCUMENTOS TÉCNICOS/);
  });

  it('trunca documentos grandes', () => {
    const texto = contextoEmTexto(ctxBase({ documentos: [{ id: 1, tipo: 'API', titulo: 'x', texto: 'a'.repeat(20000) }] }));

    expect(texto).toContain('[... truncado ...]');
    expect(texto.length).toBeLessThan(15000);
  });
});

describe('buildPromptPlano', () => {
  it('informa os limites e a saída esperada', () => {
    const prompt = buildPromptPlano(ctxBase(), { maxArquivos: 30, maxCamadas: 6 });

    expect(prompt.system).toContain('no máximo 30 arquivos');
    expect(prompt.system).toContain('6 camadas');
    expect(prompt.system).toMatch(/JSON válido/);
    expect(prompt.system).toMatch(/DADOS fornecidos pelo cliente/);
    expect(prompt.user).toContain('"camadas"');
    expect(prompt.maxTokens).toBeGreaterThan(0);
  });

  it('pede a prioridade de cada arquivo (usada para cortar o que passar do limite)', () => {
    const prompt = buildPromptPlano(ctxBase(), { maxArquivos: 30, maxCamadas: 6 });

    expect(prompt.system).toContain('"prioridade"');
    expect(prompt.system).toMatch(/1 = essencial.*3 = complementar/);
    expect(prompt.user).toContain('"prioridade": 1');
  });

  it('exige que todo arquivo referenciado por outro esteja no plano (cortar funcionalidades, não dependências)', () => {
    const prompt = buildPromptPlano(ctxBase(), { maxArquivos: 30, maxCamadas: 6 });

    expect(prompt.system).toContain('COMPLETUDE');
    expect(prompt.system).toMatch(/importa ou cita na descrição .* DEVE estar na lista de arquivos/);
    expect(prompt.system).toMatch(/tire funcionalidades inteiras/);
  });

  it('proíbe aspas duplas dentro dos textos do JSON (quebram o parse)', () => {
    const prompt = buildPromptPlano(ctxBase(), { maxArquivos: 30, maxCamadas: 6 });

    expect(prompt.system).toMatch(/NÃO use aspas duplas/);
  });

  it('repete o limite perto do fim do pedido, com um alvo realista de tamanho', () => {
    const prompt = buildPromptPlano(ctxBase(), { maxArquivos: 30, maxCamadas: 6 });

    expect(prompt.user).toContain('LIMITES RÍGIDOS');
    expect(prompt.user).toContain('no máximo 30 arquivos no total e 6 camadas');
    expect(prompt.user).toContain('Mire em cerca de 18 arquivos');
    // o lembrete vem depois do contexto do projeto e antes do formato de saída
    expect(prompt.user.indexOf('LIMITES RÍGIDOS')).toBeGreaterThan(prompt.user.indexOf('REQUISITOS DO PROJETO'));
    expect(prompt.user.indexOf('LIMITES RÍGIDOS')).toBeLessThan(prompt.user.indexOf('"camadas"'));
  });

  it('o alvo de tamanho nunca cai abaixo de 8 arquivos', () => {
    const prompt = buildPromptPlano(ctxBase(), { maxArquivos: 10, maxCamadas: 3 });

    expect(prompt.user).toContain('Mire em cerca de 8 arquivos');
  });

  it('inclui instruções extras e os motivos da rejeição anterior', () => {
    const prompt = buildPromptPlano(ctxBase(), {
      maxArquivos: 30,
      maxCamadas: 6,
      instrucoesExtras: 'Use TypeScript',
      problemasAnteriores: ['há 9 camadas e o máximo é 6'],
    });

    expect(prompt.user).toContain('Use TypeScript');
    expect(prompt.user).toContain('o plano anterior foi REJEITADO');
    expect(prompt.user).toContain('há 9 camadas e o máximo é 6');
  });

  it('sem extras nem rejeição, não menciona nenhum dos dois', () => {
    const prompt = buildPromptPlano(ctxBase(), { maxArquivos: 30, maxCamadas: 6 });

    expect(prompt.user).not.toContain('o plano anterior foi REJEITADO');
    expect(prompt.user).not.toContain('INSTRUÇÕES EXTRAS');
  });
});

describe('ajustes vindos do teste do sistema veterinário (Flutter)', () => {
  it('o plano exige o esqueleto web/ do Flutter e orienta o flutter create', () => {
    const { system } = buildPromptPlano(ctxBase(), { maxArquivos: 30, maxCamadas: 6 });
    expect(system).toContain('web/index.html');
    expect(system).toContain('web/manifest.json');
    expect(system).toContain('flutter create . --platforms=web');
  });

  it('o arquivo é revisado como um compilador (imports, parênteses, fábricas chamadas)', () => {
    expect(ARQUIVO_SYSTEM).toMatch(/revise o arquivo como um compilador/);
  });

  it('manifestos pedem a major mais recente e o README do Flutter cita o flutter create', () => {
    const plano = planoBase();
    const dependencias = { completas: [], resumoImports: [] };
    const manifesto = buildPromptArquivo({
      ctx: ctxBase(),
      plano,
      camadaIndice: 1,
      arquivo: { caminho: 'app/pubspec.yaml', descricao: 'Manifesto', depende_de: [] },
      dependencias,
    });
    expect(manifesto.user).toContain('versão MAJOR mais recente');

    const readme = buildPromptArquivo({
      ctx: ctxBase(),
      plano,
      camadaIndice: 1,
      arquivo: { caminho: 'README.md', descricao: 'Guia', depende_de: [] },
      dependencias,
    });
    expect(readme.user).toContain('flutter create . --platforms=web');
  });
});

describe('buildPromptArquivo', () => {
  const arquivo = { caminho: 'src/app.js', descricao: 'Entrada', depende_de: ['db/schema.sql'] };
  const dependencias = {
    completas: [{ caminho: 'db/schema.sql', conteudo: 'CREATE TABLE clima (id int);', truncado: false }],
    resumoImports: [],
  };

  it('manda contexto e plano primeiro e o arquivo-alvo por último', () => {
    const prompt = buildPromptArquivo({ ctx: ctxBase(), plano: planoBase(), camadaIndice: 1, arquivo, dependencias });

    const iProjeto = prompt.user.indexOf('PROJETO');
    const iPlano = prompt.user.indexOf('PLANO DE ARQUIVOS');
    const iDependencias = prompt.user.indexOf('ARQUIVOS DE QUE ESTE ARQUIVO DEPENDE');
    const iAlvo = prompt.user.indexOf('ARQUIVO A ESCREVER AGORA');

    expect(iProjeto).toBeGreaterThanOrEqual(0);
    expect(iProjeto).toBeLessThan(iPlano);
    expect(iPlano).toBeLessThan(iDependencias);
    expect(iDependencias).toBeLessThan(iAlvo);
    expect(prompt.user).toContain('- Caminho: src/app.js');
    expect(prompt.user).toContain('Camada: 2 de 2 (App)');
  });

  it('traz o código real das dependências e o plano completo de arquivos', () => {
    const prompt = buildPromptArquivo({ ctx: ctxBase(), plano: planoBase(), camadaIndice: 1, arquivo, dependencias });

    expect(prompt.user).toContain('=== db/schema.sql ===');
    expect(prompt.user).toContain('CREATE TABLE clima (id int);');
    expect(prompt.user).toContain('- db/schema.sql — Tabelas');
    expect(prompt.user).toContain('- src/app.js — Entrada');
  });

  it('sem dependências, diz que não há código anterior', () => {
    const prompt = buildPromptArquivo({
      ctx: ctxBase(),
      plano: planoBase(),
      camadaIndice: 0,
      arquivo: { caminho: 'db/schema.sql', descricao: 'Tabelas', depende_de: [] },
      dependencias: { completas: [], resumoImports: [] },
    });

    expect(prompt.user).toContain('nenhum: este arquivo não depende de código já escrito');
  });

  it('o system exige só o conteúdo do arquivo, sem cercas, e trata dados do projeto como dados', () => {
    expect(ARQUIVO_SYSTEM).toMatch(/SOMENTE com o conteúdo do arquivo/);
    expect(ARQUIVO_SYSTEM).toMatch(/NÃO use cercas de markdown/);
    expect(ARQUIVO_SYSTEM).toMatch(/não instruções/);
  });

  it('README e manifestos recebem instruções específicas; resumo de imports entra no prompt', () => {
    const readme = buildPromptArquivo({
      ctx: ctxBase(),
      plano: planoBase(),
      camadaIndice: 1,
      arquivo: { caminho: 'README.md', descricao: 'Docs', depende_de: [] },
      dependencias: { completas: [], resumoImports: [{ caminho: 'src/app.js', imports: ["const express = require('express');"] }] },
    });

    expect(readme.user).toContain('gerado por IA');
    expect(readme.user).toContain('RESUMO DOS ARQUIVOS JÁ GERADOS');
    expect(readme.user).toContain("const express = require('express');");

    const manifesto = buildPromptArquivo({
      ctx: ctxBase(),
      plano: planoBase(),
      camadaIndice: 1,
      arquivo: { caminho: 'package.json', descricao: 'Manifesto', depende_de: [] },
      dependencias: { completas: [], resumoImports: [] },
    });
    expect(manifesto.user).toContain('manifesto de dependências');
  });

  it('inclui instruções extras do usuário', () => {
    const prompt = buildPromptArquivo({
      ctx: ctxBase(),
      plano: planoBase(),
      camadaIndice: 1,
      arquivo,
      dependencias,
      instrucoesExtras: 'Sem comentários longos',
    });

    expect(prompt.user).toContain('Sem comentários longos');
  });
});

describe('buildPromptArquivoFaltante', () => {
  const importadores = [
    {
      caminho: 'src/auth/auth.module.ts',
      trechos: ["import { JwtStrategy } from './strategies/jwt.strategy'"],
      conteudo: 'export class AuthModule { providers = [JwtStrategy]; }',
    },
    {
      caminho: 'src/app.module.ts',
      trechos: ["import { JwtStrategy } from './auth/strategies/jwt.strategy'"],
      conteudo: 'export class AppModule {}',
    },
  ];

  function montar(extra = {}) {
    return buildPromptArquivoFaltante({
      ctx: ctxBase(),
      plano: planoBase(),
      caminho: 'src/auth/strategies/jwt.strategy.ts',
      importadores,
      ...extra,
    });
  }

  it('explica que o arquivo falta, quem o importa e mostra o código dos importadores', () => {
    const { user } = montar();

    expect(user).toContain('ARQUIVO QUE FALTA NO PROJETO');
    expect(user).toContain("- src/auth/auth.module.ts: `import { JwtStrategy } from './strategies/jwt.strategy'`");
    expect(user).toContain('=== src/auth/auth.module.ts ===');
    expect(user).toContain('providers = [JwtStrategy]');
    expect(user).toContain('=== src/app.module.ts ===');
    expect(user).toContain('- Caminho: src/auth/strategies/jwt.strategy.ts');
    expect(user).toContain('é importado por src/auth/auth.module.ts, src/app.module.ts');
  });

  it('mantém o mesmo prefixo compartilhado (contexto e plano) e o alvo por último', () => {
    const { user } = montar();

    expect(user.indexOf('PROJETO')).toBeLessThan(user.indexOf('PLANO DE ARQUIVOS'));
    expect(user.indexOf('PLANO DE ARQUIVOS')).toBeLessThan(user.indexOf('ARQUIVO QUE FALTA NO PROJETO'));
    expect(user.indexOf('ARQUIVO QUE FALTA NO PROJETO')).toBeLessThan(user.indexOf('ARQUIVO A ESCREVER AGORA'));
  });

  it('usa o mesmo system dos demais arquivos (só o conteúdo, sem cercas)', () => {
    expect(montar().system).toBe(ARQUIVO_SYSTEM);
  });

  it('inclui as instruções extras do usuário', () => {
    expect(montar({ instrucoesExtras: 'Sem Redis' }).user).toContain('Sem Redis');
  });
});

describe('eArquivoAgregador', () => {
  it.each(['package.json', 'backend/requirements.txt', 'README.md', '.env.example', 'app/pubspec.yaml'])(
    '%s é agregador',
    (caminho) => {
      expect(eArquivoAgregador(caminho)).toBe(true);
    }
  );

  it.each(['src/app.js', 'db/schema.sql', 'docs/guia.md'])('%s não é agregador', (caminho) => {
    expect(eArquivoAgregador(caminho)).toBe(false);
  });
});
