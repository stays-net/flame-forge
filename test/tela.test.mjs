// A página de ponta a ponta com um navegador de mentira: só o que app.js usa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as esperar } from 'node:timers/promises';

const NOMES_DAS_ETAPAS = ['plano', 'construcao', 'teste', 'revisao', 'entrega'];
const feature = (extras) => ({ id: 'f-1', titulo: 'Uma', estado: 'fila', prioridade: 0, dados: 'consulta',
  etapas: Object.fromEntries(NOMES_DAS_ETAPAS.map((nome) => [nome, 'pendente'])), aguarda: null, pedido: null,
  criada: 1, atualizada: 1, ...extras });
const quadro = (extras) => ({ agora: Date.now(), retrato: { sessoes: [] }, naoLidos: 0,
  fila: { versao: 1, features: [] }, ...extras });
const sessao = (extras) => ({ id: 's', status: 'concluido', desde: Date.now(), fazendo: null, agentes: [],
  trechos: [['w', Date.now() - 1000, Date.now()]], esperou: 0, ...extras });

function classes() {
  const ligadas = new Set();
  return { tem: (nome) => ligadas.has(nome), toggle: (nome, vale) => (vale ? ligadas.add(nome) : ligadas.delete(nome)) };
}

const vazio = () => ({ childNodes: [], children: [], firstChild: null });
let abertas = 0;

// Abre a página e devolve o que ela mostra. Cada elemento guarda o último HTML que recebeu.
async function abrir(t, { fetch = async () => ({ ok: true }) } = {}) {
  const elementos = new Map();
  const ouvintes = new Map();
  let ultimoHtml = '';
  let fluxo = null;
  const timers = [];
  const el = (id) => {
    if (!elementos.has(id)) {
      elementos.set(id, { ...vazio(), id, html: '', textContent: '', value: '', clientWidth: 800, setAttribute() {},
        addEventListener: (tipo, fazer) => ouvintes.set(`${id}:${tipo}`, fazer) });
    }
    return elementos.get(id);
  };
  const botoes = [];
  const novo = {
    document: {
      title: 'Forge',
      getElementById: el,
      body: { classList: classes() },
      head: { append() {} },
      activeElement: null,
      querySelectorAll: () => botoes,
      addEventListener: (tipo, fazer) => ouvintes.set(tipo, fazer),
      createElement: () => ({ set innerHTML(html) { ultimoHtml = html; }, content: vazio() }),
    },
    EventSource: class { constructor() { fluxo = this; } },
    addEventListener: (tipo, fazer) => ouvintes.set(tipo, fazer),
    localStorage: { getItem: () => null, setItem() {} },
    innerHeight: 800, scrollX: 0, scrollY: 0, fetch,
    setInterval: () => 0,
    setTimeout: (...args) => {
      const timer = original.setTimeout(...args);
      timers.push(timer);
      return timer;
    },
  };
  const original = Object.fromEntries(Object.keys(novo).map((nome) => [nome, globalThis[nome]]));
  Object.assign(globalThis, novo);
  t.after(() => {
    timers.forEach(clearTimeout);
    Object.assign(globalThis, original);
    for (const [nome, valor] of Object.entries(original)) if (valor === undefined) delete globalThis[nome];
  });
  abertas += 1;
  await import(`../web/app.js?tela=${abertas}`);
  const receber = (dados) => fluxo.onmessage({ data: JSON.stringify(dados) });
  // O botão de responder, como o clique o vê.
  const botao = (acao, pedido) => {
    const alvo = { dataset: { acao, id: 'f-1', pedido }, atributos: {},
      closest: () => alvo, getAttribute: (nome) => alvo.atributos[nome] ?? null,
      setAttribute: (nome, valor) => { alvo.atributos[nome] = String(valor); },
      getBoundingClientRect: () => ({ left: 0, top: 0 }) };
    botoes.push(alvo);
    return alvo;
  };
  return { receber, botao, conexao: () => el('conexao').textContent,
    demonstracao: () => el('demonstracao').textContent, corpo: document.body.classList,
    ultimo: () => ultimoHtml, titulo: () => el('titulo').textContent,
    disparar: (tipo, evento) => ouvintes.get(tipo)(evento) };
}

// O HTML da fila é o primeiro desenhado; junta tudo para procurar texto.
async function htmlDe(acao) {
  const criar = document.createElement;
  const partes = [];
  document.createElement = () => ({ set innerHTML(html) { partes.push(html); }, content: vazio() });
  await acao();
  document.createElement = criar;
  return partes.join('\n');
}

