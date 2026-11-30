const crypto = require('crypto');

// Configuração falsa: o teste não depende de .env nem do banco. A chave padrão
// (github.tokenEncKey) é lida na hora de cada chamada, então dá para trocá-la aqui.
jest.mock('../../config/env', () => ({ github: { tokenEncKey: null } }));

const { cifrar, decifrar } = require('../../service/github/cripto');
const { github } = require('../../config/env');

const novaChave = () => crypto.randomBytes(32).toString('base64');

// Troca o conteúdo de uma das 4 partes ("v1:iv:tag:cifrado") do valor guardado.
function alterarParte(valor, indice, alterar) {
  const partes = valor.split(':');
  partes[indice] = alterar(partes[indice]);
  return partes.join(':');
}

// Inverte um bit do primeiro byte da parte (base64).
function inverterBit(parteBase64) {
  const bytes = Buffer.from(parteBase64, 'base64');
  bytes[0] ^= 0x01;
  return bytes.toString('base64');
}

describe('cifrar / decifrar', () => {
  afterEach(() => {
    github.tokenEncKey = null;
  });

  it('faz a ida e volta do texto', () => {
    const chave = novaChave();
    const token = 'gho_16C7e42F292c6912E7710c838347Ae178B4a';

    expect(decifrar(cifrar(token, chave), chave)).toBe(token);
  });

  it('preserva texto vazio, acentos, emoji e textos longos', () => {
    const chave = novaChave();

    for (const texto of ['', 'ação — 日本語 😀', 'x'.repeat(10000)]) {
      expect(decifrar(cifrar(texto, chave), chave)).toBe(texto);
    }
  });

  it('guarda no formato v1:<iv>:<tag>:<cifrado> sem expor o texto original', () => {
    const chave = novaChave();
    const token = 'gho_segredo_super_secreto';

    const valor = cifrar(token, chave);
    const partes = valor.split(':');

    expect(partes).toHaveLength(4);
    expect(partes[0]).toBe('v1');
    expect(Buffer.from(partes[1], 'base64')).toHaveLength(12); // IV
    expect(Buffer.from(partes[2], 'base64')).toHaveLength(16); // auth tag
    expect(valor).not.toContain(token);
    expect(Buffer.from(partes[3], 'base64').toString('utf8')).not.toContain(token);
  });

  it('usa um IV diferente (e portanto um resultado diferente) a cada chamada', () => {
    const chave = novaChave();

    const a = cifrar('mesmo texto', chave);
    const b = cifrar('mesmo texto', chave);

    expect(a).not.toBe(b);
    expect(a.split(':')[1]).not.toBe(b.split(':')[1]);
    expect(decifrar(a, chave)).toBe('mesmo texto');
    expect(decifrar(b, chave)).toBe('mesmo texto');
  });

  describe('detecta adulteração', () => {
    const chave = novaChave();
    const original = cifrar('gho_token_de_teste', chave);

    it('no texto cifrado', () => {
      const adulterado = alterarParte(original, 3, inverterBit);
      expect(() => decifrar(adulterado, chave)).toThrow(/Não foi possível decifrar/);
    });

    it('no auth tag', () => {
      const adulterado = alterarParte(original, 2, inverterBit);
      expect(() => decifrar(adulterado, chave)).toThrow(/Não foi possível decifrar/);
    });

    it('no IV', () => {
      const adulterado = alterarParte(original, 1, inverterBit);
      expect(() => decifrar(adulterado, chave)).toThrow(/Não foi possível decifrar/);
    });

    it('em um valor vazio (só o tag protege)', () => {
      const vazio = cifrar('', chave);
      const adulterado = alterarParte(vazio, 2, inverterBit);
      expect(() => decifrar(adulterado, chave)).toThrow(/Não foi possível decifrar/);
    });

    it('recusa tag truncado', () => {
      const truncado = alterarParte(original, 2, (tag) =>
        Buffer.from(tag, 'base64').subarray(0, 8).toString('base64')
      );
      expect(() => decifrar(truncado, chave)).toThrow(/formato desconhecido/);
    });

    it('recusa versão desconhecida, partes faltando e valores que não são texto', () => {
      expect(() => decifrar(original.replace(/^v1/, 'v2'), chave)).toThrow(/formato desconhecido/);
      expect(() => decifrar('v1:abc:def', chave)).toThrow(/formato desconhecido/);
      expect(() => decifrar(`${original}:extra`, chave)).toThrow(/formato desconhecido/);
      expect(() => decifrar('token-em-texto-puro', chave)).toThrow(/formato desconhecido/);
      expect(() => decifrar('', chave)).toThrow(/formato desconhecido/);
      expect(() => decifrar(null, chave)).toThrow(/inválido/);
      expect(() => decifrar(undefined, chave)).toThrow(/inválido/);
    });
  });

  it('falha ao decifrar com a chave errada', () => {
    const valor = cifrar('gho_token_de_teste', novaChave());

    expect(() => decifrar(valor, novaChave())).toThrow(/Não foi possível decifrar/);
  });

  describe('chave inválida', () => {
    it('lança erro claro quando a chave falta', () => {
      for (const chave of [null, undefined, '', '   ']) {
        expect(() => cifrar('texto', chave)).toThrow(/ausente/);
        expect(() => decifrar('v1:a:b:c', chave)).toThrow(/ausente/);
      }
    });

    it('lança erro claro quando a chave não tem 32 bytes', () => {
      const curta = crypto.randomBytes(16).toString('base64');
      const longa = crypto.randomBytes(48).toString('base64');

      expect(() => cifrar('texto', curta)).toThrow(/32 bytes/);
      expect(() => cifrar('texto', longa)).toThrow(/32 bytes/);
      expect(() => decifrar('v1:a:b:c', curta)).toThrow(/32 bytes/);
    });

    it('não vaza a chave na mensagem de erro', () => {
      const curta = crypto.randomBytes(16).toString('base64');

      let erro;
      try {
        cifrar('texto', curta);
      } catch (e) {
        erro = e;
      }

      expect(erro).toBeDefined();
      expect(erro.message).not.toContain(curta);
    });

    it('recusa cifrar algo que não é texto', () => {
      expect(() => cifrar(12345, novaChave())).toThrow(TypeError);
      expect(() => cifrar(null, novaChave())).toThrow(TypeError);
    });
  });

  describe('chave padrão (config/env)', () => {
    it('usa github.tokenEncKey quando nenhuma chave é passada, lida na hora da chamada', () => {
      const chave = novaChave();
      github.tokenEncKey = chave;

      const valor = cifrar('gho_token_de_teste');

      expect(decifrar(valor)).toBe('gho_token_de_teste');
      expect(decifrar(valor, chave)).toBe('gho_token_de_teste');
    });

    it('falha com erro claro se a chave padrão não estiver configurada', () => {
      github.tokenEncKey = null;

      expect(() => cifrar('texto')).toThrow(/GITHUB_TOKEN_ENC_KEY/);
      expect(() => decifrar('v1:a:b:c')).toThrow(/GITHUB_TOKEN_ENC_KEY/);
    });

    it('o que foi cifrado com uma chave padrão não abre depois que ela é trocada', () => {
      github.tokenEncKey = novaChave();
      const valor = cifrar('gho_token_de_teste');

      github.tokenEncKey = novaChave();

      expect(() => decifrar(valor)).toThrow(/Não foi possível decifrar/);
    });
  });
});
