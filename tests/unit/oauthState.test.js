// O módulo guarda os states num Map no escopo do módulo; resetModules dá um
// Map novo (vazio) para cada teste. O relógio é o falso do Jest, então o TTL é
// verificado sem esperar de verdade.
describe('oauthState', () => {
  let criarState;
  let consumirState;
  let tamanho;
  let TTL_MS;
  let MAX_ENTRADAS;

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    ({ criarState, consumirState, tamanho, TTL_MS, MAX_ENTRADAS } = require('../../service/github/oauthState'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('vale 10 minutos e guarda no máximo 1000 states', () => {
    expect(TTL_MS).toBe(10 * 60 * 1000);
    expect(MAX_ENTRADAS).toBe(1000);
  });

  describe('criarState', () => {
    it('gera um texto aleatório em base64url com pelo menos 32 bytes', () => {
      const state = criarState(1);

      expect(state).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(Buffer.from(state, 'base64url').length).toBeGreaterThanOrEqual(32);
    });

    it('gera valores diferentes a cada chamada', () => {
      const states = new Set(Array.from({ length: 50 }, () => criarState(1)));

      expect(states.size).toBe(50);
    });

    it('não usa timers (a limpeza é preguiçosa)', () => {
      criarState(1);
      criarState(2);

      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('consumirState', () => {
    it('devolve o usuário dono do state (número ou texto, como veio do JWT)', () => {
      const a = criarState(42);
      const b = criarState('77');

      expect(consumirState(a)).toBe(42);
      expect(consumirState(b)).toBe('77');
    });

    it('é de uso único: a segunda tentativa devolve null', () => {
      const state = criarState(1);

      expect(consumirState(state)).toBe(1);
      expect(consumirState(state)).toBeNull();
    });

    it('devolve null para state inexistente ou que não é texto', () => {
      criarState(1);

      expect(consumirState('state-que-nao-existe')).toBeNull();
      for (const invalido of [undefined, null, '', 123, [], {}, ['a', 'b']]) {
        expect(consumirState(invalido)).toBeNull();
      }
    });

    it('um state de um usuário não serve para outro', () => {
      const doUsuario1 = criarState(1);
      const doUsuario2 = criarState(2);

      expect(consumirState(doUsuario2)).toBe(2);
      expect(consumirState(doUsuario1)).toBe(1);
    });
  });

  describe('validade (TTL)', () => {
    it('ainda vale um instante antes dos 10 minutos', () => {
      const state = criarState(1);

      jest.advanceTimersByTime(TTL_MS - 1);

      expect(consumirState(state)).toBe(1);
    });

    it('vence aos 10 minutos', () => {
      const state = criarState(1);

      jest.advanceTimersByTime(TTL_MS);

      expect(consumirState(state)).toBeNull();
    });

    it('um state vencido também é descartado ao ser consumido', () => {
      const state = criarState(1);
      jest.advanceTimersByTime(TTL_MS + 1);
      expect(tamanho()).toBe(1);

      expect(consumirState(state)).toBeNull();
      expect(tamanho()).toBe(0);
    });

    it('cada state tem a própria validade, contada a partir da criação', () => {
      const antigo = criarState(1);
      jest.advanceTimersByTime(TTL_MS / 2);
      const recente = criarState(2);

      jest.advanceTimersByTime(TTL_MS / 2); // o antigo completa 10 min; o recente, 5

      expect(consumirState(antigo)).toBeNull();
      expect(consumirState(recente)).toBe(2);
    });
  });

  describe('limites de memória', () => {
    it('descarta os states vencidos quando um novo é criado (limpeza preguiçosa)', () => {
      criarState(1);
      criarState(2);
      criarState(3);
      expect(tamanho()).toBe(3);

      jest.advanceTimersByTime(TTL_MS + 1);
      const novo = criarState(4);

      expect(tamanho()).toBe(1);
      expect(consumirState(novo)).toBe(4);
    });

    it('guarda no máximo MAX_ENTRADAS e descarta os mais antigos primeiro', () => {
      const states = [];
      for (let i = 0; i < MAX_ENTRADAS + 5; i += 1) {
        states.push(criarState(i));
      }

      expect(tamanho()).toBe(MAX_ENTRADAS);
      // Os 5 primeiros (mais antigos) foram descartados...
      for (let i = 0; i < 5; i += 1) {
        expect(consumirState(states[i])).toBeNull();
      }
      // ...e os demais continuam válidos, inclusive o último.
      expect(consumirState(states[5])).toBe(5);
      expect(consumirState(states[MAX_ENTRADAS + 4])).toBe(MAX_ENTRADAS + 4);
    });
  });
});
