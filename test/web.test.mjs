import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { desenharLinha } from '../web/linha.js';
import { desenharMapa } from '../web/mapa.js';
import { desenharFiltro, iconeDaFeature, paraFiltrar, recortar, situacaoDaFeature } from '../web/filtro.js';
import { igualar } from '../web/igualar.js';
import { concluidos, contarTrabalhando, atualizarErro, criarGuarda, desenharConcluidos, desenharFila, desenharSessoes, escolherSessao, faltaAvisar,
  featureAtual, naoLidosDesde, nomearSessoes, resumir, separarFila, soLista, vizinha,
  visiveis } from '../web/app.js';

const agora = 1_800_000_000_000;
const MIN = 60_000;
const MALDADE = '<img src=x onerror=alert(1)>"\'';

const agente = (id, extras = {}) => ({ id, pai: null, tipo: 'dev', desc: `Tarefa ${id}`, status: 'trabalhando',
  inicio: agora - 10 * MIN, fim: null, trabalhado: 10 * MIN, fazendo: 'Lendo a.js',
  trechos: [['w', agora - 10 * MIN, agora]], ...extras });
const pronto = (id, fim, extras = {}) => agente(id, { status: 'concluido', fim, fazendo: null,
  trechos: [['w', agora - 10 * MIN, fim]], ...extras });
const sessao = (extras = {}) => ({ id: 's1', status: 'trabalhando', desde: agora - MIN, fazendo: null,
  trechos: [['w', agora - 10 * MIN, agora]], esperou: 0, agentes: [], ...extras });
const feature = (id, extras = {}) => ({ id, titulo: `Feature ${id}`, estado: 'fila', prioridade: 0, dados: null,
  etapas: { plano: 'pendente', construcao: 'pendente', teste: 'pendente', revisao: 'pendente', entrega: 'pendente' },
  aguarda: null, criada: 1, atualizada: 1, ...extras });
