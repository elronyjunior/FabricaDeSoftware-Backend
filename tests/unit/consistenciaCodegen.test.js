const {
  extrairImportsRelativos,
  resolverImport,
  sugerirCaminhoDestino,
  encontrarImportsQuebrados,
  encontrarPacotesNaoDeclarados,
  nomeDoPacote,
} = require('../../service/codegen/consistencia');

const especificadores = (caminho, conteudo) => extrairImportsRelativos(caminho, conteudo).map((i) => i.especificador);

describe('extrairImportsRelativos', () => {
  it('reconhece as formas de import/require de JS e TS', () => {
    const codigo = `
      import a from './a';
      import { b, c as d } from "../b";
      import * as e from './e';
      import './efeito-colateral';
      import type { T } from './tipos';
      export * from './reexporta';
      export { x } from './reexporta-nomeado';
      const f = require('./f');
      const g = await import('./g');
    `;

    expect(especificadores('src/app.ts', codigo).sort()).toEqual(
      [
        './a', '../b', './e', './efeito-colateral', './tipos', './reexporta', './reexporta-nomeado', './f', './g',
      ].sort()
    );
  });

  it('lê imports que se estendem por várias linhas', () => {
    const codigo = `import {
      Injectable,
      Logger,
    } from './servico';`;

    const [imp] = extrairImportsRelativos('src/a.ts', codigo);

    expect(imp.especificador).toBe('./servico');
    expect(imp.trecho).toBe("import { Injectable, Logger, } from './servico'");
  });

  it('ignora pacotes, aliases e imports dentro de comentários', () => {
    const codigo = `
      import { Injectable } from '@nestjs/common';
      import express from 'express';
      import x from '@/components/x';
      // import velho from './velho';
      /* import outro from './outro'; */
      const url = 'https://exemplo.com//caminho';
      import real from './real';
    `;

    expect(especificadores('src/a.ts', codigo)).toEqual(['./real']);
  });

  it('não repete o mesmo especificador', () => {
    const codigo = `import a from './x'; import { b } from './x'; const c = require('./x');`;

    expect(especificadores('src/a.js', codigo)).toEqual(['./x']);
  });

  it('só verifica JS/TS; outras linguagens e arquivos de texto devolvem lista vazia', () => {
    expect(especificadores('app/main.py', 'from .modelos import x')).toEqual([]);
    expect(especificadores('README.md', "import a from './a'")).toEqual([]);
    expect(especificadores('db/schema.sql', 'select 1')).toEqual([]);
    expect(especificadores('lib/main.dart', "import './a.dart';")).toEqual([]);
  });

  it('verifica todas as extensões de JS e TS', () => {
    for (const nome of ['a.js', 'a.jsx', 'a.mjs', 'a.cjs', 'a.ts', 'a.tsx', 'a.mts', 'a.cts']) {
      expect(especificadores(`src/${nome}`, "import x from './x'")).toEqual(['./x']);
    }
  });
});

describe('resolverImport', () => {
  const existentes = new Set([
    'src/app.ts',
    'src/weather/weather.service.ts',
    'src/weather/index.ts',
    'src/util.js',
    'src/dados/config.json',
    'src/ui/Botao.tsx',
  ]);

  it('completa a extensão e resolve para index', () => {
    expect(resolverImport('src/app.ts', './weather/weather.service', existentes)).toBe('src/weather/weather.service.ts');
    expect(resolverImport('src/app.ts', './weather', existentes)).toBe('src/weather/index.ts');
    expect(resolverImport('src/app.ts', './util', existentes)).toBe('src/util.js');
    expect(resolverImport('src/app.ts', './ui/Botao', existentes)).toBe('src/ui/Botao.tsx');
  });

  it('aceita o caminho com extensão e o json', () => {
    expect(resolverImport('src/app.ts', './util.js', existentes)).toBe('src/util.js');
    expect(resolverImport('src/app.ts', './dados/config.json', existentes)).toBe('src/dados/config.json');
  });

  it('TypeScript em ESM importa ".js" para um arquivo .ts', () => {
    expect(resolverImport('src/app.ts', './weather/weather.service.js', existentes)).toBe('src/weather/weather.service.ts');
  });

  it('resolve "../" a partir da pasta do importador', () => {
    expect(resolverImport('src/weather/weather.service.ts', '../util', existentes)).toBe('src/util.js');
  });

  it('devolve null quando não existe ou quando sai da raiz do projeto', () => {
    expect(resolverImport('src/app.ts', './nao-existe', existentes)).toBeNull();
    expect(resolverImport('src/app.ts', '../../fora', existentes)).toBeNull();
  });
});

