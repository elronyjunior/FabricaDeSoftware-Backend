// Validação do JSON estruturado de um documento antes de salvar edições.
// O cliente (editor in-app) só deveria mandar formas válidas, mas nunca
// confiamos cegamente em input externo. `tabelas` não é editável no editor
// in-app (v1), então só checamos que continua sendo uma lista, sem validar
// a estrutura interna dela.

const { validarCaminho, detectarConflitos } = require('../codegen/caminhos');

function eTexto(valor) {
  return typeof valor === 'string';
}

function validarSecao(secao, caminho) {
  if (typeof secao !== 'object' || secao === null || Array.isArray(secao)) {
    return `${caminho}: deve ser um objeto`;
  }

  if (!eTexto(secao.titulo)) {
    return `${caminho}.titulo: deve ser texto`;
  }

  if (!Number.isInteger(secao.nivel) || secao.nivel < 1 || secao.nivel > 3) {
    return `${caminho}.nivel: deve ser um número inteiro entre 1 e 3`;
  }

  if (secao.conteudo != null && !eTexto(secao.conteudo)) {
    return `${caminho}.conteudo: deve ser texto`;
  }

  if (secao.itens != null) {
    if (!Array.isArray(secao.itens) || secao.itens.some((item) => !eTexto(item))) {
      return `${caminho}.itens: deve ser uma lista de textos`;
    }
  }

  if (secao.subsecoes != null) {
    if (!Array.isArray(secao.subsecoes)) {
      return `${caminho}.subsecoes: deve ser uma lista`;
    }
    for (let i = 0; i < secao.subsecoes.length; i += 1) {
      const erro = validarSecao(secao.subsecoes[i], `${caminho}.subsecoes[${i}]`);
      if (erro) return erro;
    }
  }

  return null;
}

// Formato "Diagrama Mermaid" (sem secoes/tabelas - ver
// service/documentos/salvarDocumentoMermaid.js) não passa pelo editor de
// seções in-app, mas validamos do mesmo jeito caso algo tente salvar esse
// formato por aqui.
function validarConteudoDiagramaMermaid(conteudo) {
  if (!eTexto(conteudo.mermaid) || !conteudo.mermaid.trim()) {
    return 'mermaid deve ser texto não-vazio';
  }
  if (conteudo.imagem_base64 != null && !eTexto(conteudo.imagem_base64)) {
    return 'imagem_base64 deve ser texto';
  }
  if (conteudo.atores != null && (!Array.isArray(conteudo.atores) || conteudo.atores.some((a) => !eTexto(a)))) {
    return 'atores deve ser uma lista de textos';
  }
  return null;
}

const STATUS_ARQUIVO_CODIGO = ['ok', 'truncado', 'falhou'];
const MAX_ARQUIVOS_CODIGO = 200;

function eListaDeTextos(valor) {
  return Array.isArray(valor) && valor.every((item) => eTexto(item));
}

function validarArquivoCodigo(arquivo, indice) {
  const rotulo = `arquivos[${indice}]`;

  if (typeof arquivo !== 'object' || arquivo === null || Array.isArray(arquivo)) {
    return `${rotulo}: deve ser um objeto`;
  }

  const caminho = validarCaminho(arquivo.caminho);
  if (!caminho.ok) return `${rotulo}.caminho: ${caminho.motivo}`;
  if (caminho.caminho !== arquivo.caminho) return `${rotulo}.caminho: deve estar normalizado`;

  if (!eTexto(arquivo.conteudo)) return `${rotulo}.conteudo: deve ser texto`;

  for (const campo of ['linguagem', 'descricao', 'aviso', 'erro']) {
    if (arquivo[campo] != null && !eTexto(arquivo[campo])) return `${rotulo}.${campo}: deve ser texto`;
  }

  if (arquivo.status != null && !STATUS_ARQUIVO_CODIGO.includes(arquivo.status)) {
    return `${rotulo}.status: deve ser um de ${STATUS_ARQUIVO_CODIGO.join(', ')}`;
  }

  return null;
}

