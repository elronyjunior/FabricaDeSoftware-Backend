// GitHub Pages: publica o código gerado como site estático depois do envio.
//
// Regras:
// - Só para projetos do tipo "Web" (projetos.tipo); o pedido de outro tipo é
//   recusado antes de qualquer chamada ao GitHub.
// - O Pages serve arquivos prontos da raiz ou de docs/ do branch: precisa de um
//   index.html num desses lugares e não pode depender de build (package.json
//   com script "build", como React/Vite).
// - Uma falha aqui NUNCA desfaz a publicação: o código já está no repositório e
//   o resultado explica o motivo (`pages: { ativado: false, motivo }`).

const pool = require('../../db');
const githubClient = require('./githubClient');

const { GithubError } = githubClient;

const MSG_SO_WEB = 'O GitHub Pages só pode ser ligado em projetos do tipo Web.';
const MSG_PRIVADO =
  'O GitHub não liberou o Pages para este repositório privado (no plano gratuito, o Pages só funciona em repositório público). ' +
  'Deixe o repositório público ou use um plano pago e ligue em Settings → Pages.';
const MSG_RECUSADO =
  'O GitHub não permitiu ligar o Pages neste repositório (ex.: Pages desligado na organização). Ligue manualmente em Settings → Pages.';

function semAcento(texto) {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// "Web", "web", " WEB " contam; "Web e Mobile" não (o tipo é uma opção fixa).
function projetoEhWeb(tipo) {
  return typeof tipo === 'string' && semAcento(tipo).trim().toLowerCase() === 'web';
}

async function tipoDoProjeto(projetoId) {
  const r = await pool.query('SELECT tipo FROM projetos WHERE id = $1', [projetoId]);
  return r.rows[0]?.tipo ?? null;
}

// Lê `pages` do corpo: ausente/null => false. Devolve { pages } ou { erro }.
function lerPedidoDePages(valor) {
  if (valor === undefined || valor === null) return { pages: false };
  if (typeof valor !== 'boolean') return { erro: 'O campo "pages" deve ser verdadeiro ou falso.' };
  return { pages: valor };
}

// De onde o Pages serve o site ('/' ou '/docs'), ou { motivo } se o código não
// é um site estático pronto. `arquivos`: [{ caminho, conteudo }].
function pastaDoSite(arquivos) {
  const porCaminho = new Map(arquivos.map((a) => [a.caminho, a]));

  const manifesto = porCaminho.get('package.json');
  if (manifesto) {
    try {
      const scripts = JSON.parse(manifesto.conteudo || '{}')?.scripts;
      if (scripts && typeof scripts.build === 'string' && scripts.build.trim()) {
        return {
          motivo:
            'O site precisa ser compilado (o package.json tem script "build"); o GitHub Pages publica só HTML, CSS e JavaScript prontos.',
        };
      }
    } catch {
      // package.json inválido não impede: o site pode ser HTML puro.
    }
  }

  if (porCaminho.has('index.html')) return { pasta: '/' };
  if (porCaminho.has('docs/index.html')) return { pasta: '/docs' };
  return { motivo: 'Não há um index.html na raiz nem em docs/: o GitHub Pages precisa dele para abrir o site.' };
}

// Liga o Pages depois do envio. Nunca lança: { ativado: true, url, pasta } ou
// { ativado: false, motivo }.
async function ligarPages(token, { owner, nome, branch, privado, arquivos }) {
  const site = pastaDoSite(arquivos);
  if (!site.pasta) return { ativado: false, motivo: site.motivo };

  try {
    const { url } = await githubClient.ativarPages(token, { owner, nome, branch, pasta: site.pasta });
    return { ativado: true, url, pasta: site.pasta };
  } catch (erro) {
    if (erro instanceof GithubError && erro.codigo === 'pages_indisponivel') {
      return { ativado: false, motivo: privado ? MSG_PRIVADO : MSG_RECUSADO };
    }
    const detalhe = erro instanceof GithubError ? erro.message : 'Erro interno.';
    console.error('Não foi possível ligar o GitHub Pages:', detalhe);
    return { ativado: false, motivo: `O código foi publicado, mas o Pages não foi ligado: ${detalhe}` };
  }
}

module.exports = {
  MSG_SO_WEB,
  projetoEhWeb,
  tipoDoProjeto,
  lerPedidoDePages,
  pastaDoSite,
  ligarPages,
};
