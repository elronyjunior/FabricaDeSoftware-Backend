// Geração de código com IA em camadas: endpoints, persistência e o novo formato
// de documento. A IA (claudeService) e o Google Drive são MOCKADOS - nenhuma
// chamada real/paga é feita; o banco é o de teste isolado (.env.test).
jest.mock('../../service/ai/claudeService', () => ({
  chatJson: jest.fn(),
  chatJsonConversation: jest.fn(),
  chatText: jest.fn(),
}));
jest.mock('../../service/googleDocsService', () => ({
  deletarArquivo: jest.fn(),
}));

const request = require('supertest');
const app = require('../../app');
const { pool, limparBanco } = require('../helpers/db');
const { gerarTokenTeste } = require('../helpers/auth');
const { chatJson, chatText } = require('../../service/ai/claudeService');
const googleDocsService = require('../../service/googleDocsService');

const PLANO = {
  titulo: 'Código-Fonte - API de Clima',
  resumo_arquitetura: 'API REST em camadas sobre PostgreSQL.',
  stack: ['Node.js', 'Express', 'PostgreSQL'],
  convencoes: ['CommonJS', 'Comentários em português'],
  camadas: [
    { nome: 'Banco', arquivos: [{ caminho: 'db/schema.sql', descricao: 'Tabelas', depende_de: [] }] },
    {
      nome: 'API',
      arquivos: [
        { caminho: 'src/app.js', descricao: 'Aplicação Express', depende_de: ['db/schema.sql'] },
        { caminho: 'src/routes.js', descricao: 'Rotas', depende_de: ['db/schema.sql'] },
      ],
    },
    { nome: 'Docs', arquivos: [{ caminho: 'README.md', descricao: 'Instruções', depende_de: ['src/app.js'] }] },
  ],
};

const CONTEUDOS = {
  'db/schema.sql': 'CREATE TABLE clima (id serial PRIMARY KEY);',
  'src/app.js': "const express = require('express');\nmodule.exports = express();",
  'src/routes.js': 'module.exports = [];',
  'README.md': '# API de Clima\n\n```bash\nnpm start\n```',
};

function caminhoAlvo(user) {
  return /- Caminho: (.+)\n/.exec(user)[1].trim();
}

function mockarIaFeliz() {
  chatJson.mockResolvedValue(PLANO);
  chatText.mockImplementation(async ({ user }) => ({
    texto: CONTEUDOS[caminhoAlvo(user)],
    stopReason: 'end_turn',
  }));
}

function criarDeferido() {
  let resolver;
  const promise = new Promise((resolve) => {
    resolver = resolve;
  });
  return { promise, resolver };
}

