// Repositório salvo no JSON de um documento de código: só é reaproveitado se
// for da MESMA conta do GitHub conectada agora e tiver dados utilizáveis (o JSON
// pode ter sido editado à mão). Usado pelo botão "Publicar no GitHub" e pela
// refatoração (commits no mesmo repositório).

const { validarNomeRepo } = require('./nomeRepo');

function branchValido(branch) {
  return (
    typeof branch === 'string' &&
    /^[A-Za-z0-9._/-]{1,255}$/.test(branch) &&
    !branch.includes('..') &&
    !branch.includes('//') &&
    !branch.startsWith('/') &&
    !branch.endsWith('/')
  );
}

// Devolve o destino ou null.
function destinoSalvo(salvo, login) {
  if (!salvo || typeof salvo !== 'object' || Array.isArray(salvo)) return null;

  const { owner, nome, branch } = salvo;
  if (typeof owner !== 'string' || typeof login !== 'string' || owner.toLowerCase() !== login.toLowerCase()) return null;
  if (!validarNomeRepo(nome).ok || !branchValido(branch)) return null;

  return {
    owner,
    nome,
    branch,
    url: `https://github.com/${owner}/${nome}`,
    // Visibilidade não é checada de novo; na dúvida, mostra como privado.
    privado: salvo.privado !== false,
    commit_sha: typeof salvo.commit_sha === 'string' && salvo.commit_sha ? salvo.commit_sha : null,
  };
}

module.exports = { destinoSalvo, branchValido };