function featureCom(n) {
  const f = feature('f', { estado: 'andamento' });
  Object.keys(f.etapas).slice(0, n).forEach((nome) => { f.etapas[nome] = 'concluida'; });
  return f;
}
const mapa = (extras) => desenharMapa({ sessao: sessao(), feature: null, largura: 800, altura: 600, ...extras });
const comAgentes = (...agentes) => sessao({ agentes });
// Centro de cada nó, na ordem em que aparece.
const nos = (svg) => [...svg.matchAll(/class="no[^"]*"[^>]*transform="translate\(([-\d.]+) ([-\d.]+)\)"/g)]
  .map(([, x, y]) => [Number(x), Number(y)]);
const centro = (svg) => svg.match(/class="centro[^"]*"[^>]*transform="translate\(([-\d.]+) ([-\d.]+)\)"/)
  .slice(1).map(Number);
const entre = ([a, b], [c, d]) => Math.hypot(a - c, b - d);

// ---------- mapa

test('mapa: texto de fora nunca vira HTML', () => {
  const a = agente(MALDADE, { desc: MALDADE, tipo: MALDADE, fazendo: MALDADE });
  for (const largura of [800, 380]) {
    const svg = mapa({ sessao: comAgentes(a), largura });
    assert.equal(svg.includes('<img'), false);
    assert.equal(svg.includes('"\''), false);
  }
});

test('mapa: o grafo é circular', () => {
  const svg = mapa({ sessao: comAgentes(...['a', 'b', 'c', 'd', 'e', 'f'].map((id) => agente(id))),
    largura: 1200 });
  const distancias = nos(svg).map((no) => entre(no, centro(svg)));
  assert.equal(distancias.length, 6);
  assert.ok(Math.max(...distancias) - Math.min(...distancias) <= 1);
  assert.doesNotMatch(svg, /<ellipse/);
});

test('mapa: o centro mostra as etapas da feature', () => {
  const svg = mapa({ feature: featureCom(3) });
  assert.match(svg, />3 de 5</);
  assert.match(svg, />etapas</);
});

test('mapa: sem feature, o centro mostra a situação', () => {
  const centros = { trabalhando: 'Ativo', segundo_plano: 'Ativo', esperando: 'Responder',
    concluido: 'Ocioso', ocioso: 'Ocioso' };
  for (const [status, texto] of Object.entries(centros)) {
    assert.match(mapa({ sessao: sessao({ status }) }), new RegExp(`>${texto}<`));
  }
  assert.match(mapa({ sessao: null }), />Ocioso</);
});

test('mapa: muitos agentes não se sobrepõem', () => {
  const muitos = Array.from({ length: 30 }, (_, i) => agente(`a${i}`));
  const svg = mapa({ sessao: comAgentes(...muitos), largura: 830 });
  const pontos = nos(svg);
  assert.equal(pontos.length, 30);
  const raio = Number(svg.match(/class="fundo" r="([\d.]+)"/)[1]);
  pontos.forEach((a, i) => pontos.slice(i + 1).forEach((b) => assert.ok(entre(a, b) > raio * 2)));
});

// Caixa aproximada de cada nome, com 6,5 px por letra.
function nomesNaTela(svg) {
  return svg.split('<g class="no ').slice(1).flatMap((no) => {
    const [, x, y] = no.match(/translate\(([-\d.]+) ([-\d.]+)\)/).map(Number);
    return [...no.matchAll(/<text class="(?:q )?(ini|meio|fim)" x="([-\d.]+)" y="([-\d.]+)">([^<]*)/g)]
      .map(([, lado, dx, dy, texto]) => {
        const w = texto.length * 6.5;
        const esquerda = x + Number(dx) - { ini: 0, meio: w / 2, fim: w }[lado];
        return { texto, x1: esquerda, x2: esquerda + w, y1: y + Number(dy) - 10, y2: y + Number(dy) + 2 };
      });
  });
}
const seTocam = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
const cobre = ({ x1, x2, y1, y2 }, [x, y], raio) =>
  Math.hypot(x - Math.min(Math.max(x, x1), x2), y - Math.min(Math.max(y, y1), y2)) < raio;

const TRES_NIVEIS = [['r', null, 'Conduzir a entrega'], ['f0', 'r', 'Modelar a base'], ['f1', 'r', 'Criar a tela'],
  ['f2', 'r', 'Escrever testes'], ['f3', 'r', 'Revisar textos'], ['f4', 'r', 'Conferir segurança'],
  ['g0', 'f0', 'Migrar dados'], ['g1', 'f1', 'Botão de filtro'], ['g2', 'f1', 'Lista de reservas']]
  .map(([id, pai, desc]) => agente(id, { pai, desc, fazendo: 'Chamando agente' }));

test('mapa: com três níveis, nenhum nome cobre outro nome ou nó', () => {
  for (const agentes of [TRES_NIVEIS, [...TRES_NIVEIS, agente('x')]]) {
    const svg = mapa({ sessao: comAgentes(...agentes), largura: 832, altura: 578 });
    const nomes = nomesNaTela(svg);
    assert.equal(nomes.length, agentes.length * 2);
    nomes.forEach((a, i) => {
      nomes.slice(i + 1).forEach((b) => assert.ok(!seTocam(a, b), `${a.texto} x ${b.texto}`));
      nos(svg).forEach((no) => assert.ok(!cobre(a, no, 12), `${a.texto} em cima de um nó`));
    });
  }
});

test('mapa: nenhuma ligação passa por cima do centro', () => {
  const svg = mapa({ sessao: comAgentes(...TRES_NIVEIS, agente('x')), largura: 832, altura: 578 });
  const c = centro(svg);
  const curvas = [...svg.matchAll(/<animateMotion[^>]*path="M([-\d.]+) ([-\d.]+)Q([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+)"/g)];
  assert.equal(curvas.length, 10);
  for (const [, ...v] of curvas) {
    const [ax, ay, qx, qy, bx, by] = v.map(Number);
    for (let t = 0; t <= 1; t += 0.05) {
      const ponto = [ax, ay].map((a, i) => (1 - t) ** 2 * a + 2 * t * (1 - t) * [qx, qy][i] + t * t * [bx, by][i]);
      assert.ok(entre(ponto, c) > 64);
    }
  }
});

test('mapa: concluídos antigos saem quando não cabem; ativos e seus pais ficam', () => {
  const antigos = Array.from({ length: 40 }, (_, i) => pronto(`p${i}`, agora - (i + 1) * 1000));
  const pai = pronto('pai', agora - 9 * MIN, { desc: 'O pai' });
  const svg = mapa({ sessao: comAgentes(...antigos, pai, agente('filho', { pai: 'pai', desc: 'O filho' })) });
  assert.ok(nos(svg).length < 25);
  assert.match(svg, />O pai</);
  assert.match(svg, />O filho</);
  assert.match(svg, />Tarefa p0</);
  assert.doesNotMatch(svg, />Tarefa p39</);
});

test('mapa: pai desconhecido ou em ciclo não derruba o desenho', () => {
  const svg = mapa({ sessao: comAgentes(agente('a', { pai: 'b' }), agente('b', { pai: 'a' }),
    agente('c', { pai: 'nenhum' })) });
  assert.equal(nos(svg).length, 3);
  assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
});

test('mapa: nenhum style embutido, que o CSP bloqueia', () => {
  const agentes = [agente('a'), agente('b', { pai: 'a' }), pronto('c', agora)];
  assert.doesNotMatch(mapa({ sessao: comAgentes(...agentes) }) + desenharLinha({ agentes, agora }), /style=/);
});

// ---------- linha do tempo

const comTrecho = (k) => agente('a', { trechos: [['w', agora - 9 * MIN, agora - 5 * MIN],
  [k, agora - 5 * MIN, agora]] });

test('linha: trecho e legenda de permissão', () => {
  const html = desenharLinha({ agentes: [comTrecho('v')], agora });
  assert.match(html, /<rect class="v"/);
  assert.match(html, /<title>Pediu permissão/);
  assert.match(html, /class="v">Esperando você</);
  assert.doesNotMatch(html, /Esperando permissão/);
});

test('linha: os mesmos agentes do mapa, e diz quantos ficaram de fora', () => {
  const muitos = Array.from({ length: 60 }, (_, i) => pronto(`p${i}`, agora - (i + 1) * 1000));
  const html = desenharLinha({ agentes: [...muitos, agente('vivo')], agora });
  const naLinha = [...html.matchAll(/data-chave="([^"]+)"/g)].map((m) => m[1]);
  const noMapa = [...mapa({ sessao: comAgentes(...muitos, agente('vivo')) }).matchAll(/data-chave="n:([^"]+)"/g)].map((m) => m[1]);
  assert.equal(naLinha.length, 18);
  assert.deepEqual(naLinha, noMapa);
  assert.match(html, /<p class="vazio">Mais 43<\/p>/);
  assert.doesNotMatch(desenharLinha({ agentes: [agente('a')], agora }), /Mais/);
});

test('permissão e pergunta têm textos diferentes, as duas em vermelho', () => {
  for (const [permissao, texto, outro] of [[true, 'Pediu permissão', 'Esperando você'],
    [false, 'Esperando você', 'Pediu permissão']]) {
    const s = sessao({ status: 'esperando', permissao });
    const cartao = desenharSessoes({ sessoes: [s], atual: 's1', mostrarOciosos: false });
    assert.match(cartao, new RegExp(`sessao esperando[^>]*title="${texto}"[^]*<small>${texto}<`));
    assert.equal(resumir(s, null), texto);
    const svg = mapa({ sessao: comAgentes(agente('a', { status: 'esperando', permissao })) });
    assert.match(svg, new RegExp(`class="no esperando"[^]*>${texto}<`));
    assert.match(svg, new RegExp(texto.toLowerCase()));
    assert.doesNotMatch(cartao + svg, new RegExp(outro, 'i'));
  }
});

test('topo: sessão em segundo plano com subagente ativo conta como trabalhando', () => {
  const s = (status, ...agentes) => sessao({ status, agentes });
  assert.equal(contarTrabalhando([s('trabalhando'), s('segundo_plano', pronto('p', agora), agente('a')),
    s('segundo_plano', pronto('p', agora)), s('segundo_plano'), s('esperando', agente('a')), s('concluido')]), 2);
});

test('linha: texto de fora nunca vira HTML', () => {
  const html = desenharLinha({ agentes: [agente('a', { desc: MALDADE })], agora });
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('"\''), false);
});

