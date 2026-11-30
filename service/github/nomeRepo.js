// Nome do repositório do GitHub: sugestão a partir do título do projeto e
// validação do que a pessoa digitou. O nome vira parte de URL e de um caminho
// da API do GitHub, então só aceitamos o conjunto simples que o GitHub permite.

const NOME_PADRAO = 'projeto-fabrica';
const MAX_TAMANHO = 100;
const NOME_VALIDO = /^[A-Za-z0-9._-]{1,100}$/;

// "Gestão de Estoque - v2!" -> "gestao-de-estoque-v2". Sem acento, minúsculo,
// qualquer sequência de caracteres fora de a-z/0-9 vira um único "-", sem "-"
// nas pontas, no máximo 100 caracteres. Se não sobrar nada, usa o nome padrão.
function sugerirNomeRepo(texto) {
  const slug = String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_TAMANHO)
    // O corte em 100 pode ter deixado um "-" no final.
    .replace(/-+$/g, '');

  return slug || NOME_PADRAO;
}

// Retorna { ok: true, nome } (sem espaços nas pontas) ou { ok: false, motivo }.
function validarNomeRepo(nome) {
  if (typeof nome !== 'string' || !nome.trim()) {
    return { ok: false, motivo: 'o nome do repositório é obrigatório' };
  }

  const limpo = nome.trim();

  if (!NOME_VALIDO.test(limpo)) {
    return {
      ok: false,
      motivo: `use apenas letras, números, ponto, hífen e sublinhado (até ${MAX_TAMANHO} caracteres)`,
    };
  }
  if (limpo === '.' || limpo === '..') {
    return { ok: false, motivo: 'o nome não pode ser "." nem ".."' };
  }
  if (limpo.toLowerCase().endsWith('.git')) {
    return { ok: false, motivo: 'o nome não pode terminar com ".git"' };
  }

  return { ok: true, nome: limpo };
}

module.exports = { sugerirNomeRepo, validarNomeRepo, NOME_PADRAO };
