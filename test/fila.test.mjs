import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fsp from 'node:fs/promises';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { contarNaoLidos, criar, definirDados, devolverPedidos, etapa, lerFila, mover, pedidosNovos,
  pedirAprovacao, relatar, responder } from '../src/fila.mjs';
import { comTrava } from '../src/trava.mjs';

const rodar = promisify(execFile);
const FILA = new URL('../src/fila.mjs', import.meta.url).href;
const TRAVA = new URL('../src/trava.mjs', import.meta.url).href;

// Outro processo node, sem shell; `codigo` recebe os argumentos em process.argv[1..].
const processo = (codigo, ...args) => rodar(process.execPath,
  ['--input-type=module', '-e', codigo, ...args.map(String)]);

async function projeto(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'fila-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const arquivo = (dir, nome) => path.join(dir, 'forge', nome);
const erro = (code) => ({ code });

// Injeta falha numa função de node:fs/promises: vale em qualquer sistema, também como root.
function falhar(t, funcao, quando, { code = 'EACCES', antes } = {}) {
  const original = fsp[funcao];
  const { mock } = t.mock.method(fsp, funcao, async (...args) => {
    if (!quando(...args)) return original(...args);
    await antes?.(original, ...args);
    throw Object.assign(new Error('falha injetada'), { code });
  });
  syncBuiltinESMExports();
  const desfazer = () => {
    mock.restore();
    syncBuiltinESMExports();
  };
  t.after(desfazer);
  return desfazer;
}
// O gestor respondendo ao pedido que está aberto agora.
const pedidoDe = async (dir, id) => (await lerFila(dir)).features.find((f) => f.id === id).pedido;
const doGestor = async (dir, id, resposta) => responder(dir, id, resposta, 'gestor', await pedidoDe(dir, id));
const nomeado = (nome) => (alvo) => path.basename(String(alvo)) === nome;
const primeiras = (vezes, quando) => {
  let faltam = vezes;
  return (alvo) => quando(alvo) && (faltam -= 1) >= 0;
};
const ordem = async (dir) => (await lerFila(dir)).features
  .filter((f) => f.estado === 'fila')
  .sort((a, b) => a.prioridade - b.prioridade)
  .map((f) => f.titulo);

async function deixarTrava(dir) {
  await mkdir(path.join(dir, 'forge'), { recursive: true });
  await writeFile(arquivo(dir, '.trava'), '123-aaaaaaaaaaaa');
}

async function deixarTravaVelha(dir, nome = '.trava', conteudo = '123-aaaaaaaaaaaa') {
  await mkdir(path.join(dir, 'forge'), { recursive: true });
  await writeFile(arquivo(dir, nome), conteudo);
  const antes = new Date(Date.now() - 60_000);
  await utimes(arquivo(dir, nome), antes, antes);
}

test('sem arquivos: fila vazia, nenhum pedido e nada é criado', async (t) => {
  const dir = await projeto(t);
  assert.deepEqual(await lerFila(dir), { versao: 1, features: [] });
  assert.deepEqual(await pedidosNovos(dir), []);
  assert.deepEqual(await readdir(dir), []);
});

test('criar devolve a feature nova e grava na fila', async (t) => {
  const dir = await projeto(t);
  const feature = await criar(dir, '  Cadastro de hóspede  ', 'gestor');
  const { id, criada, atualizada, ...resto } = feature;
  assert.match(id, /^f-[0-9a-f]+$/);
  assert.equal(typeof criada, 'number');
  assert.equal(atualizada, criada);
  assert.deepEqual(resto, {
    titulo: 'Cadastro de hóspede', estado: 'fila', prioridade: 0, dados: null, aguarda: null, pedido: null,
    etapas: { plano: 'pendente', construcao: 'pendente', teste: 'pendente', revisao: 'pendente',
      entrega: 'pendente' },
  });
  assert.deepEqual((await lerFila(dir)).features, [feature]);
  assert.deepEqual((await readdir(path.join(dir, 'forge'))).sort(), ['fila.json', 'pedidos.jsonl']);
});

test('título de 1 a 120 caracteres, sem quebra de linha', async (t) => {
  const dir = await projeto(t);
  for (const titulo of ['', '   ', 'a'.repeat(121), 'a\nb', 'a\r', 'a\u2028b', undefined, 7]) {
    await assert.rejects(criar(dir, titulo, 'gestor'), erro('TITULO_INVALIDO'));
  }
  assert.equal((await criar(dir, 'a'.repeat(120), 'gestor')).titulo.length, 120);
  assert.equal((await lerFila(dir)).features.length, 1);
});

test('valores inválidos e feature inexistente', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await assert.rejects(criar(dir, 'B', 'outro'), erro('VALOR_INVALIDO'));
  await assert.rejects(etapa(dir, id, 'deploy', 'andamento'), erro('VALOR_INVALIDO'));
  await assert.rejects(etapa(dir, id, 'plano', 'feito'), erro('VALOR_INVALIDO'));
  await assert.rejects(definirDados(dir, id, 'apaga'), erro('VALOR_INVALIDO'));
  await assert.rejects(pedirAprovacao(dir, id, 'teste'), erro('VALOR_INVALIDO'));
  await assert.rejects(responder(dir, id, 'talvez', 'gestor'), erro('VALOR_INVALIDO'));
  await assert.rejects(responder(dir, id, 'aprovar', 'outro'), erro('VALOR_INVALIDO'));
  await assert.rejects(mover(dir, id, 1.5, 'gestor'), erro('VALOR_INVALIDO'));
  await assert.rejects(mover(dir, id, 0, 'outro'), erro('VALOR_INVALIDO'));
  await assert.rejects(etapa(dir, 'f-nada', 'plano', 'andamento'), erro('FEATURE_INEXISTENTE'));
});

test('mover reordena a fila, limita às pontas e não repete prioridade', async (t) => {
  const dir = await projeto(t);
  const a = await criar(dir, 'A', 'agente');
  await criar(dir, 'B', 'agente');
  const c = await criar(dir, 'C', 'agente');
  assert.equal((await mover(dir, c.id, 0, 'agente')).prioridade, 0);
  assert.deepEqual(await ordem(dir), ['C', 'A', 'B']);
  await mover(dir, c.id, 99, 'agente');
  assert.deepEqual(await ordem(dir), ['A', 'B', 'C']);
  await mover(dir, c.id, -5, 'agente');
  assert.deepEqual(await ordem(dir), ['C', 'A', 'B']);

  await definirDados(dir, a.id, 'consulta');
  await pedirAprovacao(dir, a.id, 'plano');
  await responder(dir, a.id, 'aprovar', 'agente');
  await criar(dir, 'D', 'agente');
  const prioridades = (await lerFila(dir)).features.map((f) => f.prioridade);
  assert.equal(new Set(prioridades).size, prioridades.length);
  await mover(dir, c.id, 1, 'agente');
  assert.deepEqual(await ordem(dir), ['B', 'C', 'D']);
  await assert.rejects(mover(dir, a.id, 0, 'agente'), erro('VALOR_INVALIDO'));
});

