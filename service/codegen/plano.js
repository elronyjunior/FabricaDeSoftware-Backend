// Validação e ajuste do plano de arquivos que a IA devolve na etapa de planejamento.
//
// O plano é saída de IA, então nada nele é confiável: caminhos podem ser
// inseguros, o número de arquivos/camadas pode estourar o custo e as
// dependências podem apontar para arquivos que não existem. Aqui tudo vira um
// plano normalizado - ou um erro descrevendo o que está errado, que o gerador
// usa para pedir uma correção à própria IA.
//
// Limites de tamanho NÃO são tratados com "rejeitar e pedir de novo": num teste
// real o modelo passou do teto (42 arquivos/9 camadas para 30/6) até depois de
// receber o aviso. Quando o plano passa do limite, o servidor o reduz sozinho
// e de forma determinística - tira os arquivos de menor prioridade (testes e
// docs extras primeiro) e funde camadas vizinhas - sem outra chamada à IA.
const {
  validarCaminho,
  detectarConflitos,
  eArquivoAgregador,
  eArquivoIndependente,
  eArquivoDeTeste,
  eArquivoDeDocumentacao,
} = require('./caminhos');

class PlanoInvalidoError extends Error {
  constructor(problemas) {
    super(`Plano inválido: ${problemas.slice(0, 5).join('; ')}`);
    this.name = 'PlanoInvalidoError';
    this.problemas = problemas;
  }
}

function texto(valor, maximo) {
  return typeof valor === 'string' ? valor.trim().slice(0, maximo) : '';
}

function listaDeTextos(valor, maxItens, maxCaracteres) {
  if (!Array.isArray(valor)) return [];
  return valor
    .map((item) => texto(item, maxCaracteres))
    .filter(Boolean)
    .slice(0, maxItens);
}

// 1 = essencial para o projeto funcionar, 2 = importante, 3 = complementar.
// Sem valor válido, vale 2.
function prioridadeDe(valor) {
  const numero = Number(valor);
  return numero === 1 || numero === 2 || numero === 3 ? numero : 2;
}

// README, manifestos, .env.example e arquivos de configuração triviais nunca
// são cortados por limite de tamanho: o projeto fica inútil sem eles.
function eProtegido(caminho) {
  return eArquivoAgregador(caminho) || eArquivoIndependente(caminho);
}

// Quanto MAIOR, mais cedo o arquivo sai quando o plano passa do limite:
// testes e documentação extra primeiro, depois a prioridade 3, 2 e 1.
function ordemDeCorte(arquivo) {
  if (eArquivoDeTeste(arquivo.caminho) || eArquivoDeDocumentacao(arquivo.caminho)) return 4;
  return arquivo.prioridade;
}

function contarArquivos(camadas) {
  return camadas.reduce((soma, camada) => soma + camada.arquivos.length, 0);
}

// "src/webhooks/webhook.module.ts" -> "webhook.module" (o nome como outros
// arquivos costumam citá-lo nas descrições: "importa o webhook.module").
function nomeBase(caminho) {
  const nome = caminho.split('/').pop();
  const ponto = nome.lastIndexOf('.');
  return ponto > 0 ? nome.slice(0, ponto) : nome;
}

// Quantos OUTROS arquivos do plano dependem deste (depende_de) ou o citam na
// descrição. Serve para não cortar um arquivo que outro ainda referencia
// (o corte de "webhook.module" deixou o app.module importando um arquivo que
// não existia mais). Nomes curtos demais ("app", "main") não contam como citação.
function contarDependentes(camadas) {
  const todos = camadas.flatMap((camada) => camada.arquivos);
  const dependentes = new Map();

  for (const arquivo of todos) {
    const nome = nomeBase(arquivo.caminho);
    let total = 0;
    for (const outro of todos) {
      if (outro === arquivo) continue;
      const cita =
        outro.descricao.includes(arquivo.caminho) || (nome.length >= 6 && outro.descricao.includes(nome));
      if (outro.depende_de.includes(arquivo.caminho) || cita) total += 1;
    }
    dependentes.set(arquivo, total);
  }

  return dependentes;
}

