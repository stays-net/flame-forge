import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { decisao, relato } from '../src/decisoes.mjs';
import { lerEntrada } from '../src/entrada.mjs';
import { criar, definirDados, lerFila, pedidosNovos, pedirAprovacao, relatar, responder } from '../src/fila.mjs';

const rodar = promisify(execFile);
const FILA = new URL('../src/fila.mjs', import.meta.url).href;
const semLinks = process.platform === 'win32' && 'criar link no Windows exige privilégio';
const HORA = String.raw`\d{4}-\d{2}-\d{2} \d{2}:\d{2}`;
const QUANDO = new Date(2026, 2, 5, 7, 9); // no fuso da máquina
const FEATURE = { id: 'f-1', titulo: 'Relatório', dados: 'consulta' };
const APROVADO = { autor: 'agente', tipo: 'aprovar', etapa: 'plano' };
const INICIO = '- 2026-03-05 07:09 · Relatório (f-1) · ';

async function projeto(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'decisoes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const arquivo = (dir, nome = 'decisoes.md') => path.join(dir, 'forge', nome);
const ler = (dir, nome) => readFile(arquivo(dir, nome), 'utf8');

async function esperando(dir, titulo = 'Relatório', qual = 'plano') {
  const { id } = await criar(dir, titulo, 'agente');
  await definirDados(dir, id, 'consulta');
  return pedirAprovacao(dir, id, qual);
}

const peloChat = (dir, id, resposta, comentario) => responder(dir, id, resposta, 'agente', null, comentario);

// ---------- formato

test('cada combinação de resposta, etapa, dados e origem', () => {
  const casos = [
    [{}, {}, 'plano: aprovado · só consulta · pelo chat'],
    [{ dados: 'altera' }, { tipo: 'ajustar', etapa: 'entrega', autor: 'gestor' },
      'entrega: ajuste pedido · altera dados · pelo painel'],
    [{ dados: null }, { tipo: 'ajustar' }, 'plano: ajuste pedido · dados não declarados · pelo chat'],
  ];
  for (const [feature, resposta, fim] of casos) {
    assert.equal(decisao({ ...FEATURE, ...feature }, { ...APROVADO, ...resposta }, QUANDO), `${INICIO}${fim}\n`);
  }
});

test('comentário e relato ficam recuados embaixo do item', () => {
  assert.equal(decisao(FEATURE, { ...APROVADO, comentario: 'Pode seguir' }, QUANDO),
    `${INICIO}plano: aprovado · só consulta · pelo chat\n      Pode seguir\n`);
  assert.equal(relato(FEATURE, 'Tudo certo.\n\nFaltou um teste.', QUANDO),
    `${INICIO}relato do Revisor\n      Tudo certo.\n\n      Faltou um teste.\n`);
});

test('texto livre não cria título, item nem linha fora do recuo', () => {
  for (const quebra of ['\n', '\r\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029']) {
    const texto = ['ok', '## x', '- 2026-01-01 00:00 · falso', '===', '---'].join(quebra);
    const [, ...linhas] = relato(FEATURE, texto, QUANDO).trimEnd().split('\n');
    assert.deepEqual(linhas, ['ok', '## x', '- 2026-01-01 00:00 · falso', '===', '---'].map((l) => `      ${l}`));
  }
  const comTag = relato(FEATURE, String.raw`<h1>x</h1> \<li> \\<li> 1 < 2 a<3`, QUANDO).split('\n')[1];
  assert.equal(comTag.trim(), String.raw`\<h1>x\</h1> \<li> \\\<li> 1 < 2 a<3`);
  assert.equal(relato(FEATURE, 'a\u001b[31mb\u0000', QUANDO).split('\n')[1], '      a[31mb');
});

test('título editado à mão com quebra de linha continua em uma linha', () => {
  const linha = relato({ ...FEATURE, titulo: 'A\n## B\u2028- C <h1>' }, 'x', QUANDO).split('\n')[0];
  assert.equal(linha, String.raw`- 2026-03-05 07:09 · A ## B - C \<h1> (f-1) · relato do Revisor`);
});

// ---------- texto pela entrada padrão

// Conta os pedaços pedidos, para saber se a leitura parou.
function entrada(...pedacos) {
  const lida = { pedidos: 0 };
  lida[Symbol.asyncIterator] = async function* ler() {
    for (const pedaco of pedacos) {
      lida.pedidos += 1;
      yield Buffer.from(pedaco);
    }
  };
  return lida;
}

test('entrada: UTF-8, mesmo com um caractere partido entre dois pedaços', async () => {
  const bytes = Buffer.from('ação 😀');
  for (let i = 1; i < bytes.length; i += 1) {
    assert.equal(await lerEntrada(entrada(bytes.subarray(0, i), bytes.subarray(i))), 'ação 😀');
  }
  assert.equal(await lerEntrada(entrada('\ufeffcom BOM')), 'com BOM');
  assert.equal(await lerEntrada(entrada()), '');
  for (const ruim of [[Buffer.from([0x61, 0xe7, 0xe3, 0x6f])], [Buffer.from([0x61, 0xc3])]]) {
    await assert.rejects(lerEntrada(entrada(...ruim)), { code: 'VALOR_INVALIDO', message: /UTF-8/ });
  }
});

test('entrada: 4.000 caracteres passam, com a quebra do heredoc; acima disso para de ler', async () => {
  assert.equal(await lerEntrada(entrada('😀'.repeat(4000), '\n')), `${'😀'.repeat(4000)}\n`);
  for (const [pedaco, limite] of [['a'.repeat(1000), 5], [' '.repeat(1000), 30]]) {
    const lida = entrada(...Array(100).fill(pedaco));
    await assert.rejects(lerEntrada(lida), { code: 'VALOR_INVALIDO', message: /até 4\.000 caracteres/ });
    assert.ok(lida.pedidos <= limite, `leu ${lida.pedidos}`);
  }
});

test('entrada que é o terminal: diz o que fazer, sem ler', async () => {
  const lida = Object.assign(entrada('x'), { isTTY: true });
  await assert.rejects(lerEntrada(lida), { code: 'VALOR_INVALIDO', message: /terminal.*<<'FIM'/ });
  assert.equal(lida.pedidos, 0);
});

// ---------- gravação

test('aprovar pelo painel grava uma linha e um pedido', async (t) => {
  const dir = await projeto(t);
  const { id, pedido } = await esperando(dir);
  await responder(dir, id, 'aprovar', 'gestor', pedido);
  assert.match(await ler(dir), new RegExp(
    `^- ${HORA} · Relatório \\(${id}\\) · plano: aprovado · só consulta · pelo painel\n$`));
  assert.deepEqual((await pedidosNovos(dir)).map((p) => p.tipo), ['aprovar']);
});

test('responder pelo chat grava uma linha, muda a fila e não gera pedido', async (t) => {
  const dir = await projeto(t);
  const { id } = await esperando(dir);
  const aprovada = await peloChat(dir, id, 'aprovar', '  Pode seguir\n## x  ');
  assert.deepEqual([aprovada.estado, aprovada.aguarda, aprovada.etapas.plano], ['andamento', null, 'concluida']);
  await pedirAprovacao(dir, id, 'entrega');
  await peloChat(dir, id, 'ajustar');
  assert.match(await ler(dir), new RegExp(
    `^- ${HORA} · Relatório \\(${id}\\) · plano: aprovado · só consulta · pelo chat\n      Pode seguir\n      ## x\n`
    + `- ${HORA} · Relatório \\(${id}\\) · entrega: ajuste pedido · só consulta · pelo chat\n$`));
  assert.deepEqual(await pedidosNovos(dir), []);
  assert.deepEqual((await readdir(path.join(dir, 'forge'))).sort(), ['decisoes.md', 'fila.json']);
});

test('sem nada esperando, sem dados ou com texto inválido: erro e nada gravado', async (t) => {
  const dir = await projeto(t);
  const parada = await criar(dir, 'Parada', 'agente');
  const semDados = await criar(dir, 'Sem dados', 'agente');
  await pedirAprovacao(dir, semDados.id, 'plano');
  const antes = await ler(dir, 'fila.json');
  const longo = 'a'.repeat(4001);
  const casos = [
    [() => peloChat(dir, parada.id, 'aprovar', 'ok'), 'NADA_A_RESPONDER'],
    [() => peloChat(dir, semDados.id, 'aprovar', 'ok'), 'FALTA_DADOS'],
    [() => peloChat(dir, semDados.id, 'ajustar', longo), 'VALOR_INVALIDO'],
    [() => relatar(dir, parada.id, longo), 'VALOR_INVALIDO'],
    [() => relatar(dir, parada.id, ' \n '), 'VALOR_INVALIDO'],
    [() => relatar(dir, parada.id, undefined), 'VALOR_INVALIDO'],
    [() => relatar(dir, 'f-nada', 'ok'), 'FEATURE_INEXISTENTE'],
  ];
  for (const [agir, code] of casos) await assert.rejects(agir(), { code });
  assert.equal(await ler(dir, 'fila.json'), antes);
  assert.deepEqual(await readdir(path.join(dir, 'forge')), ['fila.json']);
});

test('relato de até 4.000 caracteres entra sem mexer na fila nem gerar pedido', async (t) => {
  const dir = await projeto(t);
  const { id } = await criar(dir, 'Relatório', 'agente');
  const antes = await ler(dir, 'fila.json');
  const texto = '😀'.repeat(4000); // conta caracteres, não unidades de 16 bits
  assert.equal((await relatar(dir, id, texto)).id, id);
  assert.match(await ler(dir), new RegExp(`^- ${HORA} · Relatório \\(${id}\\) · relato do Revisor\n      ${texto}\n$`, 'u'));
  assert.equal(await ler(dir, 'fila.json'), antes);
  assert.deepEqual(await pedidosNovos(dir), []);
});

test('o que o cliente escreveu no arquivo é preservado', async (t) => {
  const dir = await projeto(t);
  const { id } = await esperando(dir);
  for (const [doCliente, separador] of [['# Minhas decisões\r\n\r\nTexto meu, sem fim de linha', '\n'], ['nota\n', ''], ['', '']]) {
    await writeFile(arquivo(dir), doCliente);
    await relatar(dir, id, 'ok');
    const texto = await ler(dir);
    assert.ok(texto.startsWith(`${doCliente}${separador}- `), texto);
    assert.equal(texto.slice(doCliente.length + separador.length).split('\n').length, 3);
  }
});

test('decisoes.md que é um link é recusado, alvo intacto', { skip: semLinks }, async (t) => {
  const dir = await projeto(t);
  const fora = await projeto(t);
  const { id, pedido } = await esperando(dir);
  const antes = await ler(dir, 'fila.json');
  const alvo = path.join(fora, 'alvo.md');
  await writeFile(alvo, 'meu');
  for (const destino of [alvo, path.join(fora, 'nao-existe.md')]) {
    await symlink(destino, arquivo(dir));
    for (const agir of [() => responder(dir, id, 'aprovar', 'gestor', pedido), () => peloChat(dir, id, 'aprovar'),
      () => relatar(dir, id, 'ok')]) {
      await assert.rejects(agir(), { code: 'LINK_RECUSADO', message: /forge\/decisoes\.md é um link/ });
    }
    await rm(arquivo(dir));
  }
  assert.equal(await readFile(alvo, 'utf8'), 'meu');
  assert.deepEqual(await readdir(fora), ['alvo.md']);
  assert.equal(await ler(dir, 'fila.json'), antes);
});

test('20 respostas ao mesmo tempo dão 20 linhas', async (t) => {
  const dir = await projeto(t);
  await mkdir(path.join(dir, 'forge'));
  await writeFile(arquivo(dir), 'nota do cliente');
  const ids = [];
  for (let i = 0; i < 20; i += 1) ids.push((await esperando(dir, `F${i}`)).id);
  const codigo = `import { responder } from ${JSON.stringify(FILA)};
    await responder(process.argv[1], process.argv[2], 'aprovar', 'agente', null, 'ok');`;
  await Promise.all(ids.map((id) => rodar(process.execPath, ['--input-type=module', '-e', codigo, dir, id])));
  const linhas = (await ler(dir)).trimEnd().split('\n');
  assert.equal(linhas.shift(), 'nota do cliente');
  assert.equal(linhas.length, 40);
  assert.deepEqual(linhas.filter((l) => l.startsWith('- ')).map((l) => /\((f-\w+)\)/.exec(l)[1]).sort(), [...ids].sort());
  assert.ok((await lerFila(dir)).features.every((f) => f.estado === 'andamento'));
});