// Formato "Código-Fonte" (ver service/codegen/persistencia.js): lista de
// arquivos gerados pela IA + metadados do plano + dados do repositório do
// GitHub depois de publicado. Os caminhos passam pela mesma validação usada
// no planejamento e na publicação (service/codegen/caminhos.js).
function validarConteudoCodigoFonte(conteudo) {
  if (conteudo.titulo !== undefined && !eTexto(conteudo.titulo)) {
    return 'titulo deve ser texto';
  }

  if (conteudo.resumo_arquitetura != null && !eTexto(conteudo.resumo_arquitetura)) {
    return 'resumo_arquitetura deve ser texto';
  }

  if (conteudo.stack != null && !eListaDeTextos(conteudo.stack)) {
    return 'stack deve ser uma lista de textos';
  }

  if (conteudo.convencoes != null && !eListaDeTextos(conteudo.convencoes)) {
    return 'convencoes deve ser uma lista de textos';
  }

  if (conteudo.camadas != null && !Array.isArray(conteudo.camadas)) {
    return 'camadas deve ser uma lista';
  }

  if (!Array.isArray(conteudo.arquivos)) {
    return 'arquivos deve ser uma lista';
  }

  if (conteudo.arquivos.length > MAX_ARQUIVOS_CODIGO) {
    return `arquivos passa do limite de ${MAX_ARQUIVOS_CODIGO}`;
  }

  for (let i = 0; i < conteudo.arquivos.length; i += 1) {
    const erro = validarArquivoCodigo(conteudo.arquivos[i], i);
    if (erro) return erro;
  }

  const conflitos = detectarConflitos(conteudo.arquivos.map((a) => a.caminho));
  if (conflitos.length > 0) return `arquivos: ${conflitos[0]}`;

  if (conteudo.repositorio != null) {
    const repo = conteudo.repositorio;
    if (typeof repo !== 'object' || Array.isArray(repo)) return 'repositorio deve ser um objeto';
    if (!eTexto(repo.url) || !repo.url.trim()) return 'repositorio.url deve ser texto não-vazio';
  }

  return null;
}

// Retorna null quando válido, ou uma string descrevendo o primeiro problema.
function validarConteudoDocumento(conteudo) {
  if (typeof conteudo !== 'object' || conteudo === null || Array.isArray(conteudo)) {
    return 'conteudo_json deve ser um objeto';
  }

  if (conteudo.formato === 'mermaid') {
    return validarConteudoDiagramaMermaid(conteudo);
  }

  if (conteudo.formato === 'codigo') {
    return validarConteudoCodigoFonte(conteudo);
  }

  if (conteudo.titulo !== undefined && !eTexto(conteudo.titulo)) {
    return 'titulo deve ser texto';
  }

  if (conteudo.sumario_executivo != null && !eTexto(conteudo.sumario_executivo)) {
    return 'sumario_executivo deve ser texto';
  }

  if (conteudo.conclusao != null && !eTexto(conteudo.conclusao)) {
    return 'conclusao deve ser texto';
  }

  if (conteudo.metadata != null && (typeof conteudo.metadata !== 'object' || Array.isArray(conteudo.metadata))) {
    return 'metadata deve ser um objeto';
  }

  if (!Array.isArray(conteudo.secoes)) {
    return 'secoes deve ser uma lista';
  }

  for (let i = 0; i < conteudo.secoes.length; i += 1) {
    const erro = validarSecao(conteudo.secoes[i], `secoes[${i}]`);
    if (erro) return erro;
  }

  if (conteudo.tabelas != null && !Array.isArray(conteudo.tabelas)) {
    return 'tabelas deve ser uma lista';
  }

  return null;
}

module.exports = { validarConteudoDocumento, validarSecao };