// Remove, nesta ordem, os arquivos de maior "ordem de corte"; em empate, os
// que ninguém referencia; depois os das camadas mais tardias e, dentro da
// camada, os do fim. Modifica `camadas`. Devolve os arquivos removidos.
function reduzirArquivos(camadas, maxArquivos) {
  const excesso = contarArquivos(camadas) - maxArquivos;
  if (excesso <= 0) return [];

  const dependentes = contarDependentes(camadas);
  const candidatos = [];
  camadas.forEach((camada, indiceCamada) => {
    camada.arquivos.forEach((arquivo, indiceArquivo) => {
      if (!eProtegido(arquivo.caminho)) candidatos.push({ arquivo, indiceCamada, indiceArquivo });
    });
  });

  candidatos.sort(
    (a, b) =>
      ordemDeCorte(b.arquivo) - ordemDeCorte(a.arquivo) ||
      Number(dependentes.get(a.arquivo) > 0) - Number(dependentes.get(b.arquivo) > 0) ||
      b.indiceCamada - a.indiceCamada ||
      b.indiceArquivo - a.indiceArquivo
  );

  const removidos = new Set(candidatos.slice(0, excesso).map((c) => c.arquivo));
  if (removidos.size === 0) return [];

  for (const camada of camadas) {
    camada.arquivos = camada.arquivos.filter((arquivo) => !removidos.has(arquivo));
  }
  return [...removidos];
}

function soTemArquivosDeFechamento(camada) {
  return camada.arquivos.every((arquivo) => eProtegido(arquivo.caminho));
}

// Funde camadas VIZINHAS (a dupla de menor tamanho primeiro) até caber no
// limite. A última camada fica de fora quando só tem manifestos/README: eles
// precisam ser gerados depois de todo o código para listar o que ele usa.
// Modifica `camadas`. Devolve quantas fusões foram feitas.
function fundirCamadas(camadas, maxCamadas) {
  let fusoes = 0;

  while (camadas.length > maxCamadas) {
    const ultimaFicaSeparada =
      maxCamadas > 1 && camadas.length > 2 && soTemArquivosDeFechamento(camadas[camadas.length - 1]);
    const limite = ultimaFicaSeparada ? camadas.length - 1 : camadas.length;

    let melhor = -1;
    let menorTamanho = Infinity;
    for (let i = 0; i + 1 < limite; i += 1) {
      const tamanho = camadas[i].arquivos.length + camadas[i + 1].arquivos.length;
      if (tamanho < menorTamanho) {
        menorTamanho = tamanho;
        melhor = i;
      }
    }
    if (melhor === -1) break;

    const [a, b] = [camadas[melhor], camadas[melhor + 1]];
    camadas.splice(melhor, 2, {
      nome: `${a.nome} + ${b.nome}`.slice(0, 80),
      arquivos: [...a.arquivos, ...b.arquivos],
    });
    fusoes += 1;
  }

  return fusoes;
}

// Só vale dependência de arquivo de camada ANTERIOR: os da mesma camada são
// gerados ao mesmo tempo e não enxergam uns aos outros.
function limparDependencias(camadas) {
  const anteriores = new Set();

  for (const camada of camadas) {
    for (const arquivo of camada.arquivos) {
      arquivo.depende_de = arquivo.depende_de.filter((caminho) => anteriores.has(caminho));
    }
    camada.arquivos.forEach((arquivo) => anteriores.add(arquivo.caminho));
  }
}