test('erro ao desenhar: a tela avisa e não diz que está conectada; volta sozinha', async (t) => {
  const tela = await abrir(t);
  tela.receber(quadro());
  assert.equal(tela.conexao(), 'Conectado');
  const html = await htmlDe(() => tela.receber(quadro({ fila: { versao: 1, features: [{ id: 'x' }] } })));
  assert.match(html, /role="alert">Não deu para mostrar o painel\. Recarregue a página/);
  assert.equal(tela.conexao(), 'Tela desatualizada');
  assert.deepEqual([tela.corpo.tem('fora'), tela.corpo.tem('ligado')], [true, false]);
  tela.receber(quadro());
  assert.equal(tela.conexao(), 'Conectado');
  assert.equal(tela.corpo.tem('fora'), false);
});

test('demonstração: a tela e o título da aba avisam; com dados de verdade, nada muda', async (t) => {
  const tela = await abrir(t);
  tela.receber(quadro());
  assert.deepEqual([tela.demonstracao(), document.title], ['', 'Forge']);
  tela.receber(quadro({ demo: true }));
  assert.deepEqual([tela.demonstracao(), document.title],
    ['Demonstração: estes dados são de mentira', 'Demonstração · Forge']);
  // O painel de verdade pode voltar no mesmo endereço, com a aba ainda aberta.
  tela.receber(quadro());
  assert.deepEqual([tela.demonstracao(), document.title], ['', 'Forge']);
});

test('demonstração: o aviso fica mesmo se o resto da tela não desenhar', async (t) => {
  const tela = await abrir(t);
  tela.receber(quadro({ demo: true, fila: { versao: 1, features: [{ id: 'x' }] } }));
  assert.equal(tela.conexao(), 'Tela desatualizada');
  assert.equal(tela.demonstracao(), 'Demonstração: estes dados são de mentira');
});

test('pedido não lido: o aviso aparece depois de 2 s, sem quadro novo, e sai quando alguém lê', async (t) => {
  const tela = await abrir(t);
  const parada = { retrato: { sessoes: [sessao()] } };
  assert.doesNotMatch(await htmlDe(() => tela.receber(quadro({ ...parada, naoLidos: 1 }))), /Mande uma mensagem/);
  assert.doesNotMatch(await htmlDe(() => esperar(1900)), /Mande uma mensagem/);
  assert.match(await htmlDe(() => esperar(900)), /Mande uma mensagem no Claude/);
  const lido = await htmlDe(() => tela.receber(quadro({ ...parada, naoLidos: 0 })));
  assert.match(lido, /primeira feature/);
  assert.doesNotMatch(lido, /Mande uma mensagem/);
});

test('pedido lido em menos de 2 s nunca mostra o aviso', async (t) => {
  const tela = await abrir(t);
  const html = await htmlDe(async () => {
    tela.receber(quadro({ naoLidos: 1 }));
    await esperar(1500);
    tela.receber(quadro({ naoLidos: 0 }));
    await esperar(1500);
  });
  assert.doesNotMatch(html, /Mande uma mensagem/);
});

test('topo conta a sessão em segundo plano com subagente ativo', async (t) => {
  const tela = await abrir(t);
  const agente = { id: 'a', pai: null, tipo: 'dev', desc: 'x', status: 'trabalhando', permissao: false, inicio: 1,
    fim: null, trabalhado: 1, fazendo: null, trechos: [['w', 1, 2]] };
  tela.receber(quadro({ retrato: { sessoes: [sessao({ status: 'segundo_plano', agentes: [agente] })] } }));
  assert.equal(tela.conexao(), '1 de 1 trabalhando');
});

test('servidor travado: o envio desiste, avisa e os botões voltam', async (t) => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  let prazo = null;
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    prazo = ms;
    return timeout(50);
  });
  const segura = setInterval(() => {}, 1000); // o prazo do sinal não segura o processo
  t.after(() => clearInterval(segura));
  // Um servidor que nunca responde.
  const tela = await abrir(t, { fetch: (url, { signal } = {}) => new Promise((_, recusar) => {
    signal?.addEventListener('abort', () => recusar(signal.reason));
  }) });
  const aprovar = tela.botao('aprovar', 'r-1');
  const esperando = quadro({ fila: { versao: 1, features: [feature({ aguarda: 'plano', pedido: 'r-1' })] } });
  tela.receber(esperando);
  await esperar(900);
  assert.equal(aprovar.atributos['aria-disabled'], 'false');
  tela.disparar('pointerdown', { target: aprovar });
  const html = await htmlDe(async () => {
    tela.disparar('click', { target: aprovar, detail: 1 });
    assert.equal(aprovar.atributos['aria-disabled'], 'true');
    await esperar(1100);
  });
  assert.match(html, /O painel não respondeu\. Confira se a mudança aparece/);
  assert.equal(aprovar.atributos['aria-disabled'], 'false');
  assert.ok(prazo >= 5000 && prazo <= 15_000, `prazo ${prazo}`);
});