test('etapa e definirDados mudam só o que foi pedido', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await etapa(dir, id, 'teste', 'concluida');
  const feature = await definirDados(dir, id, 'altera');
  assert.equal(feature.etapas.teste, 'concluida');
  assert.equal(feature.etapas.plano, 'pendente');
  assert.equal(feature.dados, 'altera');
  assert.equal(feature.estado, 'fila');
  assert.deepEqual((await lerFila(dir)).features, [feature]);
});

test('pedirAprovacao põe a etapa em andamento e repetir não muda nada', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  const primeira = await pedirAprovacao(dir, id, 'plano');
  assert.equal(primeira.aguarda, 'plano');
  assert.equal(primeira.etapas.plano, 'andamento');
  assert.deepEqual(await pedirAprovacao(dir, id, 'plano'), primeira);
});

test('responder sem nada pendente', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await assert.rejects(doGestor(dir, id, 'aprovar'), erro('NADA_A_RESPONDER'));
});

// Recusada: nada muda na fila nem nos pedidos.
async function recusada(dir, id, resposta, pedido, code) {
  const estado = async () => [await ler(dir, 'fila.json'), await ler(dir, 'pedidos.jsonl').catch(() => null)];
  const antes = await estado();
  await assert.rejects(responder(dir, id, resposta, 'gestor', pedido), erro(code));
  assert.deepEqual(await estado(), antes);
}

test('resposta a um plano que virou entrega é recusada', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await definirDados(dir, id, 'consulta');
  const plano = await pedirAprovacao(dir, id, 'plano');
  assert.ok(plano.pedido);
  const entrega = await pedirAprovacao(dir, id, 'entrega');
  assert.notEqual(entrega.pedido, plano.pedido);
  for (const resposta of ['aprovar', 'ajustar']) await recusada(dir, id, resposta, plano.pedido, 'PEDIDO_MUDOU');
  const feature = await responder(dir, id, 'aprovar', 'gestor', entrega.pedido);
  assert.deepEqual([feature.estado, feature.pedido], ['pronta', null]);
});

test('o mesmo pedido refeito depois da resposta é outro; repetir o aberto não muda', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await definirDados(dir, id, 'consulta');
  const { pedido } = await pedirAprovacao(dir, id, 'plano');
  assert.equal((await pedirAprovacao(dir, id, 'plano')).pedido, pedido);
  await responder(dir, id, 'ajustar', 'gestor', pedido);
  await recusada(dir, id, 'aprovar', pedido, 'NADA_A_RESPONDER');
  await pedirAprovacao(dir, id, 'plano');
  await recusada(dir, id, 'aprovar', pedido, 'PEDIDO_MUDOU');
});

test('mudar os dados declarados com o pedido aberto muda o pedido', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  assert.equal((await definirDados(dir, id, 'consulta')).pedido, null);
  const { pedido } = await pedirAprovacao(dir, id, 'plano');
  assert.equal((await definirDados(dir, id, 'consulta')).pedido, pedido);
  assert.equal((await etapa(dir, id, 'teste', 'andamento')).pedido, pedido);
  const mudada = await definirDados(dir, id, 'altera');
  assert.notEqual(mudada.pedido, pedido);
  await recusada(dir, id, 'aprovar', pedido, 'PEDIDO_MUDOU');
  assert.equal((await responder(dir, id, 'aprovar', 'gestor', mudada.pedido)).dados, 'altera');
});

test('resposta do gestor sem identificador é recusada', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await pedirAprovacao(dir, id, 'plano');
  for (const pedido of [undefined, null, '', 7]) await recusada(dir, id, 'ajustar', pedido, 'PEDIDO_MUDOU');
});

test('fila antiga, sem identificador, abre e o pedido aberto pode ser respondido', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await criar(dir, 'B', 'agente');
  await definirDados(dir, id, 'consulta');
  await pedirAprovacao(dir, id, 'plano');
  const antiga = JSON.parse(await ler(dir, 'fila.json'));
  for (const feature of antiga.features) delete feature.pedido;
  await writeFile(arquivo(dir, 'fila.json'), JSON.stringify(antiga));

  const pedido = await pedidoDe(dir, id);
  assert.ok(pedido);
  assert.equal(await pedidoDe(dir, id), pedido); // igual a cada leitura
  await recusada(dir, id, 'aprovar', undefined, 'PEDIDO_MUDOU');
  // mexer em outra coisa grava a fila e não troca o pedido
  await etapa(dir, id, 'teste', 'andamento');
  assert.equal(await pedidoDe(dir, id), pedido);
  assert.equal((await responder(dir, id, 'aprovar', 'gestor', pedido)).estado, 'andamento');
});

test('duas respostas ao mesmo pedido ao mesmo tempo: uma vale', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await definirDados(dir, id, 'consulta');
  const { pedido } = await pedirAprovacao(dir, id, 'plano');
  const fins = await Promise.allSettled(['aprovar', 'ajustar'].map((r) => responder(dir, id, r, 'gestor', pedido)));
  assert.deepEqual(fins.map((f) => f.reason?.code ?? 'ok').sort(), ['NADA_A_RESPONDER', 'ok']);
  assert.equal((await pedidosNovos(dir)).length, 1);
});

test('aprovar plano exige dados e põe em andamento', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await pedirAprovacao(dir, id, 'plano');
  await assert.rejects(doGestor(dir, id, 'aprovar'), erro('FALTA_DADOS'));
  await definirDados(dir, id, 'consulta');
  const feature = await doGestor(dir, id, 'aprovar');
  assert.equal(feature.etapas.plano, 'concluida');
  assert.equal(feature.aguarda, null);
  assert.equal(feature.estado, 'andamento');
});

test('aprovar entrega conclui a etapa e deixa pronta', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await pedirAprovacao(dir, id, 'entrega');
  const feature = await doGestor(dir, id, 'aprovar');
  assert.equal(feature.etapas.entrega, 'concluida');
  assert.equal(feature.aguarda, null);
  assert.equal(feature.estado, 'pronta');
});