describe('sugerirCaminhoDestino', () => {
  it('importador TypeScript => .ts; importador JavaScript => .js', () => {
    expect(sugerirCaminhoDestino('src/auth/auth.module.ts', './strategies/jwt.strategy')).toBe('src/auth/strategies/jwt.strategy.ts');
    expect(sugerirCaminhoDestino('src/app.js', './rotas/clima')).toBe('src/rotas/clima.js');
    expect(sugerirCaminhoDestino('src/app.mjs', './util')).toBe('src/util.js');
  });

  it('"./a.js" num arquivo TypeScript é o a.ts; em JavaScript fica como está', () => {
    expect(sugerirCaminhoDestino('src/app.ts', './util.js')).toBe('src/util.ts');
    expect(sugerirCaminhoDestino('src/app.js', './util.js')).toBe('src/util.js');
  });

  it('mantém extensões de arquivo gerável (json, ts, tsx)', () => {
    expect(sugerirCaminhoDestino('src/app.ts', './dados/config.json')).toBe('src/dados/config.json');
    expect(sugerirCaminhoDestino('src/app.ts', './x.ts')).toBe('src/x.ts');
  });

  it('componente (nome em maiúscula) importado por TSX vira .tsx', () => {
    expect(sugerirCaminhoDestino('src/App.tsx', './ui/Botao')).toBe('src/ui/Botao.tsx');
    expect(sugerirCaminhoDestino('src/App.tsx', './ui/helpers')).toBe('src/ui/helpers.ts');
  });

  it('recursos (css, imagens, fontes) e caminhos fora do projeto não são gerados', () => {
    expect(sugerirCaminhoDestino('src/app.ts', './estilo.css')).toBeNull();
    expect(sugerirCaminhoDestino('src/app.ts', './logo.svg')).toBeNull();
    expect(sugerirCaminhoDestino('src/app.ts', './fonte.woff2')).toBeNull();
    expect(sugerirCaminhoDestino('src/app.ts', '../../fora')).toBeNull();
  });
});

describe('encontrarImportsQuebrados', () => {
  it('lista só os imports que não resolvem, com o trecho e o destino sugerido', () => {
    const arquivos = [
      {
        caminho: 'src/app.module.ts',
        conteudo: `import { A } from './a';\nimport { WebhookModule } from './webhooks/webhook.module';\nimport { Injectable } from '@nestjs/common';`,
      },
      { caminho: 'src/a.ts', conteudo: 'export class A {}' },
    ];

    const quebrados = encontrarImportsQuebrados(arquivos, new Set(arquivos.map((a) => a.caminho)));

    expect(quebrados).toEqual([
      {
        origem: 'src/app.module.ts',
        especificador: './webhooks/webhook.module',
        trecho: "import { WebhookModule } from './webhooks/webhook.module'",
        destino: 'src/webhooks/webhook.module.ts',
      },
    ]);
  });

  it('import de recurso que não existe aparece, mas sem destino (não dá para gerar)', () => {
    const arquivos = [{ caminho: 'src/app.ts', conteudo: "import './estilo.css';" }];

    const quebrados = encontrarImportsQuebrados(arquivos, new Set(['src/app.ts']));

    expect(quebrados).toHaveLength(1);
    expect(quebrados[0].destino).toBeNull();
  });

  it('projeto consistente => lista vazia', () => {
    const arquivos = [
      { caminho: 'src/main.ts', conteudo: "import { AppModule } from './app.module';" },
      { caminho: 'src/app.module.ts', conteudo: "import { x } from './util/x';\nexport class AppModule {}" },
      { caminho: 'src/util/x.ts', conteudo: 'export const x = 1;' },
    ];

    expect(encontrarImportsQuebrados(arquivos, new Set(arquivos.map((a) => a.caminho)))).toEqual([]);
  });
});

