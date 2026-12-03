// Peças puras da refatoração de código: diff em trechos, versão dos commits,
// sessão em memória, validação da análise da IA e montagem da versão nova.
const { calcularTrechos, aplicarTrechos, contarLinhas } = require('../../service/refatoracao/diff');
const { lerVersao, ultimaVersao, proximasVersoes, mensagemDoCommit } = require('../../service/refatoracao/versao');
const {
  criarSessao,
  obterSessao,
  limparSessoes,
  TTL_MS,
  MAX_SESSOES_POR_USUARIO,
} = require('../../service/refatoracao/sessaoStore');
const { validarAnalise, edicaoManual } = require('../../service/refatoracao/pedidos');
const { montarConteudo, montarCommits, repositorioPublicado } = require('../../service/refatoracao/concluir');

const ANTIGO = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].join('\n');
const NOVO = ['a', 'B', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].join('\n');

function novaSessao(extra = {}) {
  return criarSessao({
    usuarioId: 1,
    documentoId: 10,
    projetoId: 5,
    projetoNome: 'Loja',
    projetoTipo: 'Web',
    base: { formato: 'codigo', titulo: 'Loja', camadas: [{ nome: 'Base', arquivos: ['a.js', 'b.js', 'quebrado.js'] }] },
    arquivos: [
      { caminho: 'a.js', linguagem: 'javascript', conteudo: 'a', status: 'ok' },
      { caminho: 'b.js', linguagem: 'javascript', conteudo: 'b', status: 'ok' },
      { caminho: 'quebrado.js', linguagem: 'javascript', conteudo: '', status: 'falhou', erro: 'x' },
    ],
    ...extra,
  });
}

afterEach(() => {
  limparSessoes();
  jest.useRealTimers();
});

describe('diff em trechos', () => {
  it('separa blocos de mudança e conta as linhas', () => {
    const trechos = calcularTrechos(ANTIGO, NOVO);

    expect(trechos).toHaveLength(2);
    expect(trechos[0]).toMatchObject({ indice: 0, linha_antiga: 2, linha_nova: 2, removidas: ['b'], adicionadas: ['B'] });
    expect(trechos[0].contexto_antes).toEqual(['a']);
    expect(trechos[0].contexto_depois).toEqual(['c', 'd', 'e']);
    expect(trechos[1]).toMatchObject({ indice: 1, removidas: [], adicionadas: ['k'] });
    expect(contarLinhas(trechos)).toEqual({ adicionadas: 2, removidas: 1 });
  });

  it('aplica só os trechos escolhidos', () => {
    expect(aplicarTrechos(ANTIGO, NOVO, [0])).toBe(ANTIGO.replace('b', 'B'));
    expect(aplicarTrechos(ANTIGO, NOVO, [1])).toBe(`${ANTIGO}\nk`);
    expect(aplicarTrechos(ANTIGO, NOVO, [0, 1])).toBe(NOVO);
    expect(aplicarTrechos(ANTIGO, NOVO, [])).toBe(ANTIGO);
  });

  it('arquivos iguais não têm trechos', () => {
    expect(calcularTrechos('x\ny', 'x\ny')).toEqual([]);
  });
});

describe('versão dos commits', () => {
  it('lê só títulos vX.Y.Z', () => {
    expect(lerVersao('v1.3.82\n\nTexto')).toEqual({ major: 1, minor: 3, patch: 82 });
    expect(lerVersao('Código gerado pela IA')).toBeNull();
    expect(lerVersao('v1.2')).toBeNull();
    expect(lerVersao('v1.2.3.4')).toBeNull();
  });

  it('parte da última versão do branch; sem nenhuma, de v0.1.0', () => {
    expect(ultimaVersao(['Merge', 'v0.1.4\n\nx', 'v0.1.2'])).toEqual({ major: 0, minor: 1, patch: 4 });
    expect(proximasVersoes(['Merge', 'v0.1.4\n\nx'], 3)).toEqual(['v0.1.5', 'v0.1.6', 'v0.1.7']);
    expect(proximasVersoes(['Código-fonte gerado'], 2)).toEqual(['v0.1.1', 'v0.1.2']);
    expect(proximasVersoes([], 0)).toEqual([]);
  });

  it('monta a mensagem com título e parágrafo', () => {
    expect(mensagemDoCommit('v0.1.1', { titulo: 'Corrige o login', descricao: 'O botão agora valida o e-mail' })).toBe(
      'v0.1.1\n\nCorrige o login. O botão agora valida o e-mail.'
    );
    expect(mensagemDoCommit('v0.1.2', { titulo: '', descricao: '' })).toBe('v0.1.2');
  });
});