test('ajustar devolve plano ou construção para andamento', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await pedirAprovacao(dir, id, 'plano');
  await etapa(dir, id, 'plano', 'concluida');
  const plano = await doGestor(dir, id, 'ajustar');
  assert.equal(plano.aguarda, null);
  assert.equal(plano.etapas.plano, 'andamento');

  // ajustar o plano não mexe nas outras etapas
  await etapa(dir, id, 'teste', 'concluida');
  await pedirAprovacao(dir, id, 'plano');
  assert.equal((await doGestor(dir, id, 'ajustar')).etapas.teste, 'concluida');

  await etapa(dir, id, 'plano', 'concluida');
  await etapa(dir, id, 'construcao', 'concluida');
  await etapa(dir, id, 'revisao', 'concluida');
  await pedirAprovacao(dir, id, 'entrega');
  const entrega = await doGestor(dir, id, 'ajustar');
  assert.equal(entrega.aguarda, null);
  assert.deepEqual(entrega.etapas, { plano: 'concluida', construcao: 'andamento', teste: 'pendente',
    revisao: 'pendente', entrega: 'pendente' });
});

test('só ações do gestor geram pedido, e cada um sai uma vez', async (t) => {
  const dir = await projeto(t);
  const a = await criar(dir, 'A', 'gestor');
  const b = await criar(dir, 'B', 'agente');
  await mover(dir, b.id, 0, 'agente');
  await mover(dir, a.id, 0, 'gestor');
  await mover(dir, a.id, 0, 'gestor'); // já está lá: nada a avisar
  await pedirAprovacao(dir, a.id, 'plano');
  await doGestor(dir, a.id, 'ajustar');
  await pedirAprovacao(dir, a.id, 'entrega');
  await doGestor(dir, a.id, 'aprovar');
  await pedirAprovacao(dir, b.id, 'entrega');
  await responder(dir, b.id, 'aprovar', 'agente');

  const pedidos = await pedidosNovos(dir);
  assert.deepEqual(pedidos.map((p) => p.tipo), ['criar', 'priorizar', 'ajustar', 'aprovar']);
  for (const pedido of pedidos) {
    const etapaRespondida = { ajustar: 'plano', aprovar: 'entrega' }[pedido.tipo];
    assert.deepEqual(Object.keys(pedido), ['id', 'tipo', 'feature', ...(etapaRespondida ? ['etapa'] : []), 'titulo', 'em']);
    assert.equal(pedido.etapa, etapaRespondida);
    assert.equal(pedido.feature, a.id);
    assert.equal(pedido.titulo, 'A');
    assert.equal(typeof pedido.em, 'number');
  }
  assert.equal(new Set(pedidos.map((p) => p.id)).size, pedidos.length);
  assert.deepEqual(await pedidosNovos(dir), []);
  await criar(dir, 'C', 'gestor');
  assert.deepEqual((await pedidosNovos(dir)).map((p) => p.titulo), ['C']);
});

test('linha corrompida nos pedidos é pulada sem perder as outras', async (t) => {
  const dir = await projeto(t);
  await criar(dir, 'A', 'gestor');
  await appendFile(arquivo(dir, 'pedidos.jsonl'), '{"id":\nnull\n{"cortada"'); // sem \n no fim
  await criar(dir, 'B', 'gestor');
  assert.deepEqual((await pedidosNovos(dir)).map((p) => p.titulo), ['A', 'B']);
  assert.deepEqual(await pedidosNovos(dir), []);
});

test('fila corrompida dá FILA_INVALIDA e o arquivo fica como estava', async (t) => {
  const dir = await projeto(t);
  await mkdir(path.join(dir, 'forge'));
  for (const conteudo of ['{quebrado', '[]', 'null', '{"versao":2,"features":[]}']) {
    await writeFile(arquivo(dir, 'fila.json'), conteudo);
    await assert.rejects(lerFila(dir), erro('FILA_INVALIDA'));
    await assert.rejects(criar(dir, 'A', 'gestor'), erro('FILA_INVALIDA'));
    assert.equal(await readFile(arquivo(dir, 'fila.json'), 'utf8'), conteudo);
  }
  // a trava foi solta apesar do erro
  assert.deepEqual(await readdir(path.join(dir, 'forge')), ['fila.json']);
});

test('feature malformada dá FILA_INVALIDA, diz como sair e não muda o arquivo', async (t) => {
  const dir = await projeto(t);
  const boa = await criar(dir, 'A', 'agente');
  const semEtapa = { ...boa.etapas };
  delete semEtapa.teste;
  const ruins = [null, 7, {}, { ...boa, id: undefined }, { ...boa, id: 'a b' }, { ...boa, titulo: 5 },
    { ...boa, titulo: ' ' }, { ...boa, estado: 'feita' }, { ...boa, prioridade: '1' }, { ...boa, etapas: null },
    { ...boa, etapas: semEtapa }, { ...boa, etapas: { ...boa.etapas, plano: 'ok' } }, { ...boa, dados: 'talvez' },
    { ...boa, aguarda: 'teste' }];
  for (const ruim of ruins) {
    const conteudo = JSON.stringify({ versao: 1, features: [boa, ruim] });
    await writeFile(arquivo(dir, 'fila.json'), conteudo);
    const recusa = { code: 'FILA_INVALIDA',
      message: /Desfaça a última mudança em forge\/fila\.json ou renomeie o arquivo para começar uma fila nova\.$/ };
    await assert.rejects(lerFila(dir), recusa, conteudo);
    await assert.rejects(criar(dir, 'B', 'gestor'), recusa, conteudo);
    assert.equal(await ler(dir, 'fila.json'), conteudo);
  }
});

test('campos que não conhecemos ficam na fila', async (t) => {
  const dir = await projeto(t);
  const boa = await criar(dir, 'A', 'agente');
  await writeFile(arquivo(dir, 'fila.json'), JSON.stringify({ versao: 1, dono: 'x',
    features: [{ ...boa, nota: { a: 1 }, etapas: { ...boa.etapas, extra: 'livre' } }] }));
  await etapa(dir, boa.id, 'teste', 'andamento');
  const fila = JSON.parse(await ler(dir, 'fila.json'));
  assert.equal(fila.dono, 'x');
  assert.deepEqual([fila.features[0].nota, fila.features[0].etapas.extra], [{ a: 1 }, 'livre']);
});

async function feitaPronta(dir) {
  const { id } = await criar(dir, 'A', 'agente');
  await definirDados(dir, id, 'consulta');
  for (const qual of ['plano', 'entrega']) {
    await pedirAprovacao(dir, id, qual);
    await responder(dir, id, 'aprovar', 'agente');
  }
  return id;
}