test('leitor de tela: a primeira ativação vale mesmo depois de uma tecla em outro lugar', async (t) => {
  const enviados = [];
  const tela = await abrir(t, { fetch: async (url, { body }) => {
    enviados.push(JSON.parse(body));
    return { ok: true };
  } });
  const aprovar = tela.botao('aprovar', 'r-1');
  tela.receber(quadro({ fila: { versao: 1, features: [feature({ aguarda: 'plano', pedido: 'r-1' })] } }));
  await esperar(900);
  const campo = { closest: () => null };
  tela.disparar('keydown', { key: 'Enter', target: campo, repeat: false, preventDefault() {} });
  tela.disparar('keyup', { key: 'Enter', target: campo });
  await esperar(20);
  tela.disparar('click', { target: aprovar, detail: 0 });
  await esperar(20);
  assert.deepEqual(enviados, [{ acao: 'responder', id: 'f-1', resposta: 'aprovar', pedido: 'r-1' }]);
});

test('linha do tempo: o principal aparece sem subagente e fica quando os concluídos são dispensados', async (t) => {
  const tela = await abrir(t);
  const concluido = { id: 'a', pai: null, tipo: 'dev', desc: 'Tarefa', status: 'concluido', permissao: false, inicio: 1,
    fim: 2, trabalhado: 1, fazendo: null, trechos: [['w', 1, 2]] };
  assert.match(await htmlDe(() => tela.receber(quadro({ retrato: { sessoes: [sessao()] } }))),
    /class="t principal"[^]*Agente principal/);
  const cheio = quadro({ retrato: { sessoes: [sessao({ agentes: [concluido] })] } });
  assert.match(await htmlDe(() => tela.receber(cheio)), /class="t principal"[^]*class="t" data-chave="a"/);
  const limpar = { dataset: { acao: 'limpar' }, getAttribute: () => null };
  const target = { closest: (seletor) => (seletor === '[data-acao]' ? limpar : null) };
  limpar.closest = () => null;
  const html = await htmlDe(() => tela.disparar('click', { target, detail: 1 }));
  assert.match(html, /class="t principal"/);
  assert.doesNotMatch(html, /data-chave="a"/);
});

test('filtro: escolher uma feature deixa só os agentes dela; de novo, voltam todos', async (t) => {
  const tela = await abrir(t);
  const t0 = Date.now();
  const ag = (id, f) => ({ id, pai: null, tipo: 'dev', desc: `Tarefa ${id}`, feature: f, status: 'trabalhando',
    permissao: false, inicio: t0 - 1000, fim: null, trabalhado: 1000, fazendo: null, trechos: [['w', t0 - 1000, t0]] });
  const features = [feature({ id: 'f-1', titulo: 'Uma', estado: 'andamento' }), feature({ id: 'f-2', titulo: 'Outra', estado: 'andamento' })];
  const cheio = quadro({ fila: { versao: 1, features }, retrato: { sessoes: [sessao({ status: 'trabalhando', feature: 'f-1',
    features: [['f-1', t0 - 1000, t0]], agentes: [ag('a', 'f-1'), ag('b', 'f-2')] })] } });
  const todas = await htmlDe(() => tela.receber(cheio));
  assert.match(todas, /class="bolha trabalhando"/);
  assert.match(todas, /data-chave="a"[^]*data-chave="b"/);
  const botao = { dataset: { acao: 'filtrar', id: 'f-2' }, getAttribute: () => null, closest: () => null };
  const target = { closest: (seletor) => (seletor === '[data-acao]' ? botao : null) };
  const html = await htmlDe(() => tela.disparar('click', { target, detail: 1 }));
  assert.equal(tela.titulo(), 'Outra');
  assert.match(html, /class="t" data-chave="b"/);
  assert.doesNotMatch(html, /data-chave="a"|class="t principal"/);
  assert.match(await htmlDe(() => tela.disparar('click', { target, detail: 1 })), /class="t principal"[^]*data-chave="a"/);
  // Sem o que filtrar, o filtro sai sozinho.
  tela.disparar('click', { target, detail: 1 });
  tela.receber(quadro({ ...cheio, fila: { versao: 1, features: [features[0]] } }));
  assert.equal(tela.titulo(), 'Uma');
});