describe('sessão em memória', () => {
  it('só o dono acessa e o acesso renova a validade', () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const sessao = novaSessao();
    jest.advanceTimersByTime(TTL_MS - 1000);

    expect(obterSessao(sessao.id, 1)).toBe(sessao);
    expect(() => obterSessao(sessao.id, 2)).toThrow(expect.objectContaining({ status: 404 }));

    jest.advanceTimersByTime(TTL_MS - 1000);
    expect(obterSessao(sessao.id, 1)).toBe(sessao);
    jest.advanceTimersByTime(TTL_MS + 1);
    expect(() => obterSessao(sessao.id, 1)).toThrow(expect.objectContaining({ codigo: 'sessao_nao_encontrada' }));
  });

  it('passou do teto por usuário, a mais antiga sai', () => {
    const sessoes = [];
    for (let i = 0; i <= MAX_SESSOES_POR_USUARIO; i += 1) sessoes.push(novaSessao());

    expect(() => obterSessao(sessoes[0].id, 1)).toThrow(expect.objectContaining({ status: 404 }));
    expect(obterSessao(sessoes[MAX_SESSOES_POR_USUARIO].id, 1)).toBeTruthy();
  });

  it('guarda o repositório da versão base à parte', () => {
    const repo = { url: 'https://github.com/o/r', owner: 'o', nome: 'r', branch: 'main', commit_sha: 'abc' };
    expect(novaSessao({ repositorio: repo }).baseRepositorio).toEqual(repo);
    expect(novaSessao({ repositorio: 'lixo' }).baseRepositorio).toBeNull();
    expect(repositorioPublicado(repo)).toBe(true);
    expect(repositorioPublicado({ ...repo, commit_sha: null, publicado_em: null })).toBe(false);
  });
});

describe('validação da análise da IA', () => {
  const regras = [{ id: 7, codigo: 'RF-001', tipo: 'Funcional', descricao: 'Login por e-mail', prioridade: 'alta' }];

  it('corrige ações, descarta caminhos proibidos e regras sem mudança', () => {
    const sessao = novaSessao();
    const analise = validarAnalise(
      {
        entendimento: 'Trocar o login',
        arquivos: [
          { caminho: 'a.js', acao: 'criar', o_que_mudar: 'x' },
          { caminho: 'novo/c.js', acao: 'alterar' },
          { caminho: 'nao-existe.js', acao: 'remover' },
          { caminho: '.env', acao: 'criar' },
          { caminho: '../fora.js', acao: 'criar' },
          { caminho: 'a.js', acao: 'alterar' },
        ],
        regras: [
          { tipo: 'alterar', requisito_id: 7, texto_proposto: 'Login por e-mail' },
          { tipo: 'alterar', requisito_id: 999, texto_proposto: 'Outro' },
          { tipo: 'alterar', requisito_id: 7, texto_proposto: 'Login por CPF', motivo: 'pedido' },
          { tipo: 'novo', tipo_requisito: 'não funcional', texto_proposto: 'Responder em 1 s' },
        ],
      },
      { sessao, regras }
    );

    expect(analise.arquivos).toEqual([
      { caminho: 'a.js', acao: 'alterar', o_que_mudar: 'x' },
      { caminho: 'novo/c.js', acao: 'criar', o_que_mudar: 'Ajustar conforme o pedido.' },
    ]);
    expect(analise.avisos).toHaveLength(2);
    expect(analise.regras).toEqual([
      {
        tipo: 'alterar',
        requisito_id: 7,
        codigo: 'RF-001',
        texto_atual: 'Login por e-mail',
        texto_proposto: 'Login por CPF',
        motivo: 'pedido',
      },
      { tipo: 'novo', tipo_requisito: 'Não Funcional', texto_proposto: 'Responder em 1 s', motivo: '' },
    ]);
    expect(analise.titulo_commit).toBe('Trocar o login');
  });

  it('pedido recusado não traz arquivos', () => {
    const analise = validarAnalise(
      { pode_fazer: false, motivo_recusa: 'Fora do escopo', arquivos: [{ caminho: 'a.js' }] },
      { sessao: novaSessao(), regras }
    );
    expect(analise).toMatchObject({ pode_fazer: false, motivo_recusa: 'Fora do escopo', arquivos: [] });
  });

  it('resposta que não é objeto vira erro 502', () => {
    expect(() => validarAnalise('texto', { sessao: novaSessao(), regras })).toThrow(expect.objectContaining({ status: 502 }));
  });
});