test('pedir aprovação ou voltar uma etapa tira a feature de pronta', async (t) => {
  const mudancas = [(dir, id) => pedirAprovacao(dir, id, 'entrega'), (dir, id) => pedirAprovacao(dir, id, 'plano'),
    (dir, id) => etapa(dir, id, 'teste', 'andamento'), (dir, id) => etapa(dir, id, 'plano', 'pendente')];
  for (const mudar of mudancas) {
    const dir = await projeto(t);
    const id = await feitaPronta(dir);
    assert.equal((await mudar(dir, id)).estado, 'andamento');
  }
  const dir = await projeto(t);
  const id = await feitaPronta(dir);
  assert.equal((await etapa(dir, id, 'teste', 'concluida')).estado, 'pronta');
});

test('passar a alterar dados depois do plano aprovado pede o plano de novo', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await definirDados(dir, id, 'consulta');
  const { pedido } = await pedirAprovacao(dir, id, 'plano');
  await responder(dir, id, 'aprovar', 'gestor', pedido);
  const reaberta = await definirDados(dir, id, 'altera');
  assert.deepEqual([reaberta.aguarda, reaberta.etapas.plano], ['plano', 'andamento']);
  assert.ok(reaberta.pedido);
  assert.notEqual(reaberta.pedido, pedido);

  const aprovada = await responder(dir, id, 'aprovar', 'gestor', reaberta.pedido);
  assert.equal(aprovada.aguarda, null);
  // alterar menos do que foi aprovado não pede nada
  assert.equal((await definirDados(dir, id, 'consulta')).aguarda, null);
});

test('passar a alterar dados depois de pronta refaz tudo o que vem depois do plano', async (t) => {
  const dir = await projeto(t);
  const id = await feitaPronta(dir);
  for (const nome of ['construcao', 'teste', 'revisao']) await etapa(dir, id, nome, 'concluida');
  const reaberta = await definirDados(dir, id, 'altera');
  const resto = { construcao: 'pendente', teste: 'pendente', revisao: 'pendente', entrega: 'pendente' };
  assert.deepEqual([reaberta.estado, reaberta.aguarda, reaberta.etapas],
    ['andamento', 'plano', { plano: 'andamento', ...resto }]);
  assert.deepEqual((await doGestor(dir, id, 'aprovar')).etapas, { plano: 'concluida', ...resto }); // 1 de 5
});

test('pronta com etapa pulada, ou tudo feito sem ficar pronta, também refaz', async (t) => {
  const dir = await projeto(t);
  const pulada = await feitaPronta(dir); // sem construção, teste nem revisão
  const { id: feita } = await criar(dir, 'B', 'agente');
  await definirDados(dir, feita, 'consulta');
  for (const nome of ['plano', 'construcao', 'teste', 'revisao', 'entrega']) await etapa(dir, feita, nome, 'concluida');
  for (const id of [pulada, feita]) {
    assert.deepEqual(Object.values((await definirDados(dir, id, 'altera')).etapas),
      ['andamento', 'pendente', 'pendente', 'pendente', 'pendente']);
  }
});

test('passar a alterar dados no meio da construção não refaz as etapas', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await definirDados(dir, id, 'consulta');
  await pedirAprovacao(dir, id, 'plano');
  await doGestor(dir, id, 'aprovar');
  await etapa(dir, id, 'construcao', 'concluida');
  assert.equal((await definirDados(dir, id, 'altera')).etapas.construcao, 'concluida');
});

test('contarNaoLidos conta só o que nenhum Claude leu', async (t) => {
  const dir = await projeto(t);
  assert.equal(await contarNaoLidos(dir), 0);
  const a = await criar(dir, 'A', 'gestor');
  await criar(dir, 'B', 'agente');
  await mover(dir, a.id, 1, 'gestor');
  assert.equal(await contarNaoLidos(dir), 2);
  await appendFile(arquivo(dir, 'pedidos.jsonl'), 'estragada\n');
  assert.equal(await contarNaoLidos(dir), 2);
  await pedidosNovos(dir);
  assert.equal(await contarNaoLidos(dir), 0);
});

test('20 processos criando ao mesmo tempo não perdem nada', async (t) => {
  const dir = await projeto(t);
  const codigo = `import { criar } from ${JSON.stringify(FILA)};
    await criar(process.argv[1], process.argv[2], 'gestor');`;
  await Promise.all(Array.from({ length: 20 }, (_, i) => processo(codigo, dir, `f${i}`)));
  assert.equal((await lerFila(dir)).features.length, 20);
  assert.equal((await pedidosNovos(dir)).length, 20);
  assert.equal((await pedidosNovos(dir)).length, 0);
});

test('pedidosNovos concorrentes nunca entregam o mesmo pedido duas vezes', async (t) => {
  const dir = await projeto(t);
  for (let i = 0; i < 10; i += 1) await criar(dir, `antes${i}`, 'gestor');
  const ler = `import { pedidosNovos } from ${JSON.stringify(FILA)};
    console.log(JSON.stringify(await pedidosNovos(process.argv[1])));`;
  const escrever = `import { criar } from ${JSON.stringify(FILA)};
    await criar(process.argv[1], process.argv[2], 'gestor');`;
  const [leituras] = await Promise.all([
    Promise.all(Array.from({ length: 8 }, () => processo(ler, dir))),
    Promise.all(Array.from({ length: 8 }, (_, i) => processo(escrever, dir, `durante${i}`))),
  ]);
  const entregues = leituras.flatMap(({ stdout }) => JSON.parse(stdout));
  const [x, y] = await Promise.all([pedidosNovos(dir), pedidosNovos(dir)]);
  entregues.push(...x, ...y);
  assert.equal(entregues.length, 18);
  assert.equal(new Set(entregues.map((p) => p.id)).size, 18);
});

// Cada vez cria um marcador exclusivo dentro da trava: dois lá dentro ao mesmo tempo = falha.
// Várias tentativas por processo apertam a corrida pela trava abandonada.
async function disputar(dir) {
  const codigo = `import { comTrava } from ${JSON.stringify(TRAVA)};
    import { writeFile, rm } from 'node:fs/promises';
    import { setTimeout } from 'node:timers/promises';
    const [dir, marcador, largada] = process.argv.slice(1);
    while (Date.now() < largada) {} // todos largam no mesmo instante
    await Promise.all([1, 2, 3].map(() => comTrava(dir, async () => {
      await writeFile(marcador, '', { flag: 'wx' });
      await setTimeout(5);
      await rm(marcador);
    })));`;
  const largada = Date.now() + 500;
  await Promise.all(Array.from({ length: 6 },
    () => processo(codigo, dir, path.join(dir, 'dentro'), largada)));
}