test('linha: sem percentual em texto', () => {
  const tudo = mapa({ sessao: comAgentes(comTrecho('e')), feature: featureCom(2) })
    + desenharLinha({ agentes: [comTrecho('e')], agora });
  assert.doesNotMatch(tudo, /\d+ ?%\s*</);
});

test('linha: o tempo em que ninguém trabalhou é encurtado', () => {
  const html = desenharLinha({ agora, agentes: [
    pronto('a', agora - 10 * H + 5 * MIN, { inicio: agora - 10 * H,
      trechos: [['w', agora - 10 * H, agora - 10 * H + 5 * MIN]] }),
    agente('b', { inicio: agora - 5 * MIN, trechos: [['w', agora - 5 * MIN, agora]] }),
  ] });
  assert.equal(larguras(html, 'w').length, 2);
  larguras(html, 'w').forEach((l) => assert.ok(l > 45, `largura ${l}`));
  assert.match(html, /class="corte"/);
});

test('linha: sem agentes, aviso curto', () => {
  assert.match(desenharLinha({ agentes: [], agora }), /Nenhum subagente/);
});

const H = 60 * MIN;
// Trechos seguidos que terminam em `agora`: [tipo, duração, permissão].
function seguidos(...partes) {
  let t = agora - partes.reduce((soma, [, ms]) => soma + ms, 0);
  return partes.map(([k, ms, ...resto]) => [k, t, t += ms, ...resto]);
}
const doPrincipal = (...partes) => {
  const trechos = seguidos(...partes);
  return { id: 's1', nome: 'Agente principal', trechos,
    esperou: trechos.reduce((soma, [k, de, ate]) => (k === 'v' ? soma + ate - de : soma), 0) };
};
const retangulos = (html) => [...html.matchAll(/<rect class="([a-z]+)" x="([\d.]+)%" width="([\d.]+)%"/g)]
  .map(([, k, x, largura]) => ({ k, x: Number(x), largura: Number(largura) }));
const larguras = (html, k) => retangulos(html).filter((r) => r.k === k).map((r) => r.largura);

