// Extrai o ID de um arquivo do Google Drive a partir do link guardado em
// documentos.arquivo_url, ou null se o link não é do Google.
//
// Só links de docs.google.com / drive.google.com apontam para um arquivo que
// precisa ser apagado lá ao excluir o documento. Outros links (diagrama no
// mermaid.ink, repositório no GitHub, marcador de código ainda não
// publicado) nunca devem ser tratados como arquivo do Drive - antes bastava
// ter "/d/algo" em qualquer URL (ex.: https://github.com/d/repo) para o
// sistema tentar apagar um arquivo do Drive com esse ID.
//   https://docs.google.com/document/d/ID_DO_ARQUIVO/edit
//   https://drive.google.com/file/d/ID_DO_ARQUIVO/view
const HOSTS_DO_GOOGLE = new Set(['docs.google.com', 'drive.google.com']);

function extrairIdDoDrive(url) {
  let endereco;
  try {
    endereco = new URL(url);
  } catch {
    return null;
  }

  if (endereco.protocol !== 'https:' || !HOSTS_DO_GOOGLE.has(endereco.hostname)) {
    return null;
  }

  const encontrado = endereco.pathname.match(/\/d\/([a-zA-Z0-9-_]+)/);
  return encontrado ? encontrado[1] : null;
}

module.exports = { extrairIdDoDrive };