test('trava abandonada disputada por vários processos só vai para um por vez', async (t) => {
  const dir = await projeto(t);
  for (let rodada = 0; rodada < 4; rodada += 1) {
    await deixarTravaVelha(dir);
    await disputar(dir);
    assert.deepEqual(await readdir(path.join(dir, 'forge')), []);
  }
});

test('ajustar sempre põe em andamento, mesmo o que estava pronto', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await pedirAprovacao(dir, id, 'plano');
  assert.equal((await doGestor(dir, id, 'ajustar')).estado, 'andamento');
  for (const qual of ['entrega', 'plano']) {
    await pedirAprovacao(dir, id, 'entrega');
    assert.equal((await doGestor(dir, id, 'aprovar')).estado, 'pronta');
    await pedirAprovacao(dir, id, qual);
    assert.equal((await doGestor(dir, id, 'ajustar')).estado, 'andamento');
  }
});

test('cursor além do fim ou ilegível volta ao começo', async (t) => {
  const dir = await projeto(t);
  await criar(dir, 'A', 'gestor');
  await criar(dir, 'B', 'gestor');
  for (const cursor of ['99', 'abc', '-1', '1.5']) {
    await writeFile(arquivo(dir, '.cursor'), cursor);
    assert.deepEqual((await pedidosNovos(dir)).map((p) => p.titulo), ['A', 'B'], cursor);
    assert.deepEqual(await pedidosNovos(dir), []);
  }
  await writeFile(arquivo(dir, 'pedidos.jsonl'), '');
  assert.deepEqual(await pedidosNovos(dir), []);
  assert.equal(await readFile(arquivo(dir, '.cursor'), 'utf8'), '0');
});

const ler = (dir, nome) => readFile(arquivo(dir, nome), 'utf8');

test('pedido que não grava desfaz a mudança na fila, e dá para repetir', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'gestor');
  await definirDados(dir, id, 'consulta');
  await pedirAprovacao(dir, id, 'entrega');
  const antes = [await ler(dir, 'fila.json'), await ler(dir, 'pedidos.jsonl')];

  const desfazer = falhar(t, 'appendFile', nomeado('pedidos.jsonl'));
  await assert.rejects(doGestor(dir, id, 'aprovar'), erro('DISCO_INDISPONIVEL'));
  await assert.rejects(criar(dir, 'B', 'gestor'), erro('DISCO_INDISPONIVEL'));
  assert.deepEqual([await ler(dir, 'fila.json'), await ler(dir, 'pedidos.jsonl')], antes);
  desfazer();

  await doGestor(dir, id, 'aprovar');
  assert.deepEqual((await pedidosNovos(dir)).map((p) => p.tipo), ['criar', 'aprovar']);
});

test('pedido pela metade não sobra, nem arquivos que antes não existiam', async (t) => {
  const dir = await projeto(t);
  const metade = (original, alvo, texto) => original(alvo, texto.slice(0, 10));
  let desfazer = falhar(t, 'appendFile', nomeado('pedidos.jsonl'), { code: 'ENOSPC', antes: metade });
  await assert.rejects(criar(dir, 'A', 'gestor'), erro('DISCO_INDISPONIVEL'));
  assert.deepEqual(await readdir(path.join(dir, 'forge')), []);
  desfazer();

  await criar(dir, 'A', 'gestor');
  const pedidos = await ler(dir, 'pedidos.jsonl');
  desfazer = falhar(t, 'appendFile', nomeado('pedidos.jsonl'), { code: 'ENOSPC', antes: metade });
  await assert.rejects(criar(dir, 'B', 'gestor'), erro('DISCO_INDISPONIVEL'));
  assert.equal(await ler(dir, 'pedidos.jsonl'), pedidos);
  assert.equal((await lerFila(dir)).features.length, 1);
});

const TRES = ['fila.json', 'pedidos.jsonl', 'decisoes.md'];
const estadoDe = (dir) => Promise.all(TRES.map((nome) => ler(dir, nome).catch(() => null)));
const pelaMetade = (original, alvo, texto) => original(alvo, texto.slice(0, 10));

for (const nome of ['decisoes.md', 'pedidos.jsonl']) {
  test(`resposta que não grava em ${nome} desfaz os três arquivos, e dá para repetir`, async (t) => {
    const dir = await projeto(t);
    const { id } = await criar(dir, 'A', 'agente');
    await pedirAprovacao(dir, id, 'entrega');
    for (const doCliente of [null, 'Nota do cliente, com acento e sem fim de linha']) {
      if (doCliente) await writeFile(arquivo(dir, 'decisoes.md'), doCliente);
      const antes = await estadoDe(dir);
      const desfazer = falhar(t, 'appendFile', nomeado(nome), { code: 'ENOSPC', antes: pelaMetade });
      await assert.rejects(doGestor(dir, id, 'aprovar'), erro('DISCO_INDISPONIVEL'));
      assert.deepEqual(await estadoDe(dir), antes);
      desfazer();
    }
    await doGestor(dir, id, 'aprovar');
    assert.equal((await pedidosNovos(dir)).length, 1);
    assert.equal((await ler(dir, 'decisoes.md')).match(/^- /gm).length, 1);
  });
}

// O editor do cliente não usa a nossa trava: ele salva entre a nossa leitura e o anexo.
for (const [caso, antes, salvo] of [
  ['cresceu', 'nota\n', 'nota\nlinha nova do cliente\n'],
  ['encolheu', 'nota comprida do cliente\n', 'nota\n'],
  ['foi criado', null, 'nota do cliente\n'],
]) {
  test(`desfazer não estraga o decisoes.md que o cliente acabou de salvar: ${caso}`, async (t) => {
    // EBUSY é tentado de novo até o fim do prazo; ENOSPC falha na primeira.
    for (const code of ['EBUSY', 'ENOSPC']) {
      const dir = await projeto(t);
      const { id } = await criar(dir, 'A', 'agente');
      await pedirAprovacao(dir, id, 'entrega');
      if (antes !== null) await writeFile(arquivo(dir, 'decisoes.md'), antes);
      const [fila] = await estadoDe(dir);
      const desfazer = falhar(t, 'appendFile', nomeado('decisoes.md'),
        { code, antes: (original, alvo) => writeFile(alvo, salvo) });
      await assert.rejects(doGestor(dir, id, 'aprovar'), erro('DISCO_INDISPONIVEL'));
      desfazer();
      assert.deepEqual(await estadoDe(dir), [fila, null, salvo], code);
    }
  });
}