// Retorna o plano normalizado:
//   { titulo, resumo_arquitetura, stack[], convencoes[],
//     camadas: [{ nome, arquivos: [{ caminho, descricao, prioridade, depende_de[] }] }],
//     descartados: [{ caminho, motivo }],   // tudo que saiu do plano e por quê
//     ajustes: [texto] }                    // reduções feitas para caber nos limites
// ou lança PlanoInvalidoError. Caminho inválido ou repetido descarta só aquele
// arquivo; sem nenhum arquivo aproveitável, ou com um caminho que é arquivo e
// pasta ao mesmo tempo, o plano é recusado.
function validarPlano(bruto, { maxArquivos, maxCamadas }) {
  if (typeof bruto !== 'object' || bruto === null || Array.isArray(bruto)) {
    throw new PlanoInvalidoError(['a IA não devolveu um objeto JSON']);
  }

  if (!Array.isArray(bruto.camadas) || bruto.camadas.length === 0) {
    throw new PlanoInvalidoError(['"camadas" deve ser uma lista com pelo menos uma camada']);
  }

  const descartados = [];
  const jaVistos = new Set();
  const camadas = [];

  bruto.camadas.forEach((camadaBruta, indice) => {
    const nome = texto(camadaBruta?.nome, 80) || `Camada ${indice + 1}`;
    const arquivosBrutos = Array.isArray(camadaBruta?.arquivos) ? camadaBruta.arquivos : [];
    const arquivos = [];

    for (const arquivoBruto of arquivosBrutos) {
      const validacao = validarCaminho(arquivoBruto?.caminho);
      if (!validacao.ok) {
        descartados.push({
          caminho: String(arquivoBruto?.caminho ?? '').slice(0, 120),
          motivo: validacao.motivo,
        });
        continue;
      }

      const chave = validacao.caminho.toLowerCase();
      if (jaVistos.has(chave)) {
        descartados.push({ caminho: validacao.caminho, motivo: 'caminho repetido no plano' });
        continue;
      }
      jaVistos.add(chave);

      const dependeDe = [];
      for (const dependencia of Array.isArray(arquivoBruto.depende_de) ? arquivoBruto.depende_de : []) {
        const normalizada = validarCaminho(dependencia);
        if (normalizada.ok && !dependeDe.includes(normalizada.caminho)) dependeDe.push(normalizada.caminho);
      }

      arquivos.push({
        caminho: validacao.caminho,
        descricao: texto(arquivoBruto.descricao, 700),
        prioridade: prioridadeDe(arquivoBruto.prioridade),
        depende_de: dependeDe,
      });
    }

    if (arquivos.length > 0) camadas.push({ nome, arquivos }); // camada sem arquivo válido some
  });

  const problemas = [];
  const todosOsCaminhos = camadas.flatMap((camada) => camada.arquivos.map((a) => a.caminho));
  if (todosOsCaminhos.length === 0) problemas.push('nenhum arquivo com caminho válido');
  problemas.push(...detectarConflitos(todosOsCaminhos));
  if (problemas.length > 0) throw new PlanoInvalidoError(problemas);

  const ajustes = [];

  const removidos = reduzirArquivos(camadas, maxArquivos);
  if (removidos.length > 0) {
    for (const arquivo of removidos) {
      descartados.push({ caminho: arquivo.caminho, motivo: 'removido: o plano passava do limite de arquivos' });
    }
    ajustes.push(
      `${removidos.length} ${removidos.length === 1 ? 'arquivo' : 'arquivos'} de menor prioridade ` +
        `${removidos.length === 1 ? 'foi removido' : 'foram removidos'} do plano (limite de ${maxArquivos} arquivos).`
    );
  }

  // Camadas que ficaram vazias depois do corte somem antes de contar.
  const camadasNaoVazias = camadas.filter((camada) => camada.arquivos.length > 0);
  camadas.length = 0;
  camadas.push(...camadasNaoVazias);

  const fusoes = fundirCamadas(camadas, maxCamadas);
  if (fusoes > 0) {
    ajustes.push(
      `${fusoes} ${fusoes === 1 ? 'fusão' : 'fusões'} de camadas vizinhas para respeitar o limite de ${maxCamadas} camadas.`
    );
  }

  // Só falta estourar o limite se os arquivos protegidos sozinhos já passam dele.
  const restantes = [];
  if (contarArquivos(camadas) > maxArquivos) {
    restantes.push(`há ${contarArquivos(camadas)} arquivos e o máximo é ${maxArquivos}`);
  }
  if (camadas.length > maxCamadas) {
    restantes.push(`há ${camadas.length} camadas e o máximo é ${maxCamadas}`);
  }
  if (restantes.length > 0) throw new PlanoInvalidoError(restantes);

  limparDependencias(camadas);

  return {
    titulo: texto(bruto.titulo, 150),
    resumo_arquitetura: texto(bruto.resumo_arquitetura, 2000),
    stack: listaDeTextos(bruto.stack, 20, 80),
    convencoes: listaDeTextos(bruto.convencoes, 15, 300),
    camadas,
    descartados,
    ajustes,
  };
}

module.exports = { validarPlano, PlanoInvalidoError };