describe('edição manual', () => {
  it('cria, altera e remove, cada uma como uma mudança', () => {
    const sessao = novaSessao();
    edicaoManual(sessao, { caminho: 'pasta/novo.js', conteudo: 'oi' });
    edicaoManual(sessao, { caminho: 'a.js', conteudo: 'a2', titulo: 'Ajusta a' });
    edicaoManual(sessao, { caminho: 'b.js', remover: true });

    expect(sessao.mudancas.map((m) => [m.origem, m.titulo, m.arquivos[0].acao])).toEqual([
      ['manual', 'Novo arquivo pasta/novo.js', 'criar'],
      ['manual', 'Ajusta a', 'alterar'],
      ['manual', 'Remoção de b.js', 'remover'],
    ]);
    expect([...sessao.arquivos.keys()]).toEqual(['a.js', 'quebrado.js', 'pasta/novo.js']);
  });

  it('recusa caminho proibido, conflito arquivo x pasta e edição sem mudança', () => {
    const sessao = novaSessao();
    // .env passa no validador de caminhos, mas nunca vai para o repositório.
    expect(() => edicaoManual(sessao, { caminho: 'config/.env', conteudo: 'a' })).toThrow(
      expect.objectContaining({ codigo: expect.stringMatching(/^caminho_(proibido|invalido)$/) })
    );
    expect(() => edicaoManual(sessao, { caminho: 'node_modules/x/index.js', conteudo: 'a' })).toThrow(
      expect.objectContaining({ codigo: 'caminho_invalido' })
    );
    expect(() => edicaoManual(sessao, { caminho: 'a.js/dentro.js', conteudo: 'a' })).toThrow(
      expect.objectContaining({ codigo: 'caminho_em_conflito' })
    );
    expect(() => edicaoManual(sessao, { caminho: 'a.js', conteudo: 'a' })).toThrow(expect.objectContaining({ codigo: 'sem_mudanca' }));
    expect(() => edicaoManual(sessao, { caminho: 'x.js', remover: true })).toThrow(expect.objectContaining({ status: 404 }));
    expect(sessao.mudancas).toHaveLength(0);
  });
});

describe('montagem da versão nova e dos commits', () => {
  it('versão nova: arquivos da cópia de trabalho, camadas ajustadas e origem', () => {
    const sessao = novaSessao({ repositorio: { url: 'https://github.com/o/r' } });
    edicaoManual(sessao, { caminho: 'quebrado.js', conteudo: 'consertado' });
    edicaoManual(sessao, { caminho: 'b.js', remover: true });
    edicaoManual(sessao, { caminho: 'novo.js', conteudo: 'n' });

    const conteudo = montarConteudo(sessao);

    expect(conteudo.repositorio).toBeNull();
    expect(conteudo.arquivos.find((a) => a.caminho === 'quebrado.js')).toEqual({
      caminho: 'quebrado.js',
      linguagem: 'javascript',
      descricao: '',
      conteudo: 'consertado',
      status: 'ok',
    });
    expect(conteudo.camadas).toEqual([
      { nome: 'Base', arquivos: ['a.js', 'quebrado.js'] },
      { nome: 'Refatoração', arquivos: ['novo.js'] },
    ]);
    expect(conteudo.origem).toMatchObject({ tipo: 'refatoracao', documento_base_id: 10 });
    expect(conteudo.origem.mudancas).toHaveLength(3);
  });

  it('commits: remoção de arquivo que nunca subiu é ignorada e commit vazio sai', () => {
    const sessao = novaSessao();
    edicaoManual(sessao, { caminho: 'quebrado.js', remover: true }); // falhou na geração: nunca subiu
    edicaoManual(sessao, { caminho: 'novo.js', conteudo: 'n' });
    edicaoManual(sessao, { caminho: 'novo.js', remover: true }); // subiu no commit anterior
    edicaoManual(sessao, { caminho: 'a.js', conteudo: 'a2' });

    const commits = montarCommits(sessao);

    expect(commits.map((c) => c.arquivos)).toEqual([
      [{ caminho: 'novo.js', conteudo: 'n' }],
      [{ caminho: 'novo.js', remover: true }],
      [{ caminho: 'a.js', conteudo: 'a2' }],
    ]);
  });
});