for (const [funcao, antes] of [['truncate', 'nota comprida do cliente\n'], ['rm', null]]) {
  test(`cliente que salva entre duas tentativas de desfazer (${funcao}) não perde nada`, async (t) => {
    const dir = await projeto(t);
    const { id } = await criar(dir, 'A', 'agente');
    if (antes !== null) await writeFile(arquivo(dir, 'decisoes.md'), antes);
    falhar(t, 'appendFile', nomeado('decisoes.md'), { code: 'ENOSPC', antes: pelaMetade });
    falhar(t, funcao, primeiras(1, nomeado('decisoes.md')),
      { code: 'EBUSY', antes: (_, alvo) => writeFile(alvo, 'nota\n') });
    await assert.rejects(relatar(dir, id, 'ok'), erro('DISCO_INDISPONIVEL'));
    assert.equal(await ler(dir, 'decisoes.md'), 'nota\n');
  });
}

test('tentativa que escreveu só uma parte não deixa resto, nem ao gravar nem ao desfazer', async (t) => {
  for (const antes of [null, 'nota\n', 'nota sem fim']) {
    const dir = await projeto(t);
    const { id } = await criar(dir, 'A', 'agente');
    await pedirAprovacao(dir, id, 'entrega');
    if (antes !== null) await writeFile(arquivo(dir, 'decisoes.md'), antes);
    const estado = await estadoDe(dir);

    // A decisão entra na segunda tentativa; o pedido nunca entra.
    const primeira = primeiras(1, nomeado('decisoes.md'));
    let desfazer = falhar(t, 'appendFile', (alvo) => nomeado('pedidos.jsonl')(alvo) || primeira(alvo),
      { code: 'EBUSY', antes: pelaMetade });
    await assert.rejects(doGestor(dir, id, 'aprovar'), erro('DISCO_INDISPONIVEL'));
    desfazer();
    assert.deepEqual(await estadoDe(dir), estado);

    desfazer = falhar(t, 'appendFile', primeiras(1, nomeado('decisoes.md')), { code: 'EBUSY', antes: pelaMetade });
    await relatar(dir, id, 'ok');
    desfazer();
    const inicio = { null: '', 'nota sem fim': 'nota sem fim\n' }[antes] ?? antes;
    const texto = await ler(dir, 'decisoes.md');
    assert.ok(texto.startsWith(`${inicio}- `), texto);
    assert.match(texto.slice(inicio.length), /^- .{16} · A \(f-\w+\) · relato do Revisor\n {6}ok\n$/);
  }
});

test('decisoes.md vazio que não deu para ler não é apagado', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await writeFile(arquivo(dir, 'decisoes.md'), '');
  falhar(t, 'readFile', primeiras(1, nomeado('decisoes.md')), { code: 'EIO' });
  await assert.rejects(relatar(dir, id, 'ok'), erro('DISCO_INDISPONIVEL'));
  assert.equal(await ler(dir, 'decisoes.md'), '');
});

test('cliente que salva enquanto a decisão espera: desfazer tira só a nossa linha', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await pedirAprovacao(dir, id, 'entrega');
  await writeFile(arquivo(dir, 'decisoes.md'), 'nota\n');
  const [fila] = await estadoDe(dir);
  const salvo = 'nota\nlinha nova, sem fim';
  const primeira = primeiras(1, nomeado('decisoes.md'));
  falhar(t, 'appendFile', (alvo) => nomeado('pedidos.jsonl')(alvo) || primeira(alvo), { code: 'EBUSY',
    antes: (_, alvo) => (nomeado('decisoes.md')(alvo) ? writeFile(alvo, salvo) : null) });
  await assert.rejects(doGestor(dir, id, 'aprovar'), erro('DISCO_INDISPONIVEL'));
  assert.deepEqual(await estadoDe(dir), [fila, null, salvo]);
});

test('resposta pelo chat e relato que não gravam não deixam nada pela metade', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await pedirAprovacao(dir, id, 'entrega');
  const antes = await estadoDe(dir);
  falhar(t, 'appendFile', nomeado('decisoes.md'), { code: 'ENOSPC', antes: pelaMetade });
  await assert.rejects(responder(dir, id, 'aprovar', 'agente'), erro('DISCO_INDISPONIVEL'));
  await assert.rejects(relatar(dir, id, 'ok'), erro('DISCO_INDISPONIVEL'));
  assert.deepEqual(await estadoDe(dir), antes);
});

test('não conseguir desfazer um arquivo não impede desfazer os outros', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'gestor');
  await pedirAprovacao(dir, id, 'entrega');
  await writeFile(arquivo(dir, 'decisoes.md'), 'nota\n');
  const antes = await estadoDe(dir);
  falhar(t, 'appendFile', nomeado('pedidos.jsonl'), { code: 'ENOSPC', antes: pelaMetade });
  falhar(t, 'truncate', nomeado('pedidos.jsonl'));
  await assert.rejects(doGestor(dir, id, 'aprovar'), erro('DISCO_INDISPONIVEL'));
  const depois = await estadoDe(dir);
  assert.deepEqual([depois[0], depois[2]], [antes[0], antes[2]]);
});

test('falha passageira ao anexar a decisão é tentada de novo', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'A', 'agente');
  await pedirAprovacao(dir, id, 'entrega');
  falhar(t, 'appendFile', primeiras(2, nomeado('decisoes.md')), { code: 'EBUSY' });
  await doGestor(dir, id, 'aprovar');
  assert.equal((await ler(dir, 'decisoes.md')).trimEnd().split('\n').length, 1);
});

test('falha passageira ao anexar o pedido é tentada de novo', async (t) => {
  const dir = await projeto(t);
  falhar(t, 'appendFile', primeiras(2, nomeado('pedidos.jsonl')), { code: 'EBUSY' });
  await criar(dir, 'A', 'gestor');
  assert.deepEqual((await pedidosNovos(dir)).map((p) => p.titulo), ['A']);
});

test('leitura que falha por instantes ao soltar não deixa a trava presa', async (t) => {
  const dir = await projeto(t);
  await comTrava(dir, () => {
    const fim = Date.now() + 60;
    falhar(t, 'open', (alvo) => nomeado('.trava')(alvo) && Date.now() < fim);
  });
  assert.deepEqual(await readdir(path.join(dir, 'forge')), []);
});