describe('nomeDoPacote', () => {
  it('reduz subcaminhos ao nome do pacote', () => {
    expect(nomeDoPacote('lodash/fp')).toBe('lodash');
    expect(nomeDoPacote('express')).toBe('express');
    expect(nomeDoPacote('@nestjs/common')).toBe('@nestjs/common');
    expect(nomeDoPacote('@nestjs/common/decorators')).toBe('@nestjs/common');
  });

  it('não considera pacote: prefixo node:, alias "@/" e "#"', () => {
    expect(nomeDoPacote('node:fs')).toBeNull();
    expect(nomeDoPacote('@/components/x')).toBeNull();
    expect(nomeDoPacote('#interno')).toBeNull();
    expect(nomeDoPacote('@so-escopo')).toBeNull();
  });
});

describe('encontrarPacotesNaoDeclarados', () => {
  const manifesto = JSON.stringify({
    dependencies: { express: '^4.18.0', '@nestjs/common': '^10.0.0' },
    devDependencies: { jest: '^29.0.0' },
  });

  it('lista os pacotes importados que não estão no package.json, com quem os usa', () => {
    const arquivos = [
      { caminho: 'src/a.ts', conteudo: "import express from 'express';\nimport { v4 } from 'uuid';\nimport { J } from 'passport-jwt';" },
      { caminho: 'src/b.ts', conteudo: "import { v4 } from 'uuid/v4';\nimport { Injectable } from '@nestjs/common';" },
    ];

    expect(encontrarPacotesNaoDeclarados(arquivos, manifesto)).toEqual([
      { pacote: 'uuid', usadoPor: ['src/a.ts', 'src/b.ts'] },
      { pacote: 'passport-jwt', usadoPor: ['src/a.ts'] },
    ]);
  });

  it('não conta módulos nativos, imports relativos, aliases e pastas do próprio projeto', () => {
    const arquivos = [
      {
        caminho: 'src/a.ts',
        conteudo: [
          "import { readFile } from 'fs/promises';",
          "import path from 'node:path';",
          "import { x } from './x';",
          "import { User } from 'src/entities/user.entity';", // baseUrl do TypeScript
          "import { C } from '@app/common';", // alias para a pasta app/
          "import { D } from '@/d';",
        ].join('\n'),
      },
      { caminho: 'app/common/index.ts', conteudo: 'export const C = 1;' },
    ];

    expect(encontrarPacotesNaoDeclarados(arquivos, manifesto)).toEqual([]);
  });

  it('conta dependências de desenvolvimento e peer como declaradas', () => {
    const arquivos = [{ caminho: 'src/a.test.ts', conteudo: "import { jest } from 'jest';\nimport r from 'react';" }];
    const comPeer = JSON.stringify({ devDependencies: { jest: '1' }, peerDependencies: { react: '18' } });

    expect(encontrarPacotesNaoDeclarados(arquivos, comPeer)).toEqual([]);
  });

  it('package.json inválido ou sem objeto => sem resultado (não quebra)', () => {
    const arquivos = [{ caminho: 'src/a.ts', conteudo: "import x from 'uuid';" }];

    expect(encontrarPacotesNaoDeclarados(arquivos, '{ quebrado')).toEqual([]);
    expect(encontrarPacotesNaoDeclarados(arquivos, 'null')).toEqual([]);
  });

  it('require também conta, e outras linguagens são ignoradas', () => {
    const arquivos = [
      { caminho: 'src/a.js', conteudo: "const m = require('moment');" },
      { caminho: 'app/main.py', conteudo: 'import numpy' },
    ];

    expect(encontrarPacotesNaoDeclarados(arquivos, manifesto)).toEqual([{ pacote: 'moment', usadoPor: ['src/a.js'] }]);
  });
});