test('principal: é a primeira faixa, mesmo sem subagente', () => {
  const principal = doPrincipal(['w', 5 * MIN], ['v', 12 * MIN + 30_000]);
  const so = desenharLinha({ principal, agentes: [], agora });
  assert.match(so, /class="t principal" data-chave="s:s1"/);
  assert.match(so, /Agente principal/);
  assert.match(so, /Nenhum subagente ainda/);
  assert.match(so, />esperou você 12:30</);
  assert.match(so, /aria-label="Trabalhou 05:00, esperou você 12:30"/);
  const html = desenharLinha({ principal, agentes: [agente('a')], agora });
  assert.deepEqual([...html.matchAll(/data-chave="([^"]+)"/g)].map((m) => m[1]), ['s:s1', 'a']);
  assert.doesNotMatch(html, /Nenhum subagente/);
});

test('principal: sem espera, não diz que esperou', () => {
  const html = desenharLinha({ principal: doPrincipal(['w', 5 * MIN]), agentes: [], agora });
  assert.doesNotMatch(html, /esperou você/);
});

test('principal: a dica separa pergunta de permissão', () => {
  const html = desenharLinha({ agentes: [], agora,
    principal: doPrincipal(['w', MIN], ['v', 2 * MIN], ['w', MIN], ['v', 3 * MIN, true]) });
  assert.match(html, /<title>Esperando você 02:00/);
  assert.match(html, /<title>Pediu permissão 03:00/);
});

test('principal: não conta no limite de agentes', () => {
  const muitos = Array.from({ length: 60 }, (_, i) => pronto(`p${i}`, agora - (i + 1) * 1000));
  const html = desenharLinha({ principal: doPrincipal(['w', 10 * MIN]), agentes: [...muitos, agente('vivo')], agora });
  assert.equal([...html.matchAll(/data-chave=/g)].length, 19);
  assert.match(html, /Mais 43</);
});

test('principal: texto de fora nunca vira HTML', () => {
  const html = desenharLinha({ principal: { ...doPrincipal(['w', MIN]), id: MALDADE, nome: MALDADE }, agentes: [], agora });
  assert.equal(html.includes('<img') || html.includes('"\''), false);
});

test('escala: espera de 3 h é encurtada, com marca e a duração verdadeira', () => {
  const html = desenharLinha({ agentes: [], agora, principal: doPrincipal(['w', 10 * MIN], ['v', 3 * H], ['w', 10 * MIN]) });
  const [espera] = larguras(html, 'v');
  assert.ok(espera >= 5 && espera <= 25, `espera ${espera}`);
  larguras(html, 'w').forEach((l) => assert.ok(l > 35, `trabalho ${l}`));
  assert.match(html, /<title>Esperando você 3h00, [^<]*encurtad/);
  assert.match(html, /class="quebra"/);
  assert.doesNotMatch(html, /class="corte"/);
});

test('escala: espera curta tem largura mínima e não leva marca', () => {
  const html = desenharLinha({ agentes: [], agora, principal: doPrincipal(['w', 3 * H], ['v', 5000], ['w', 3 * H]) });
  assert.ok(larguras(html, 'v')[0] >= 0.7, `espera ${larguras(html, 'v')[0]}`);
  assert.doesNotMatch(html, /class="quebra"|encurtad/);
});

test('escala: a espera curta aparece mesmo com subagente trabalhando', () => {
  const principal = doPrincipal(['w', 3 * H], ['v', 5000], ['w', 3 * H]);
  const html = desenharLinha({ principal, agora,
    agentes: [agente('a', { inicio: agora - 6 * H, trechos: [['w', agora - 6 * H, agora]] })] });
  assert.ok(larguras(html, 'v')[0] >= 0.7);
});

test('escala: espera proporcional quando é curta perto do trabalho', () => {
  const html = desenharLinha({ agentes: [], agora, principal: doPrincipal(['w', 45 * MIN], ['v', 5 * MIN], ['w', 50 * MIN]) });
  assert.ok(Math.abs(larguras(html, 'v')[0] - 5) < 0.1);
});

test('escala: com subagente trabalhando durante a espera, o tempo não encolhe', () => {
  const html = desenharLinha({ agora, principal: doPrincipal(['w', 10 * MIN], ['v', 3 * H]),
    agentes: [agente('a', { inicio: agora - 3 * H, trechos: [['w', agora - 3 * H, agora]] })] });
  assert.ok(larguras(html, 'v')[0] > 90);
  assert.doesNotMatch(html, /class="quebra"/);
});

test('escala: muitas esperas não esmagam o trabalho', () => {
  for (const [vezes, espera] of [[40, H], [300, 5000]]) {
    const partes = Array.from({ length: vezes }, () => [['w', 2 * MIN], ['v', espera]]).flat();
    const html = desenharLinha({ agentes: [], agora, principal: doPrincipal(...partes) });
    const trabalho = larguras(html, 'w').reduce((a, b) => a + b, 0);
    assert.ok(trabalho > 55, `${vezes}: ${trabalho}`);
    assert.ok(Math.min(...larguras(html, 'v')) > 0.05);
  }
});

test('escala: só o tempo em que ninguém trabalha nem espera leva a trama', () => {
  const html = desenharLinha({ agentes: [], agora,
    principal: doPrincipal(['w', 10 * MIN], ['v', 2 * H], ['p', 5 * H], ['w', 10 * MIN]) });
  assert.match(html, /Ninguém trabalhou por 5h00/);
  assert.ok(larguras(html, 'p')[0] < 2);
  assert.ok(larguras(html, 'v')[0] > 5);
});

test('escala: segundo plano por horas também é encurtado', () => {
  const html = desenharLinha({ agentes: [], agora, principal: doPrincipal(['w', 10 * MIN], ['e', 8 * H]) });
  assert.ok(larguras(html, 'w')[0] > 70);
  assert.match(html, /<title>Esperando subagente ou tarefa em segundo plano 8h00/);
});

test('escala: sessão que acabou de começar não gera número inválido', () => {
  for (const partes of [[['w', 0]], [['v', 0]], [['v', H]], [['p', H]]]) {
    const html = desenharLinha({ agentes: [], agora, principal: doPrincipal(...partes) });
    assert.doesNotMatch(html, /NaN|Infinity|undefined|"-/);
    retangulos(html).forEach(({ x, largura }) => assert.ok(x + largura <= 100.02, `${x}+${largura}`));
  }
});

// ---------- regras da tela

const F1 = { id: 'f-1', titulo: 'Relatório <b>' };
const F2 = { id: 'f-2', titulo: 'Chegadas' };
const nomes = (...args) => nomearSessoes(...args).map((s) => s.nome);

test('nome do agente principal: a feature mais recente, e quantas mais ele tratou', () => {
  const tratou = (id, ...ids) => sessao({ id, features: ids.map((feature, i) => [feature, i, i + 1]) });
  const duas = [tratou('s1', 'f-1', 'f-2', 'f-1'), tratou('s2', 'f-2')];
  assert.deepEqual(nomes(duas, [F1, F2]), ['Relatório <b> +1', 'Chegadas']);
  assert.equal(nomearSessoes(duas, [F1, F2])[0].dica, 'Agente principal\nRelatório <b>\nChegadas');
  assert.deepEqual(nomes(duas, [F1, F2], F2), ['Chegadas (1)', 'Chegadas (2)']);
  // de uma feature que não está na fila, só se sabe o id
  assert.deepEqual(nomes([tratou('s1', 'f-9')], [F1]), ['Agente principal']);
});

test('nome do agente principal: sem feature, numera só quando há mais de um', () => {
  assert.deepEqual(nomes([sessao()], []), ['Agente principal']);
  assert.deepEqual(nomes([sessao(), sessao({ id: 's2' })], []), ['Agente principal (1)', 'Agente principal (2)']);
});

test('nome do agente principal: o título entra como texto no cartão e na linha', () => {
  const [s] = nomearSessoes([sessao({ features: [['f-1', 1, 2]] })], [F1]);
  for (const html of [desenharSessoes({ sessoes: [s], atual: 's1', mostrarOciosos: false }),
    desenharLinha({ principal: s, agentes: [], agora })]) {
    assert.match(html, /Relatório &#60;b&#62;/);
    assert.doesNotMatch(html, /Relatório <b>/);
  }
});

test('sessão: a escolhida pelo gestor fica; senão, quem espera resposta e depois quem trabalha', () => {
  const s = (id, status, desde = 1) => sessao({ id, status, desde });
  const todas = [s('a', 'ocioso'), s('b', 'trabalhando'), s('c', 'esperando')];
  assert.equal(escolherSessao(todas, { escolhida: 'a', atual: null }).id, 'a');
  assert.equal(escolherSessao(todas, { escolhida: null, atual: null }).id, 'c');
  // não pula de uma para outra enquanto a atual segue ativa
  assert.equal(escolherSessao(todas, { escolhida: null, atual: 'b' }).id, 'b');
  assert.equal(escolherSessao([s('a', 'concluido'), s('b', 'trabalhando')],
    { escolhida: null, atual: 'a' }).id, 'b');
  assert.equal(escolherSessao([s('a', 'ocioso')], { escolhida: null, atual: 'a' }), null);
});

test('sessões: ociosas ocultas, com botão para mostrar', () => {
  const sessoes = nomearSessoes([sessao(), sessao({ id: 's2', status: 'ocioso' })], []);
  const fechada = desenharSessoes({ sessoes, atual: 's1', mostrarOciosos: false });
  assert.doesNotMatch(fechada, /Agente principal \(2\)/);
  assert.match(fechada, /Ociosos 1/);
  assert.match(desenharSessoes({ sessoes, atual: 's1', mostrarOciosos: true }), /Agente principal \(2\)/);
});

test('fila: iniciadas primeiro, depois por prioridade; prontas fora', () => {
  const f = [
    feature('c', { prioridade: 2 }), feature('a', { prioridade: 0 }),
    feature('b', { prioridade: 1, aguarda: 'plano' }),
    feature('d', { prioridade: 3, estado: 'andamento' }),
    feature('e', { prioridade: 4, estado: 'pronta' }),
  ];
  const { iniciadas, paradas } = separarFila(f);
  assert.deepEqual(iniciadas.map((x) => x.id), ['b', 'd']);
  assert.deepEqual(paradas.map((x) => x.id), ['a', 'c']);
  // a posição conta também a iniciada que ainda está na fila
  assert.equal(vizinha(f, 'c', -1), 0);
  assert.equal(vizinha(f, 'a', 1), 2);
  assert.equal(vizinha(f, 'a', -1), null);
  assert.equal(vizinha(f, 'c', 1), null);
});

test('feature atual: a em andamento; senão a que já começou', () => {
  const nova = feature('a');
  const plano = feature('b', { aguarda: 'plano' });
  const andamento = feature('c', { estado: 'andamento', prioridade: 5 });
  assert.equal(featureAtual([nova, plano, andamento]).id, 'c');
  assert.equal(featureAtual([nova, plano]).id, 'b');
  assert.equal(featureAtual([nova, feature('d', { estado: 'pronta' })]), null);
  assert.equal(featureAtual([]), null);
});

test('resumo: com feature aberta, nunca diz "Concluído"', () => {
  const parada = sessao({ status: 'concluido' });
  assert.equal(resumir(parada, null), 'Concluído');
  assert.equal(resumir(parada, featureCom(2)), 'Nenhum agente trabalhando');
  assert.equal(resumir(parada, feature('a', { aguarda: 'entrega' })), 'Entrega para aprovar');
  assert.equal(resumir(sessao({ fazendo: 'Lendo a.js', agentes: [agente('a')] }), featureCom(2)),
    'Lendo a.js · 1 subagente ativo');
});

const fila = (features, extras = {}) => desenharFila({ features, erroFila: null, erro: null,
  avisar: false, trabalhando: false, ...extras });

test('fila: quem aguarda tem os botões, o tipo de acesso e as etapas', () => {
  const html = fila([feature('a', { aguarda: 'plano', dados: 'altera' })]);
  assert.match(html, /Aprovar/);
  assert.match(html, /Ajustar/);
  assert.match(html, /Altera dados/);
  assert.match(html, /0 de 5 etapas/);
  assert.match(fila([feature('a', { dados: 'consulta' })]), /Só consulta/);
  assert.doesNotMatch(fila([feature('a')]), /Aprovar|consulta|dados/);
});

test('fila: título e mensagem de erro escapados; o erro sai no cartão certo', () => {
  const html = fila([feature('a', { titulo: MALDADE, aguarda: 'plano' }), feature('b')],
    { erro: { alvo: 'a', texto: MALDADE } });
  assert.equal(html.includes('<img'), false);
  assert.equal(html.match(/role="alert"/g).length, 1);
  assert.ok(html.indexOf('role="alert"') < html.indexOf('Feature b'));
});

test('fila: vazia convida, com problema avisa', () => {
  assert.match(fila([]), /primeira feature/);
  assert.match(fila([], { erroFila: 'FILA_INVALIDA' }), /danificado.*Desfaça a última mudança em forge\/fila\.json ou renomeie/);
  assert.match(fila([], { erroFila: 'LINK_RECUSADO' }), /link na pasta forge/);
  assert.match(fila([], { erroFila: 'PASTA_DO_GIT' }), /formato interno do Git/);
  assert.match(fila([], { erroFila: 'DISCO_INDISPONIVEL' }), /ler a fila/);
});

test('aviso para mandar mensagem: há pedido não lido há mais de 2 s e ninguém trabalhando', () => {
  const parada = sessao({ status: 'concluido' });
  assert.equal(naoLidosDesde(null, 0, 100), null);
  assert.equal(naoLidosDesde(null, 2, 100), 100);
  assert.equal(naoLidosDesde(100, 3, 200), 100); // conta desde o primeiro
  assert.equal(naoLidosDesde(100, 0, 200), null); // lido
  for (const semSaber of [null, undefined]) assert.equal(naoLidosDesde(100, semSaber, 200), 100);

  assert.equal(faltaAvisar(null, 9000, [parada]), false);
  assert.equal(faltaAvisar(0, 2000, [parada]), false); // o Monitor ainda pode ler
  assert.equal(faltaAvisar(0, 3000, [parada]), true);
  assert.equal(faltaAvisar(0, 3000, []), true);
  assert.equal(faltaAvisar(0, 3000, [parada, sessao()]), false);
  // o trabalho de outra sessão só adia o aviso: o pedido continua sem leitura
  assert.equal(faltaAvisar(0, 9000, [parada]), true);
  for (const status of ['esperando', 'segundo_plano', 'ocioso']) {
    assert.equal(faltaAvisar(0, 3000, [sessao({ status })]), true, status);
  }
});

// ---------- respostas do gestor

function guardaDeTeste() {
  const relogio = { t: 0 };
  const guarda = criarGuarda(() => relogio.t);
  // Botões já parados na tela e fora do bloqueio.
  guarda.observar(new Map([['aprovar A', [0, 0]], ['aprovar B', [0, 100]]]));
  relogio.t = 5000;
  const clicar = (botao, extras) => {
    guarda.comecar(botao, 'ponteiro');
    return guarda.aceitar(botao, { detalhe: 1, ...extras });
  };
  return { relogio, guarda, clicar };
}

test('resposta: clique normal vale; o segundo de um duplo clique, nunca', () => {
  const { clicar } = guardaDeTeste();
  assert.equal(clicar('aprovar A'), true);
  assert.equal(clicar('aprovar A', { detalhe: 2 }), false);
});

test('resposta: cartão que aparece ou muda de lugar fica um instante sem efeito', () => {
  const { relogio, guarda, clicar } = guardaDeTeste();
  guarda.observar(new Map([['aprovar B', [0, 0]], ['aprovar C', [0, 100]]]));
  assert.equal(clicar('aprovar B'), false);
  assert.equal(clicar('aprovar C'), false);
  relogio.t += 220;
  assert.equal(clicar('aprovar B'), false);
  relogio.t += 1000;
  guarda.observar(new Map([['aprovar B', [0, 0]], ['aprovar C', [0, 100]]]));
  assert.equal(clicar('aprovar B'), true);
});

test('resposta: enquanto uma é enviada, e logo depois, nenhuma outra vale', () => {
  const { relogio, guarda, clicar } = guardaDeTeste();
  guarda.enviar();
  relogio.t += 60_000;
  assert.equal(clicar('aprovar B'), false);
  guarda.enviado();
  assert.equal(clicar('aprovar B'), false);
  relogio.t += 1000;
  assert.equal(clicar('aprovar B'), true);
});

test('resposta: só vale o clique que começou no mesmo botão e fora do bloqueio', () => {
  const { relogio, guarda } = guardaDeTeste();
  const soltar = (botao) => guarda.aceitar(botao, { detalhe: 1 });
  guarda.comecar('aprovar A', 'ponteiro');
  assert.equal(soltar('aprovar B'), false);
  guarda.comecar(null, 'ponteiro');
  assert.equal(soltar('aprovar A'), false);
  // cada começo serve para um clique só
  assert.equal(soltar('aprovar A'), false);
  // apertou durante o bloqueio e soltou depois
  guarda.observar(new Map([['aprovar A', [0, 50]]]));
  guarda.comecar('aprovar A', 'ponteiro');
  relogio.t += 1000;
  assert.equal(soltar('aprovar A'), false);
});

test('resposta: teclado e leitor de tela', () => {
  const { guarda } = guardaDeTeste();
  guarda.comecar('aprovar A', 'tecla');
  assert.equal(guarda.aceitar('aprovar B', { detalhe: 0 }), false);
  guarda.comecar('aprovar A', 'tecla');
  assert.equal(guarda.aceitar('aprovar A', { detalhe: 0 }), true);
  // uma tecla apertada fora dos botões, já solta, não gasta a primeira vez do leitor de tela
  guarda.comecar(null, 'tecla');
  guarda.soltarTecla();
  assert.equal(guarda.aceitar('aprovar A', { detalhe: 0 }), true);
  // soltar a tecla não libera um clique que começou com o ponteiro em outro lugar
  guarda.comecar(null, 'ponteiro');
  guarda.soltarTecla();
  assert.equal(guarda.aceitar('aprovar A', { detalhe: 1 }), false);
  // o leitor de tela aciona o botão sem tecla nem ponteiro
  assert.equal(guarda.aceitar('aprovar A', { detalhe: 0 }), true);
});

const botoesCom = (html) => [...html.matchAll(/<button[^>]*data-acao="[^>]*>/g)].map(([b]) => b);
const atributo = (tag, nome) => tag.match(new RegExp(`${nome}="([^"]*)"`))?.[1];

test('todo botão com ação tem chave própria, que muda com o que está sendo pedido', () => {
  const f = (extras) => fila([feature('a', extras), feature('b'), feature('c')]);
  const tudo = f({ aguarda: 'plano' })
    + desenharSessoes({ sessoes: [sessao(), sessao({ id: 's2', status: 'ocioso' })], atual: 's1', mostrarOciosos: true })
    + desenharConcluidos(concluidos([], [pronto('x', 1), pronto('y', 2), pronto('z', 3)]), new Set(['a:x:1']));
  const chaves = botoesCom(tudo).map((b) => atributo(b, 'data-chave'));
  assert.ok(chaves.length > 10);
  assert.ok(chaves.every(Boolean));
  assert.equal(new Set(chaves).size, chaves.length);
  const aprovar = (extras) => botoesCom(f(extras)).find((b) => b.includes('data-acao="aprovar"'));
  const plano = aprovar({ aguarda: 'plano', pedido: 'r-1' });
  const entrega = aprovar({ aguarda: 'entrega', pedido: 'r-2' });
  assert.notEqual(atributo(plano, 'data-chave'), atributo(entrega, 'data-chave'));
  // o mesmo pedido refeito é outro botão; mudar outra coisa na feature não troca o botão
  assert.notEqual(atributo(plano, 'data-chave'), atributo(aprovar({ aguarda: 'plano', pedido: 'r-3' }), 'data-chave'));
  assert.equal(aprovar({ aguarda: 'plano', pedido: 'r-1', atualizada: 2 }), plano);
  // a resposta leva o pedido que está na tela
  assert.equal(atributo(plano, 'data-pedido'), 'r-1');
});

test('erro na feature sai quando ela muda', () => {
  const erro = { alvo: 'a', texto: 'x', versao: 1 };
  assert.equal(atualizarErro(null, []), null);
  assert.equal(atualizarErro(erro, [feature('a')]), erro);
  assert.equal(atualizarErro(erro, [feature('a', { atualizada: 2 })]), null);
  const aoCriar = { alvo: 'criar', texto: 'x', versao: undefined };
  assert.equal(atualizarErro(aoCriar, [feature('a')]), aoCriar);
});

test('aviso de pedido mudado espera o pedido novo aparecer e sai quando ele muda', () => {
  const com = (pedido, atualizada) => [feature('a', { aguarda: pedido && 'plano', pedido, atualizada })];
  let erro = { alvo: 'a', texto: 'mudou', versao: 1, recusado: 'r-1' };
  erro = atualizarErro(erro, com('r-1', 1)); // o quadro novo ainda não chegou
  assert.equal(erro.texto, 'mudou');
  erro = atualizarErro(erro, com('r-2', 2));
  assert.equal(erro.texto, 'mudou');
  erro = atualizarErro(erro, com('r-2', 3)); // só uma etapa andou
  assert.equal(erro.texto, 'mudou');
  assert.equal(atualizarErro(erro, com('r-3', 4)), null);
  assert.equal(atualizarErro(erro, com(null, 4)), null);
});

test('feature em andamento: estado em texto; só a única ganha a marca de trabalhando', () => {
  const emAndamento = (id) => feature(id, { estado: 'andamento' });
  const uma = fila([emAndamento('a')], { trabalhando: true });
  assert.match(uma, /class="cartao trabalhando"/);
  assert.match(uma, />Trabalhando</);
  for (const html of [fila([emAndamento('a')]), fila([emAndamento('a'), emAndamento('b')], { trabalhando: true })]) {
    assert.doesNotMatch(html, /cartao trabalhando/);
    assert.match(html, />Em andamento</);
  }
  assert.match(fila([emAndamento('a'), feature('b', { aguarda: 'plano' })], { trabalhando: true }), /cartao trabalhando/);
});

test('lista guardada estragada vale como vazia', () => {
  for (const ruim of [null, 5, 'abc', {}, true]) assert.deepEqual(soLista(ruim), []);
  assert.deepEqual(soLista(['a']), ['a']);
});

// ---------- igualar

// O mínimo do DOM que igualar usa; conta quantas vezes cada elemento entra na página.
class No {
  constructor(tag, atributos = {}, filhos = []) {
    Object.assign(this, { nodeName: tag, nodeType: 1, mapa: new Map(Object.entries(atributos)), pai: null, entradas: 0 });
    this.childNodes = [];
    filhos.forEach((f) => this.insertBefore(typeof f === 'string' ? texto(f) : f, null));
  }

  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { return this.pai.childNodes[this.pai.childNodes.indexOf(this) + 1] ?? null; }
  get attributes() { return [...this.mapa].map(([name, value]) => ({ name, value })); }
  get dataset() { return this.nodeType === 1 ? { chave: this.mapa.get('data-chave') } : undefined; }
  hasAttribute(nome) { return this.mapa.has(nome); }
  getAttribute(nome) { return this.mapa.get(nome) ?? null; }
  setAttribute(nome, valor) { this.mapa.set(nome, valor); }
  removeAttribute(nome) { this.mapa.delete(nome); }
  remove() {
    this.pai?.childNodes.splice(this.pai.childNodes.indexOf(this), 1);
    this.pai = null;
  }

  insertBefore(no, antes) {
    no.remove();
    this.childNodes.splice(antes ? this.childNodes.indexOf(antes) : this.childNodes.length, 0, no);
    no.pai = this;
    no.entradas += 1;
  }

  toString() {
    if (this.nodeType === 3) return this.data;
    return `<${this.nodeName}${this.attributes.map((a) => ` ${a.name}=${a.value}`).join('')}>${this.childNodes.join('')}</>`;
  }
}
const texto = (data) => Object.assign(new No('#text'), { nodeType: 3, data });
const item = (chave, ...filhos) => new No('LI', { 'data-chave': chave }, filhos);
const lista = (...filhos) => new No('UL', {}, filhos);

test('igualar: aproveita o elemento e muda só atributos e texto', () => {
  const p = new No('P', { class: 'a', title: 'x' }, ['um']);
  const velho = lista(p);
  igualar(velho, lista(new No('P', { class: 'b', id: 'y' }, ['dois'])));
  assert.equal(String(velho), '<UL><P class=b id=y>dois</></>');
  assert.equal(velho.firstChild, p);
});

test('igualar: chave segue o elemento ao reordenar; chave diferente é outro elemento', () => {
  const [a, b] = [item('a', '1'), item('b', '2')];
  const velho = lista(a, b);
  igualar(velho, lista(item('b', '2'), item('a', '3')));
  assert.deepEqual(velho.childNodes, [b, a]);
  assert.equal(String(velho), '<UL><LI data-chave=b>2</><LI data-chave=a>3</></>');
  igualar(velho, lista(item('c', '2'), item('a', '3')));
  assert.notEqual(velho.firstChild, b);
  assert.equal(b.pai, null);
  assert.equal(velho.childNodes[1], a);
});

test('igualar: elemento sem chave não vira um com chave, nem o contrário', () => {
  const [comChave, sem] = [item('a'), new No('LI')];
  const velho = lista(comChave);
  igualar(velho, lista(new No('LI')));
  assert.notEqual(velho.firstChild, comChave);
  const outro = lista(sem);
  igualar(outro, lista(item('a')));
  assert.notEqual(outro.firstChild, sem);
});

test('igualar: tirar ou pôr o primeiro não mexe nos demais', () => {
  const cartoes = ['a', 'b', 'c'].map((c) => item(c));
  const velho = lista(item('aviso'), ...cartoes);
  igualar(velho, lista(item('a'), item('b'), item('c')));
  igualar(velho, lista(item('aviso'), item('a'), item('b'), item('c')));
  assert.deepEqual(velho.childNodes.slice(1), cartoes);
  assert.deepEqual(cartoes.map((c) => c.entradas), [1, 1, 1]);
});

test('dispensar: some da tela e volta se tiver novidade', () => {
  const a = pronto('a', agora - MIN);
  const f = feature('f', { estado: 'pronta', atualizada: 7 });
  const [cf, ca] = concluidos([f], [a, agente('b')]);
  assert.deepEqual([cf.titulo, ca.titulo], ['Feature f', 'Tarefa a']);
  const dispensados = new Set([cf.chave, ca.chave]);
  const html = desenharConcluidos(concluidos([f], [a]), dispensados);
  assert.doesNotMatch(html, /Feature f|Tarefa a/);
  assert.match(html, /Mostrar 2/);
  const depois = desenharConcluidos(concluidos([{ ...f, atualizada: 8 }], [{ ...a, fim: agora }]), dispensados);
  assert.match(depois, /Feature f/);
  assert.match(depois, /Tarefa a/);
});

test('dispensado sai do mapa, menos quando tem alguém visível abaixo', () => {
  const pai = pronto('pai', agora - MIN);
  const so = pronto('so', agora - MIN);
  const dispensados = new Set(concluidos([], [pai, so]).map((c) => c.chave));
  const ids = visiveis([pai, so, agente('filho', { pai: 'pai' })], dispensados).map((a) => a.id);
  assert.deepEqual(ids, ['pai', 'filho']);
});

test('concluídos: título de fora escapado', () => {
  assert.equal(desenharConcluidos(concluidos([], [pronto(MALDADE, agora, { desc: MALDADE })]), new Set())
    .includes('<img'), false);
});

test('o aviso de demonstração nasce vazio, anunciado e fora do que rola por baixo dele', () => {
  const ler = (nome) => readFileSync(new URL(`../web/${nome}`, import.meta.url), 'utf8');
  assert.match(ler('index.html'), /<p id="demonstracao" role="status"><\/p>\s*<main>/);
  assert.match(ler('estilo.css'), /#demonstracao:not\(:empty\) \{[^}]*position: sticky;[^}]*top: 0;/);
});

// ---------- filtro por feature

// O principal: 6 min na `a`, 4 na `b`, onde está agora.
const emDuas = (extras) => sessao({ feature: 'b', permissao: false,
  features: [['a', agora - 10 * MIN, agora - 4 * MIN], ['b', agora - 4 * MIN, agora]],
  trechos: [['w', agora - 10 * MIN, agora - 5 * MIN], ['v', agora - 5 * MIN, agora - 3 * MIN], ['w', agora - 3 * MIN, agora]],
  esperou: 2 * MIN, agentes: [agente('x', { feature: 'a' }), agente('y', { feature: 'b' })], ...extras });

test('filtro: só com mais de uma iniciada; pronta entra se tem agentes no histórico', () => {
  const [a, b] = [feature('a', { estado: 'andamento' }), feature('b', { estado: 'pronta' })];
  assert.deepEqual(paraFiltrar([a], [a], [emDuas()]), []);
  assert.deepEqual(paraFiltrar([a, b], [a], [sessao()]), []);
  assert.deepEqual(paraFiltrar([a, b], [a], [emDuas()]).map((f) => f.id), ['a', 'b']);
  assert.equal(desenharFiltro({ opcoes: [], situacoes: new Map(), escolhida: null }), '');
});

test('filtro: a situação é a mais urgente de quem está na feature', () => {
  const situacao = (s, extras) => situacaoDaFeature(feature('a', { estado: 'andamento', ...extras }), [s]);
  assert.equal(situacao(emDuas()), 'trabalhando');
  assert.equal(situacao(emDuas(), { aguarda: 'plano' }), 'esperando');
  assert.equal(situacao(emDuas({ agentes: [agente('x', { feature: 'a', status: 'esperando' })] })), 'esperando');
  // O principal está na outra: o trabalho dele não conta aqui.
  assert.equal(situacao(emDuas({ agentes: [] })), 'parada');
  assert.equal(situacao(emDuas({ agentes: [], feature: 'a' })), 'trabalhando');
  assert.equal(situacao(emDuas({ agentes: [] }), { estado: 'pronta' }), 'concluido');
});

test('filtro: o recorte tem só os agentes e o tempo da feature', () => {
  const a = recortar(emDuas(), 'a');
  assert.deepEqual(a.agentes.map(({ id }) => id), ['x']);
  assert.deepEqual(a.trechos, [['w', agora - 10 * MIN, agora - 5 * MIN], ['v', agora - 5 * MIN, agora - 4 * MIN]]);
  assert.equal(a.esperou, MIN);
  const parada = recortar(emDuas({ agentes: [] }), 'a');
  assert.deepEqual([parada.status, parada.desde], ['concluido', agora - 4 * MIN]);
  // A permissão pedida na outra feature não deixa esta em vermelho.
  const outra = emDuas({ status: 'esperando', permissao: true,
    agentes: [agente('x', { feature: 'a', status: 'esperando', permissao: true })] });
  assert.deepEqual([recortar(outra, 'b').status, recortar(outra, 'b').permissao], ['trabalhando', false]);
  assert.deepEqual([recortar(outra, 'a').status, recortar(outra, 'a').permissao], ['esperando', true]);
});

test('filtro: um círculo por feature, com nome, situação e a escolhida marcada', () => {
  const html = desenharFiltro({ opcoes: [feature('a', { titulo: MALDADE }), feature('b')], escolhida: 'b',
    situacoes: new Map([['a', 'esperando'], ['b', 'trabalhando']]) });
  assert.equal(html.match(/<button/g).length, 3);
  assert.equal(html.includes('<img'), false);
  assert.doesNotMatch(html, /style=/);
  assert.match(html, /class="bolha esperando"[^>]*aria-pressed="false"/);
  assert.match(html, /class="bolha trabalhando"[^>]*data-id="b" aria-pressed="true" title="Feature b: Trabalhando"/);
  assert.match(desenharFiltro({ opcoes: [feature('a')], situacoes: new Map(), escolhida: null }), /data-id="" aria-pressed="true"/);
  assert.notEqual(iconeDaFeature('Relatório do mês'), iconeDaFeature('Limpeza'));
});

test('fila: com o agente dizendo a feature, duas em andamento mostram qual trabalha', () => {
  const html = fila([feature('a', { estado: 'andamento' }), feature('b', { estado: 'andamento' })], { ativas: new Set(['b']) });
  assert.equal(html.match(/cartao trabalhando/g).length, 1);
  assert.match(html, /cartao trabalhando" data-chave="b"/);
});