test('falha ao soltar não estraga o que foi salvo', async (t) => {
  const dir = await projeto(t);
  falhar(t, 'rm', nomeado('.trava'));
  assert.equal((await criar(dir, 'A', 'gestor')).titulo, 'A');
  assert.equal((await lerFila(dir)).features.length, 1);
});

test('falha ao soltar não esconde o erro da ação', async (t) => {
  const dir = await projeto(t);
  falhar(t, 'rm', nomeado('.trava'));
  await assert.rejects(comTrava(dir, () => { throw new Error('da ação'); }), /da ação/);
});

test('erro de disco vira DISCO_INDISPONIVEL, com mensagem e causa', async (t) => {
  const dir = await projeto(t);
  await criar(dir, 'A', 'gestor');
  falhar(t, 'readFile', nomeado('fila.json'));
  for (const acao of [() => lerFila(dir), () => criar(dir, 'B', 'gestor')]) {
    await assert.rejects(acao(), (falha) => {
      assert.equal(falha.code, 'DISCO_INDISPONIVEL');
      assert.match(falha.message, /disco/);
      assert.equal(falha.cause.code, 'EACCES');
      return true;
    });
  }
});

test('pedidos ilegíveis: desiste em menos de 4 s sem apagar o que outro salvou', async (t) => {
  const dir = await projeto(t);
  await criar(dir, 'A', 'gestor');
  const pedidos = await ler(dir, 'pedidos.jsonl');
  const codigo = `import { criar } from ${JSON.stringify(FILA)};
    await criar(process.argv[1], 'de outro', 'agente');`;
  let outro;
  const desfazer = falhar(t, 'readFile', nomeado('pedidos.jsonl'),
    { antes: () => { outro ??= processo(codigo, dir); } });
  const inicio = Date.now();
  await assert.rejects(criar(dir, 'B', 'gestor'), erro('DISCO_INDISPONIVEL'));
  assert.ok(Date.now() - inicio < 4000, `levou ${Date.now() - inicio} ms`);
  await outro;
  assert.deepEqual((await lerFila(dir)).features.map((f) => f.titulo), ['A', 'de outro']);
  desfazer();
  assert.equal(await ler(dir, 'pedidos.jsonl'), pedidos);
});

test('falhas persistentes em vários pontos somam no máximo 3 s de tentativas', async (t) => {
  const dir = await projeto(t);
  await criar(dir, 'A', 'gestor');
  const { pedido, id } = await pedirAprovacao(dir, (await lerFila(dir)).features[0].id, 'entrega');
  const filaBoa = await ler(dir, 'fila.json');
  for (const agir of [() => criar(dir, 'B', 'gestor'), () => responder(dir, id, 'aprovar', 'gestor', pedido)]) {
    const desfazer = ['appendFile', 'truncate', 'rename', 'rm'].map((funcao) => {
      let renomeou = false;
      // o primeiro rename grava a fila; o seguinte, o de desfazer, já falha
      return falhar(t, funcao, funcao !== 'rename'
        ? (alvo) => /pedidos\.jsonl$|\.trava$/.test(alvo) || (funcao !== 'appendFile' && nomeado('decisoes.md')(alvo))
        : () => renomeou || !(renomeou = true));
    });
    const inicio = Date.now();
    await assert.rejects(agir(), erro('DISCO_INDISPONIVEL'));
    assert.ok(Date.now() - inicio < 3000, `levou ${Date.now() - inicio} ms`);
    desfazer.forEach((voltar) => voltar());
    await rm(arquivo(dir, '.trava'), { force: true });
    await writeFile(arquivo(dir, 'fila.json'), filaBoa);
  }
});

for (const [caso, perder] of [
  ['outro tomou a trava', (dir) => writeFile(arquivo(dir, '.trava'), '789-cccccccccccc')],
  ['a trava venceu', (dir) => utimes(arquivo(dir, '.trava'), new Date(0), new Date(0))],
]) {
  test(`sem a trava não se desfaz nada: ${caso}`, async (t) => {
    const dir = await projeto(t);
    await criar(dir, 'A', 'gestor');
    const deOutro = '{"versao":1,"features":[]}';
    let pedidos;
    falhar(t, 'appendFile', nomeado('pedidos.jsonl'), {
      code: 'ENOSPC',
      antes: async (original, alvo) => {
        await original(alvo, 'linha de outro\n');
        pedidos = await ler(dir, 'pedidos.jsonl');
        await writeFile(arquivo(dir, 'fila.json'), deOutro);
        await perder(dir);
      },
    });
    await assert.rejects(criar(dir, 'B', 'gestor'), erro('DISCO_INDISPONIVEL'));
    assert.equal(await ler(dir, 'fila.json'), deOutro);
    assert.equal(await ler(dir, 'pedidos.jsonl'), pedidos);
  });
}

for (const nome of ['decisoes.md', 'pedidos.jsonl']) {
  test(`resposta que falha em ${nome} depois de perder a trava não mexe no que é de outro`, async (t) => {
    const dir = await projeto(t);
    const { id } = await criar(dir, 'A', 'agente');
    await pedirAprovacao(dir, id, 'entrega');
    let deOutro;
    falhar(t, 'appendFile', nomeado(nome), {
      code: 'ENOSPC',
      antes: async (original) => {
        for (const alvo of TRES) await original(arquivo(dir, alvo), 'de outro\n');
        deOutro = await estadoDe(dir);
        await writeFile(arquivo(dir, '.trava'), '789-cccccccccccc');
      },
    });
    await assert.rejects(doGestor(dir, id, 'aprovar'), erro('DISCO_INDISPONIVEL'));
    assert.deepEqual(await estadoDe(dir), deOutro);
  });
}

// Encena, passo a passo, a corrida que o sorteio de horários quase nunca acerta.
test('quem viu a trava abandonada não apaga a trava nova de outro', async (t) => {
  const dir = await projeto(t);
  const velha = '123-aaaaaaaaaaaa';
  const nova = '789-cccccccccccc';
  await deixarTravaVelha(dir, '.trava', velha);
  await writeFile(arquivo(dir, `.trava.${velha}`), '456-bbbbbbbbbbbb'); // outro a está tomando
  let entrou = false;
  const espera = comTrava(dir, () => { entrou = true; });

  await setTimeout(200);
  assert.equal(await readFile(arquivo(dir, '.trava'), 'utf8'), velha);
  await writeFile(arquivo(dir, '.trava'), nova); // o outro ficou com a trava
  await rm(arquivo(dir, `.trava.${velha}`));
  await setTimeout(200);
  assert.equal(entrou, false);
  assert.equal(await readFile(arquivo(dir, '.trava'), 'utf8'), nova);

  await rm(arquivo(dir, '.trava'));
  await espera;
  assert.equal(entrou, true);
});