describe('Geração de código com IA', () => {
  const authHeader = `Bearer ${gerarTokenTeste()}`;
  const get = (url) => request(app).get(url).set('Authorization', authHeader);
  const post = (url, corpo) => request(app).post(url).set('Authorization', authHeader).send(corpo);

  let usuarioId;
  let clienteId;
  let projetoId;
  let docApiId;
  let docCasosDeUsoId;
  const jobsIniciados = [];

  async function esperarJob(jobId, timeoutMs = 15000) {
    const inicio = Date.now();
    for (;;) {
      const res = await get(`/api/ai/gerar-codigo/status/${jobId}`);
      if (res.body.status !== 'processing') return res.body;
      if (Date.now() - inicio > timeoutMs) throw new Error(`job ${jobId} não terminou`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  async function iniciarGeracao(corpo) {
    const res = await post('/api/ai/gerar-codigo', corpo);
    if (res.body.jobId) jobsIniciados.push(res.body.jobId);
    return res;
  }

  async function criarProjeto(nome = 'API de Clima') {
    const projeto = await pool.query(
      `INSERT INTO projetos (nome_projeto, descricao, escopo, cliente_id, criado_por_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [nome, 'Consulta de clima', 'Previsão do tempo para meteorologistas', clienteId, usuarioId]
    );
    return projeto.rows[0].id;
  }

  async function criarDocumento(projeto, { tipo, titulo, conteudo, quando }) {
    const resultado = await pool.query(
      `INSERT INTO documentos (projeto_id, nome_do_arquivo, arquivo_url, tipo, conteudo_json, data_criacao)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, NOW())) RETURNING id`,
      [projeto, titulo, 'https://exemplo.com/doc', tipo, conteudo ? JSON.stringify(conteudo) : null, quando || null]
    );
    return resultado.rows[0].id;
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    chatJson.mockReset();
    chatText.mockReset();
    googleDocsService.deletarArquivo.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await limparBanco();

    const usuario = await pool.query(
      `INSERT INTO usuarios (nome, email, senha, nivel) VALUES ($1, $2, $3, $4) RETURNING id`,
      ['Usuária Teste', 'usuaria@fabrica.com', 'senha123', 'USUARIO']
    );
    usuarioId = usuario.rows[0].id;

    const cliente = await pool.query(
      `INSERT INTO clientes (razao_social, cnpj, email) VALUES ($1, $2, $3) RETURNING id`,
      ['Cliente Teste LTDA', '11.111.111/0001-11', 'contato@clienteteste.com']
    );
    clienteId = cliente.rows[0].id;

    projetoId = await criarProjeto();

    const tecnologias = await pool.query(
      `INSERT INTO tecnologias (nome, categoria) VALUES ('Node.js', 'Backend'), ('PostgreSQL', 'Banco de Dados') RETURNING id`
    );
    for (const { id } of tecnologias.rows) {
      await pool.query(`INSERT INTO tecnologias_projeto (tecnologia_id, projeto_id) VALUES ($1, $2)`, [id, projetoId]);
    }

    const requisito = await pool.query(
      `INSERT INTO requisitos (tipo, descricao) VALUES ('Funcional', 'Consultar previsão: o sistema retorna o clima atual') RETURNING id`
    );
    await pool.query(
      `INSERT INTO requisitos_projeto (requisito_id, projeto_id, codigo_requisito, prioridade) VALUES ($1, $2, 'RF-001', 'alta')`,
      [requisito.rows[0].id, projetoId]
    );

    docApiId = await criarDocumento(projetoId, {
      tipo: 'API',
      titulo: 'Especificação da API',
      conteudo: { titulo: 'API', secoes: [{ titulo: 'Endpoints', nivel: 1, conteudo: 'GET /clima retorna a previsão' }] },
    });
    docCasosDeUsoId = await criarDocumento(projetoId, {
      tipo: 'Casos de Uso',
      titulo: 'Diagrama de Casos de Uso',
      conteudo: { formato: 'mermaid', mermaid: 'flowchart TD\n  Meteorologista --> Consultar', atores: ['Meteorologista'] },
    });
  });

  afterEach(async () => {
    // Nenhum job pode continuar em segundo plano quando o próximo teste limpar o banco.
    while (jobsIniciados.length > 0) {
      await esperarJob(jobsIniciados.pop());
    }
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await pool.end();
  });

  describe('GET /api/ai/gerar-codigo/contexto/:projetoId', () => {
    it('exige token', async () => {
      const res = await request(app).get(`/api/ai/gerar-codigo/contexto/${projetoId}`);
      expect(res.status).toBe(401);
    });

    it('rejeita id inválido e projeto inexistente', async () => {
      expect((await get('/api/ai/gerar-codigo/contexto/abc')).status).toBe(400);
      expect((await get('/api/ai/gerar-codigo/contexto/0')).status).toBe(400);
      expect((await get('/api/ai/gerar-codigo/contexto/99999')).status).toBe(404);
    });

    it('resume projeto, stack, documentos-fonte e requisitos', async () => {
      const res = await get(`/api/ai/gerar-codigo/contexto/${projetoId}`);

      expect(res.status).toBe(200);
      expect(res.body.projeto).toMatchObject({ id: Number(projetoId), nome: 'API de Clima' });
      expect(res.body.tecnologias).toEqual([
        { nome: 'Node.js', categoria: 'Backend' },
        { nome: 'PostgreSQL', categoria: 'Banco de Dados' },
      ]);
      expect(res.body.requisitos_total).toBe(1);

      expect(res.body.documentos.map((d) => d.tipo).sort()).toEqual(['API', 'Casos de Uso']);
      for (const documento of res.body.documentos) {
        expect(typeof documento.id).toBe('number');
        expect(documento.selecionado).toBe(true);
        expect(documento.titulo).toBeTruthy();
      }
    });

    it('traz só o documento mais recente de cada tipo e ignora outros tipos e documentos sem conteúdo', async () => {
      const maisNovo = await criarDocumento(projetoId, {
        tipo: 'API',
        titulo: 'API v2',
        conteudo: { titulo: 'API v2', secoes: [] },
        quando: '2099-01-01T00:00:00Z',
      });
      await criarDocumento(projetoId, { tipo: 'Requisitos', titulo: 'ERS', conteudo: { titulo: 'x', secoes: [] } });
      await criarDocumento(projetoId, { tipo: 'Arquitetura', titulo: 'Sem conteúdo editável', conteudo: null });
      await criarDocumento(projetoId, {
        tipo: 'Código-Fonte',
        titulo: 'Código anterior',
        conteudo: { formato: 'codigo', arquivos: [] },
      });

      const res = await get(`/api/ai/gerar-codigo/contexto/${projetoId}`);

      const apis = res.body.documentos.filter((d) => d.tipo === 'API');
      expect(apis).toHaveLength(1);
      expect(apis[0].id).toBe(Number(maisNovo));
      expect(res.body.documentos.map((d) => d.tipo).sort()).toEqual(['API', 'Casos de Uso']);
    });
  });

  describe('POST /api/ai/gerar-codigo - validação', () => {
    it('exige token', async () => {
      const res = await request(app).post('/api/ai/gerar-codigo').send({ projetoId });
      expect(res.status).toBe(401);
    });

    it.each([
      ['sem projetoId', {}],
      ['projetoId não numérico', { projetoId: 'abc' }],
      ['projetoId zero', { projetoId: 0 }],
      ['instrucoesExtras que não é texto', { projetoId: 1, instrucoesExtras: 42 }],
      ['instrucoesExtras gigante', { projetoId: 1, instrucoesExtras: 'x'.repeat(2001) }],
      ['documentosIds que não é lista', { projetoId: 1, documentosIds: 'a' }],
      ['documentosIds com item inválido', { projetoId: 1, documentosIds: [1, 'x'] }],
      ['documentosIds demais', { projetoId: 1, documentosIds: Array.from({ length: 21 }, (_, i) => i + 1) }],
    ])('400: %s', async (_nome, corpo) => {
      const res = await post('/api/ai/gerar-codigo', corpo);

      expect(res.status).toBe(400);
      expect(res.body.message).toBeTruthy();
      expect(chatJson).not.toHaveBeenCalled();
    });

    it('404 para projeto inexistente, sem chamar a IA', async () => {
      const res = await post('/api/ai/gerar-codigo', { projetoId: 99999 });

      expect(res.status).toBe(404);
      expect(chatJson).not.toHaveBeenCalled();
    });

    it('status de job inexistente é 404 e exige token', async () => {
      expect((await get('/api/ai/gerar-codigo/status/nao-existe')).status).toBe(404);
      expect((await request(app).get('/api/ai/gerar-codigo/status/x')).status).toBe(401);
    });
  });

  describe('POST /api/ai/gerar-codigo - geração', () => {
    it('gera, salva como documento "Código-Fonte" e devolve o resumo', async () => {
      mockarIaFeliz();

      const inicio = await iniciarGeracao({ projetoId });
      expect(inicio.status).toBe(202);
      expect(inicio.body).toMatchObject({ status: 'processing' });
      expect(inicio.body.jobId).toBeTruthy();

      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('done');
      expect(job.result.message).toBe('Código gerado com sucesso!');
      expect(job.result.resumo).toEqual({ arquivos_total: 4, arquivos_ok: 4, arquivos_com_problema: 0, camadas: 3 });
      expect(job.result.documento).toMatchObject({
        projeto_id: Number(projetoId),
        tipo: 'Código-Fonte',
        nome_do_arquivo: 'Código-Fonte - API de Clima',
        arquivo_url: 'codigo-fonte://pendente',
      });
      expect(typeof job.result.documento.id).toBe('number');
      // o conteúdo (pode ter vários MB) NÃO vai no resultado do job
      expect(job.result.documento).not.toHaveProperty('conteudo_json');

      const conteudo = await get(`/api/documentos/${job.result.documento.id}/conteudo`);
      expect(conteudo.status).toBe(200);

      const json = conteudo.body.conteudo_json;
      expect(json).toMatchObject({
        formato: 'codigo',
        titulo: 'Código-Fonte - API de Clima',
        stack: ['Node.js', 'Express', 'PostgreSQL'],
        resumo_arquitetura: 'API REST em camadas sobre PostgreSQL.',
        convencoes: ['CommonJS', 'Comentários em português'],
        repositorio: null,
        instrucoes_extras: null,
      });
      expect(json.camadas).toEqual([
        { nome: 'Banco', arquivos: ['db/schema.sql'] },
        { nome: 'API', arquivos: ['src/app.js', 'src/routes.js'] },
        { nome: 'Docs', arquivos: ['README.md'] },
      ]);
      expect(json.arquivos.map((a) => a.caminho)).toEqual([
        'db/schema.sql',
        'src/app.js',
        'src/routes.js',
        'README.md',
      ]);
      expect(json.arquivos[0]).toMatchObject({
        linguagem: 'sql',
        descricao: 'Tabelas',
        status: 'ok',
        conteudo: 'CREATE TABLE clima (id serial PRIMARY KEY);\n',
      });
      // o README mantém os blocos de código internos
      expect(json.arquivos[3].conteudo).toContain('```bash\nnpm start\n```');
      expect(json.documentos_usados.map((d) => d.tipo).sort()).toEqual(['API', 'Casos de Uso']);
      expect(Number.isNaN(Date.parse(json.gerado_em))).toBe(false);
    });

    it('o documento aparece na lista do projeto, sem trazer o conteúdo', async () => {
      mockarIaFeliz();
      const inicio = await iniciarGeracao({ projetoId });
      await esperarJob(inicio.body.jobId);

      const lista = await get(`/api/documentos/projeto/${projetoId}`);

      const codigo = lista.body.find((d) => d.tipo === 'Código-Fonte');
      expect(codigo).toBeDefined();
      expect(codigo.tem_conteudo_editavel).toBe(true);
      expect(codigo.arquivo_url).toBe('codigo-fonte://pendente');
      expect(codigo).not.toHaveProperty('conteudo_json');
    });

    it('é aditivo: documentos existentes continuam intactos', async () => {
      mockarIaFeliz();
      const antes = await pool.query('SELECT id FROM documentos ORDER BY id');

      const inicio = await iniciarGeracao({ projetoId });
      await esperarJob(inicio.body.jobId);

      const depois = await pool.query('SELECT id, tipo FROM documentos ORDER BY id');
      expect(depois.rows).toHaveLength(antes.rows.length + 1);
      expect(depois.rows.slice(0, antes.rows.length).map((d) => d.id)).toEqual(antes.rows.map((d) => d.id));
    });

    it('monta o prompt com projeto, stack, requisitos e documentos lidos do banco', async () => {
      mockarIaFeliz();
      const inicio = await iniciarGeracao({ projetoId, instrucoesExtras: 'Priorize testes' });
      await esperarJob(inicio.body.jobId);

      const planejamento = chatJson.mock.calls[0][0].user;
      expect(planejamento).toContain('API de Clima');
      expect(planejamento).toContain('Node.js (Backend)');
      expect(planejamento).toContain('PostgreSQL (Banco de Dados)');
      expect(planejamento).toContain('RF-001');
      expect(planejamento).toContain('GET /clima retorna a previsão');
      expect(planejamento).toContain('Meteorologista --> Consultar');
      expect(planejamento).toContain('Priorize testes');

      const arquivo = chatText.mock.calls[0][0].user;
      expect(arquivo).toContain('PLANO DE ARQUIVOS');
      expect(arquivo).toContain('Priorize testes');
    });

    it('documentosIds restringe as fontes e ignora documentos de outro projeto', async () => {
      mockarIaFeliz();
      const outroProjeto = await criarProjeto('Outro projeto');
      const docDeOutro = await criarDocumento(outroProjeto, {
        tipo: 'API',
        titulo: 'API alheia',
        conteudo: { titulo: 'x', secoes: [{ titulo: 'Segredo', nivel: 1, conteudo: 'CONTEUDO-DE-OUTRO-PROJETO' }] },
      });

      const inicio = await iniciarGeracao({ projetoId, documentosIds: [docCasosDeUsoId, docDeOutro] });
      await esperarJob(inicio.body.jobId);

      const planejamento = chatJson.mock.calls[0][0].user;
      expect(planejamento).toContain('Meteorologista --> Consultar');
      expect(planejamento).not.toContain('GET /clima retorna a previsão'); // API do projeto ficou de fora
      expect(planejamento).not.toContain('CONTEUDO-DE-OUTRO-PROJETO');
    });

    it('documentosIds vazio = NENHUM documento (a pessoa desmarcou todos); só requisitos e stack entram', async () => {
      mockarIaFeliz();

      const inicio = await iniciarGeracao({ projetoId, documentosIds: [] });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('done');
      const planejamento = chatJson.mock.calls[0][0].user;
      expect(planejamento).toContain('API de Clima');
      expect(planejamento).toContain('Node.js (Backend)');
      expect(planejamento).toContain('RF-001');
      expect(planejamento).not.toContain('DOCUMENTOS TÉCNICOS JÁ GERADOS');
      expect(planejamento).not.toContain('GET /clima retorna a previsão');
      expect(planejamento).not.toContain('Meteorologista --> Consultar');

      const json = (await get(`/api/documentos/${job.result.documento.id}/conteudo`)).body.conteudo_json;
      expect(json.documentos_usados).toEqual([]);
    });

    it('expõe o progresso por camada/arquivo enquanto gera', async () => {
      const segura = criarDeferido();
      chatJson.mockResolvedValue(PLANO);
      chatText.mockImplementation(async ({ user }) => {
        if (caminhoAlvo(user) === 'src/app.js') await segura.promise; // segura a 2ª camada
        return { texto: CONTEUDOS[caminhoAlvo(user)], stopReason: 'end_turn' };
      });

      const inicio = await iniciarGeracao({ projetoId });

      let job;
      const limite = Date.now() + 10000;
      do {
        await new Promise((resolve) => setTimeout(resolve, 25));
        job = (await get(`/api/ai/gerar-codigo/status/${inicio.body.jobId}`)).body;
      } while (!(job.progress && job.progress.camada === 2) && Date.now() < limite);

      try {
        expect(job.status).toBe('processing');
        expect(job.stage).toBe('gerando_codigo');
        expect(job.progress).toMatchObject({
          camada: 2,
          camadasTotal: 3,
          camadaNome: 'API',
          arquivosTotal: 4,
        });
        expect(job.progress.arquivosConcluidos).toBeGreaterThanOrEqual(1);
        expect(job.progress.arquivosConcluidos).toBeLessThan(4);
      } finally {
        segura.resolver();
      }

      expect((await esperarJob(inicio.body.jobId)).status).toBe('done');
    });

    it('mostra o plano e os arquivos prontos enquanto gera (parcial), só os novos com ?desde', async () => {
      const segura = criarDeferido();
      chatJson.mockResolvedValue(PLANO);
      chatText.mockImplementation(async ({ user }) => {
        if (caminhoAlvo(user) === 'src/app.js') await segura.promise; // segura a 2ª camada
        return { texto: CONTEUDOS[caminhoAlvo(user)], stopReason: 'end_turn' };
      });

      const inicio = await iniciarGeracao({ projetoId });
      const url = `/api/ai/gerar-codigo/status/${inicio.body.jobId}`;

      let job;
      const limite = Date.now() + 10000;
      do {
        await new Promise((resolve) => setTimeout(resolve, 25));
        job = (await get(url)).body;
      } while (!(job.parcial && job.parcial.total_arquivos >= 2) && Date.now() < limite);

      try {
        expect(job.status).toBe('processing');
        // O plano chega inteiro: título, stack e as camadas com os caminhos.
        expect(job.parcial).toMatchObject({
          formato: 'codigo',
          titulo: PLANO.titulo,
          stack: PLANO.stack,
          desde: 0,
        });
        expect(job.parcial.camadas.map((c) => c.nome)).toEqual(['Banco', 'API', 'Docs']);
        expect(job.parcial.camadas[1].arquivos).toEqual(['src/app.js', 'src/routes.js']);

        // src/app.js está preso: só saíram o schema e as rotas, com o conteúdo.
        const caminhos = job.parcial.arquivos.map((a) => a.caminho);
        expect(caminhos).toEqual(expect.arrayContaining(['db/schema.sql', 'src/routes.js']));
        expect(caminhos).not.toContain('src/app.js');
        const schema = job.parcial.arquivos.find((a) => a.caminho === 'db/schema.sql');
        expect(schema).toMatchObject({ status: 'ok', linguagem: 'sql' });
        expect(schema.conteudo.trim()).toBe(CONTEUDOS['db/schema.sql']);

        // ?desde=N devolve só o que veio depois dos N já recebidos.
        const total = job.parcial.total_arquivos;
        const novos = (await get(`${url}?desde=${total}`)).body.parcial;
        expect(novos).toMatchObject({ desde: total, total_arquivos: total, arquivos: [] });
        const ultimo = (await get(`${url}?desde=${total - 1}`)).body.parcial;
        expect(ultimo.arquivos).toHaveLength(1);

        // desde inválido ou além do total: manda tudo de novo.
        for (const invalido of ['abc', '-1', String(total + 5)]) {
          const tudo = (await get(`${url}?desde=${invalido}`)).body.parcial;
          expect(tudo.desde).toBe(0);
          expect(tudo.arquivos).toHaveLength(total);
        }
      } finally {
        segura.resolver();
      }

      const fim = await esperarJob(inicio.body.jobId);
      expect(fim.status).toBe('done');
      expect(fim.parcial.total_arquivos).toBe(4);
      expect(fim.parcial.arquivos.map((a) => a.caminho).sort()).toEqual(Object.keys(CONTEUDOS).sort());
    });

    it('só um job ativo por projeto: devolve 409 com o jobId em andamento; outro projeto não é afetado', async () => {
      const segura = criarDeferido();
      chatJson.mockImplementation(() => segura.promise.then(() => PLANO));
      chatText.mockImplementation(async ({ user }) => ({
        texto: CONTEUDOS[caminhoAlvo(user)],
        stopReason: 'end_turn',
      }));

      const primeira = await iniciarGeracao({ projetoId });
      expect(primeira.status).toBe(202);

      const segunda = await post('/api/ai/gerar-codigo', { projetoId });
      expect(segunda.status).toBe(409);
      expect(segunda.body.jobId).toBe(primeira.body.jobId);
      expect(segunda.body.message).toMatch(/em andamento/);

      const outroProjeto = await criarProjeto('Outro projeto');
      const terceira = await iniciarGeracao({ projetoId: outroProjeto });
      expect(terceira.status).toBe(202);
      expect(terceira.body.jobId).not.toBe(primeira.body.jobId);

      segura.resolver();
      expect((await esperarJob(primeira.body.jobId)).status).toBe('done');
      expect((await esperarJob(terceira.body.jobId)).status).toBe('done');

      // concluído, o projeto aceita uma nova geração
      const quarta = await iniciarGeracao({ projetoId });
      expect(quarta.status).toBe(202);
    });

    it('duas requisições simultâneas para o mesmo projeto: só uma inicia', async () => {
      const segura = criarDeferido();
      chatJson.mockImplementation(() => segura.promise.then(() => PLANO));
      chatText.mockImplementation(async ({ user }) => ({
        texto: CONTEUDOS[caminhoAlvo(user)],
        stopReason: 'end_turn',
      }));

      const [a, b] = await Promise.all([iniciarGeracao({ projetoId }), iniciarGeracao({ projetoId })]);

      expect([a.status, b.status].sort()).toEqual([202, 409]);
      segura.resolver();
    });

    it('um arquivo que falha vira "falhou" e o resto é entregue', async () => {
      chatJson.mockResolvedValue(PLANO);
      chatText.mockImplementation(async ({ user }) => {
        if (caminhoAlvo(user) === 'src/routes.js') throw new Error('overloaded');
        return { texto: CONTEUDOS[caminhoAlvo(user)], stopReason: 'end_turn' };
      });

      const inicio = await iniciarGeracao({ projetoId });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('done');
      expect(job.result.resumo).toMatchObject({ arquivos_total: 4, arquivos_ok: 3, arquivos_com_problema: 1 });

      const conteudo = await get(`/api/documentos/${job.result.documento.id}/conteudo`);
      const falho = conteudo.body.conteudo_json.arquivos.find((a) => a.caminho === 'src/routes.js');
      expect(falho).toMatchObject({ status: 'falhou', conteudo: '', erro: 'overloaded' });
    });

    it('erro no planejamento => job "error", nada é salvo e o projeto fica livre de novo', async () => {
      chatJson.mockRejectedValue(new Error('Claude_API não configurada no .env'));
      const antes = await pool.query('SELECT COUNT(*)::int AS n FROM documentos');

      const inicio = await iniciarGeracao({ projetoId });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('error');
      expect(job.error).toBe('Claude_API não configurada no .env');
      expect(chatText).not.toHaveBeenCalled();

      const depois = await pool.query('SELECT COUNT(*)::int AS n FROM documentos');
      expect(depois.rows[0].n).toBe(antes.rows[0].n);

      mockarIaFeliz();
      const novo = await iniciarGeracao({ projetoId });
      expect(novo.status).toBe(202);
    });

    it('nenhum arquivo da primeira camada sai => job "error" e nada é salvo', async () => {
      chatJson.mockResolvedValue(PLANO);
      chatText.mockRejectedValue(new Error('credit balance is too low'));
      const antes = await pool.query('SELECT COUNT(*)::int AS n FROM documentos');

      const inicio = await iniciarGeracao({ projetoId });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('error');
      expect(job.error).toMatch(/primeira camada/);

      const depois = await pool.query('SELECT COUNT(*)::int AS n FROM documentos');
      expect(depois.rows[0].n).toBe(antes.rows[0].n);
    });

    // Imita o APIError do SDK quando o limite de gastos do workspace estoura.
    function erroDeLimiteDeUso() {
      const corpo = {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.',
        },
      };
      return Object.assign(new Error(`400 ${JSON.stringify(corpo)}`), { status: 400, error: corpo });
    }

    it('limite de uso da API no planejamento => job "error" com a mensagem em português (sem JSON cru)', async () => {
      chatJson.mockRejectedValue(erroDeLimiteDeUso());

      const inicio = await iniciarGeracao({ projetoId });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('error');
      expect(job.error).toContain('O limite de uso da API da Claude foi atingido');
      expect(job.error).toContain('2026-12-01');
      expect(job.error).not.toContain('{"type"');
    });

    it('limite de uso no meio da geração => job "error", nada é salvo e os arquivos seguintes não chamam a IA', async () => {
      chatJson.mockResolvedValue(PLANO);
      chatText.mockImplementation(async ({ user }) => {
        if (caminhoAlvo(user) === 'src/app.js') throw erroDeLimiteDeUso();
        return { texto: CONTEUDOS[caminhoAlvo(user)], stopReason: 'end_turn' };
      });
      const antes = await pool.query('SELECT COUNT(*)::int AS n FROM documentos');

      const inicio = await iniciarGeracao({ projetoId });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('error');
      expect(job.error).toContain('O limite de uso da API da Claude foi atingido');

      const depois = await pool.query('SELECT COUNT(*)::int AS n FROM documentos');
      expect(depois.rows[0].n).toBe(antes.rows[0].n); // nenhum documento "quebrado" é gravado

      // a 3ª camada (README) nunca foi pedida
      expect(chatText.mock.calls.some(([args]) => caminhoAlvo(args.user) === 'README.md')).toBe(false);

      // e o projeto fica livre para uma nova tentativa depois que o limite for resolvido
      mockarIaFeliz();
      const novo = await iniciarGeracao({ projetoId });
      expect(novo.status).toBe(202);
    });

    it('plano acima dos limites é reduzido por prioridade e o documento registra os ajustes', async () => {
      const muitos = {
        ...PLANO,
        camadas: [
          {
            nome: 'Tudo',
            arquivos: Array.from({ length: 36 }, (_, i) => ({
              caminho: `src/f${i}.js`,
              descricao: 'f',
              prioridade: i < 20 ? 1 : 3,
            })),
          },
        ],
      };
      chatJson.mockResolvedValue(muitos);
      chatText.mockResolvedValue({ texto: 'module.exports = {};', stopReason: 'end_turn' });

      const inicio = await iniciarGeracao({ projetoId });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('done');
      expect(job.result.resumo.arquivos_total).toBe(30);
      expect(chatJson).toHaveBeenCalledTimes(1); // sem nova chamada à IA

      const json = (await get(`/api/documentos/${job.result.documento.id}/conteudo`)).body.conteudo_json;
      expect(json.arquivos).toHaveLength(30);
      expect(json.arquivos.slice(0, 20).map((a) => a.caminho)).toEqual(
        Array.from({ length: 20 }, (_, i) => `src/f${i}.js`) // os de prioridade 1 ficaram todos
      );
      expect(json.ajustes_do_plano).toHaveLength(1);
      expect(json.ajustes_do_plano[0]).toMatch(/6 arquivos de menor prioridade/);
      expect(json.arquivos_descartados_do_plano).toHaveLength(6);
    });

    it('plano com caminhos perigosos: os arquivos inseguros são descartados e nunca chegam ao documento', async () => {
      const plano = {
        ...PLANO,
        camadas: [
          {
            nome: 'Tudo',
            arquivos: [
              { caminho: 'src/app.js', descricao: 'app', depende_de: [] },
              { caminho: '../../fora.js', descricao: 'escapa' },
              { caminho: '.env', descricao: 'segredos' },
              { caminho: '/etc/passwd.txt', descricao: 'absoluto' },
            ],
          },
        ],
      };
      chatJson.mockResolvedValue(plano);
      chatText.mockResolvedValue({ texto: 'module.exports = {};', stopReason: 'end_turn' });

      const inicio = await iniciarGeracao({ projetoId });
      const job = await esperarJob(inicio.body.jobId);

      expect(job.status).toBe('done');
      const conteudo = await get(`/api/documentos/${job.result.documento.id}/conteudo`);
      expect(conteudo.body.conteudo_json.arquivos.map((a) => a.caminho)).toEqual(['src/app.js']);
      expect(conteudo.body.conteudo_json.arquivos_descartados_do_plano.map((d) => d.caminho)).toEqual([
        '../../fora.js',
        '.env',
        '/etc/passwd.txt',
      ]);
      expect(chatText).toHaveBeenCalledTimes(1);
    });
  });

  describe('documento "Código-Fonte" nos endpoints de documentos', () => {
    async function gerarDocumento() {
      mockarIaFeliz();
      const inicio = await iniciarGeracao({ projetoId });
      const job = await esperarJob(inicio.body.jobId);
      return job.result.documento.id;
    }

    it('PUT /conteudo aceita o formato válido (edição de arquivo) e rejeita caminho inseguro', async () => {
      const id = await gerarDocumento();
      const atual = (await get(`/api/documentos/${id}/conteudo`)).body.conteudo_json;

      const editado = { ...atual, arquivos: atual.arquivos.map((a) => (a.caminho === 'src/app.js' ? { ...a, conteudo: '// editado\n' } : a)) };
      const ok = await request(app).put(`/api/documentos/${id}/conteudo`).set('Authorization', authHeader).send({ conteudo_json: editado });
      expect(ok.status).toBe(200);
      expect(ok.body.conteudo_json.arquivos.find((a) => a.caminho === 'src/app.js').conteudo).toBe('// editado\n');

      const perigoso = { ...atual, arquivos: [...atual.arquivos, { caminho: '../escape.js', conteudo: 'x' }] };
      const ruim = await request(app).put(`/api/documentos/${id}/conteudo`).set('Authorization', authHeader).send({ conteudo_json: perigoso });
      expect(ruim.status).toBe(400);
      expect(ruim.body.message).toMatch(/caminho/);
    });

    it('DELETE remove só a linha do banco (marcador não é link do Drive)', async () => {
      const id = await gerarDocumento();

      const res = await request(app).delete(`/api/documentos/${id}`).set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(googleDocsService.deletarArquivo).not.toHaveBeenCalled();
      const restante = await pool.query('SELECT 1 FROM documentos WHERE id = $1', [id]);
      expect(restante.rows).toHaveLength(0);
    });

    it('DELETE de documento publicado (URL do GitHub com "/d/") nunca vira exclusão no Drive', async () => {
      const id = await criarDocumento(projetoId, { tipo: 'Código-Fonte', titulo: 'Publicado', conteudo: { formato: 'codigo', arquivos: [] } });
      await pool.query('UPDATE documentos SET arquivo_url = $1 WHERE id = $2', ['https://github.com/d/meu-repo', id]);

      const res = await request(app).delete(`/api/documentos/${id}`).set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(googleDocsService.deletarArquivo).not.toHaveBeenCalled();
    });

    it('DELETE de documento do Google Docs continua apagando o arquivo no Drive', async () => {
      googleDocsService.deletarArquivo.mockResolvedValue();
      const id = await criarDocumento(projetoId, { tipo: 'Requisitos', titulo: 'Doc Google', conteudo: null });
      await pool.query('UPDATE documentos SET arquivo_url = $1 WHERE id = $2', [
        'https://docs.google.com/document/d/abc123XYZ/edit',
        id,
      ]);

      const res = await request(app).delete(`/api/documentos/${id}`).set('Authorization', authHeader);

      expect(res.status).toBe(200);
      expect(googleDocsService.deletarArquivo).toHaveBeenCalledWith('abc123XYZ');
    });
  });
});
