const { sugerirNomeRepo, validarNomeRepo } = require('../../service/github/nomeRepo');

describe('sugerirNomeRepo', () => {
  it('gera um slug simples a partir do título', () => {
    expect(sugerirNomeRepo('Sistema de Estoque')).toBe('sistema-de-estoque');
  });

  it('remove acentos e cedilha', () => {
    expect(sugerirNomeRepo('Gestão de Ações e Órgãos')).toBe('gestao-de-acoes-e-orgaos');
    expect(sugerirNomeRepo('Coração, Pão e Açúcar')).toBe('coracao-pao-e-acucar');
  });

  it('põe tudo em minúsculo', () => {
    expect(sugerirNomeRepo('MeuApp PRO')).toBe('meuapp-pro');
  });

  it('troca qualquer sequência de não-alfanuméricos por um único hífen', () => {
    expect(sugerirNomeRepo('App   v2.0 -- (beta)!!')).toBe('app-v2-0-beta');
    expect(sugerirNomeRepo('a_b/c\\d')).toBe('a-b-c-d');
  });

  it('não deixa hífen nas pontas', () => {
    expect(sugerirNomeRepo('  --Projeto X--  ')).toBe('projeto-x');
    expect(sugerirNomeRepo('!!!Olá!!!')).toBe('ola');
  });

  it('limita a 100 caracteres, sem deixar hífen no final do corte', () => {
    const longo = sugerirNomeRepo('a'.repeat(300));
    expect(longo).toBe('a'.repeat(100));

    // O corte cai exatamente sobre o hífen: 99 letras + hífen + resto.
    const comHifenNoCorte = sugerirNomeRepo(`${'a'.repeat(99)} bbbbbbbb`);
    expect(comHifenNoCorte).toBe('a'.repeat(99));
    expect(comHifenNoCorte.length).toBeLessThanOrEqual(100);
  });

  it('usa "projeto-fabrica" quando não sobra nada aproveitável', () => {
    for (const vazio of ['', '   ', '!!!', '---', '😀', '日本語', null, undefined]) {
      expect(sugerirNomeRepo(vazio)).toBe('projeto-fabrica');
    }
  });

  it('o que sugere sempre passa na validação', () => {
    const titulos = ['Sistema de Estoque', 'Gestão de Ações', 'x'.repeat(500), '!!!', 'a.git', '..'];

    for (const titulo of titulos) {
      expect(validarNomeRepo(sugerirNomeRepo(titulo)).ok).toBe(true);
    }
  });
});

describe('validarNomeRepo', () => {
  it('aceita nomes simples e devolve o nome', () => {
    expect(validarNomeRepo('meu-repo')).toEqual({ ok: true, nome: 'meu-repo' });
    expect(validarNomeRepo('Meu_Repo.v2')).toEqual({ ok: true, nome: 'Meu_Repo.v2' });
    expect(validarNomeRepo('a')).toEqual({ ok: true, nome: 'a' });
    expect(validarNomeRepo('.github')).toEqual({ ok: true, nome: '.github' });
  });

  it('ignora espaços nas pontas', () => {
    expect(validarNomeRepo('  meu-repo  ')).toEqual({ ok: true, nome: 'meu-repo' });
  });

  it('aceita exatamente 100 caracteres e recusa 101', () => {
    expect(validarNomeRepo('a'.repeat(100)).ok).toBe(true);

    const resultado = validarNomeRepo('a'.repeat(101));
    expect(resultado.ok).toBe(false);
    expect(resultado.motivo).toMatch(/100/);
  });

  it('recusa vazio, só espaços e valores que não são texto', () => {
    for (const invalido of ['', '   ', undefined, null, 123, {}, []]) {
      const resultado = validarNomeRepo(invalido);
      expect(resultado.ok).toBe(false);
      expect(resultado.motivo).toMatch(/obrigatório/);
    }
  });

  it('recusa caracteres fora de letras, números, ponto, hífen e sublinhado', () => {
    for (const invalido of ['meu repo', 'meu/repo', 'repo!', 'ação', 'a@b', 'a\\b', 're\npo', '../x', 'a:b']) {
      const resultado = validarNomeRepo(invalido);
      expect(resultado.ok).toBe(false);
      expect(typeof resultado.motivo).toBe('string');
    }
  });

  it('recusa "." e ".."', () => {
    expect(validarNomeRepo('.').ok).toBe(false);
    expect(validarNomeRepo('..').ok).toBe(false);
  });

  it('recusa nome terminado em ".git", sem diferenciar maiúsculas', () => {
    for (const invalido of ['repo.git', 'Repo.GIT', '.git', 'a.b.git']) {
      const resultado = validarNomeRepo(invalido);
      expect(resultado.ok).toBe(false);
      expect(resultado.motivo).toMatch(/\.git/);
    }
    expect(validarNomeRepo('repo.github').ok).toBe(true);
    expect(validarNomeRepo('git').ok).toBe(true);
  });
});