test('soltar não apaga a trava que passou a ser de outro', async (t) => {
  const dir = await projeto(t);
  await comTrava(dir, () => writeFile(arquivo(dir, '.trava'), '789-cccccccccccc'));
  assert.equal(await readFile(arquivo(dir, '.trava'), 'utf8'), '789-cccccccccccc');
});

test('sobras de quem morreu ao tomar uma trava abandonada não travam a fila', async (t) => {
  const dir = await projeto(t);
  await deixarTravaVelha(dir, '.trava', '');
  await criar(dir, 'A', 'agente');
  await deixarTravaVelha(dir);
  await deixarTravaVelha(dir, '.trava.123-aaaaaaaaaaaa', '456-bbbbbbbbbbbb');
  await disputar(dir);
  assert.deepEqual((await readdir(path.join(dir, 'forge'))).sort(), ['fila.json']);
});

test('trava ocupada: espera 3 s e desiste sem tomar a trava', async (t) => {
  const dir = await projeto(t);
  await mkdir(path.join(dir, 'forge'));
  await writeFile(arquivo(dir, '.trava'), '123-aaaaaaaaaaaa');
  const inicio = Date.now();
  await assert.rejects(comTrava(dir, () => assert.fail('entrou')), erro('FILA_OCUPADA'));
  assert.ok(Date.now() - inicio >= 3000);
  assert.equal(await readFile(arquivo(dir, '.trava'), 'utf8'), '123-aaaaaaaaaaaa');
});

const titulos = async (dir) => (await pedidosNovos(dir)).map((p) => p.titulo);

async function criarVarios(dir, ...nomes) {
  for (const nome of nomes) await criar(dir, nome, 'gestor');
}

test('devolvidos voltam na ordem, antes dos que ainda não foram lidos', async (t) => {
  const dir = await projeto(t);
  await criarVarios(dir, 'A', 'B', 'C');
  const lidos = await pedidosNovos(dir);
  await criarVarios(dir, 'D');

  await devolverPedidos(dir, lidos.slice(1));
  assert.deepEqual(await titulos(dir), ['B', 'C', 'D']);
  assert.deepEqual(await titulos(dir), []);
});

test('devolver depois de outro leitor não repete o que ele recebeu', async (t) => {
  const dir = await projeto(t);
  await criarVarios(dir, 'A', 'B');
  const meus = await pedidosNovos(dir);
  await criarVarios(dir, 'C');
  assert.deepEqual(await titulos(dir), ['C']);
  await criarVarios(dir, 'D');

  await devolverPedidos(dir, meus);
  assert.deepEqual(await titulos(dir), ['A', 'B', 'D']);
  assert.deepEqual(await titulos(dir), []);
});

test('devolver o que já foi devolvido não duplica; nada a devolver não cria arquivos', async (t) => {
  const dir = await projeto(t);
  await devolverPedidos(dir, []);
  await assert.rejects(readdir(path.join(dir, 'forge')), erro('ENOENT'));

  await criarVarios(dir, 'A');
  const lidos = await pedidosNovos(dir);
  await devolverPedidos(dir, lidos);
  await devolverPedidos(dir, lidos);
  assert.deepEqual(await titulos(dir), ['A']);
});

test('devolução que não grava falha sem mexer no que os outros já leram', async (t) => {
  const dir = await projeto(t);
  await criarVarios(dir, 'A', 'B');
  const meus = await pedidosNovos(dir);
  await criarVarios(dir, 'C');
  await pedidosNovos(dir);
  const desfazer = falhar(t, 'rename', (de, para) => path.basename(String(para)) === 'pedidos.jsonl');

  await assert.rejects(devolverPedidos(dir, meus), erro('DISCO_INDISPONIVEL'));
  assert.deepEqual(await titulos(dir), []);
  desfazer();
  await devolverPedidos(dir, meus);
  assert.deepEqual(await titulos(dir), ['A', 'B']);
});

test('nada por ler: responde sem esperar a trava', async (t) => {
  const dir = await projeto(t);
  await criarVarios(dir, 'A');
  await pedidosNovos(dir);
  await deixarTrava(dir);
  const inicio = Date.now();
  assert.deepEqual(await pedidosNovos(dir), []);
  assert.ok(Date.now() - inicio < 500);
});

test('pedidosNovos aceita esperar menos pela trava', async (t) => {
  const dir = await projeto(t);
  await criarVarios(dir, 'A');
  await deixarTrava(dir);
  const inicio = Date.now();
  await assert.rejects(pedidosNovos(dir, { espera: 300 }), erro('FILA_OCUPADA'));
  assert.ok(Date.now() - inicio < 1500);
});

// Morre sem desfazer nada na hora de trocar `nome` pela `vez`-ésima vez.
const morrerAoDevolver = (dir, pedidos, nome, vez) => processo(`
  import fsp from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  const [dir, pedidos, nome, vez] = process.argv.slice(1);
  const original = fsp.rename;
  let faltam = Number(vez);
  fsp.rename = (de, para) => (para.endsWith(nome) && --faltam === 0
    ? process.exit(0) : original(de, para));
  syncBuiltinESMExports();
  const { devolverPedidos } = await import(${JSON.stringify(FILA)});
  await devolverPedidos(dir, JSON.parse(pedidos));
  process.exit(1);
`, dir, JSON.stringify(pedidos), nome, vez);

test('devolução interrompida no meio repete, nunca perde', async (t) => {
  for (const [nome, vez] of [['pedidos.jsonl', 1], ['.cursor', 2]]) {
    const dir = await projeto(t);
    await criarVarios(dir, 'A', 'B');
    const meus = await pedidosNovos(dir);
    await criarVarios(dir, 'C');
    await pedidosNovos(dir);

    await morrerAoDevolver(dir, meus, nome, vez);
    await rm(arquivo(dir, '.trava'));
    assert.deepEqual((await titulos(dir)).sort(), ['A', 'B', 'C'], nome);
  }
});

test('só o cursor final falhar não é erro: os pedidos já voltaram', async (t) => {
  const dir = await projeto(t);
  await criarVarios(dir, 'A', 'B');
  const meus = await pedidosNovos(dir);
  let trocas = 0;
  const desfazer = falhar(t, 'rename', (de, para) => String(para).endsWith('.cursor')
    && (trocas += 1) > 1);

  await devolverPedidos(dir, meus);
  desfazer();
  assert.deepEqual(await titulos(dir), ['A', 'B']);
});
