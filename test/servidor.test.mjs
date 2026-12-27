import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fsp from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { criar, definirDados, devolverPedidos, lerFila, pedidosNovos, pedirAprovacao } from '../src/fila.mjs';
import { iniciar } from '../src/servidor.mjs';

const CODIGO = 'codigo-da-pagina';
const CODIGO_HOOK = 'codigo-do-hook';
const MB = 1024 * 1024;

async function projeto(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'painel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function ligar(t, dir, extras) {
  const pasta = dir ?? await projeto(t);
  const servidor = await iniciar({ dir: pasta, porta: 0, codigo: CODIGO, codigoHook: CODIGO_HOOK, ...extras });
  t.after(() => servidor.fechar());
  return { ...servidor, dir: pasta, cookie: `forge_${servidor.porta}=${CODIGO}` };
}

// node:http: o fetch não deixa forjar Host nem mandar caminho com ../.
function pedir({ porta }, { metodo = 'GET', caminho = '/', cabecalhos = {}, corpo } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: cabecalhos, agent: false,
    }, async (res) => {
      const partes = [];
      for await (const parte of res) partes.push(parte);
      resolve({ status: res.statusCode, cabecalhos: res.headers, texto: Buffer.concat(partes).toString() });
    });
    req.on('error', reject);
    req.end(corpo);
  });
}

const abrir = (servidor, caminho, extras) => pedir(servidor,
  { caminho, cabecalhos: { cookie: servidor.cookie, ...extras } });

async function agir(servidor, corpo, extras = {}) {
  const resposta = await pedir(servidor, {
    metodo: 'POST',
    caminho: '/fila',
    cabecalhos: { cookie: servidor.cookie, origin: servidor.url, ...extras },
    corpo: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  });
  let json = null;
  try {
    json = JSON.parse(resposta.texto);
  } catch {
    // recusa em texto
  }
  return { ...resposta, json };
}

const avisar = (servidor, corpo, cabecalhos = { 'x-forge': CODIGO_HOOK }) => pedir(servidor, {
  metodo: 'POST', caminho: '/hook', cabecalhos,
  corpo: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
});

const inicioDeAgente = (extras) => ({ session_id: 's1', hook_event_name: 'SubagentStart',
  agent_id: 'a1', agent_type: 'revisor', ...extras });

// Conexão ao vivo: guarda cada quadro com a hora e espera pelo que satisfaz a condição.
function ouvir(t, servidor) {
  return new Promise((resolve, reject) => {
    const quadros = [];
    let acordar = () => {};
    const req = http.get({ host: '127.0.0.1', port: servidor.porta, path: '/ao-vivo', agent: false,
      headers: { cookie: servidor.cookie } }, (res) => {
      let resto = '';
      const fim = new Promise((acabou) => { res.on('close', acabou); });
      res.on('error', () => {});
      res.setEncoding('utf8');
      res.on('data', (texto) => {
        const partes = (resto + texto).split('\n\n');
        resto = partes.pop();
        for (const parte of partes) {
          assert.match(parte, /^data: /);
          quadros.push({ em: performance.now(), dados: JSON.parse(parte.slice(6)) });
        }
        acordar();
      });
      const ate = async (condicao, prazo = 2000) => {
        const limite = performance.now() + prazo;
        for (;;) {
          const achado = quadros.find(({ dados }) => condicao(dados));
          if (achado) return achado.dados;
          const resta = limite - performance.now();
          assert.ok(resta > 0, `nenhum quadro esperado em ${prazo} ms`);
          let relogio;
          await new Promise((pronto) => {
            acordar = pronto;
            relogio = setTimeout(pronto, resta);
          });
          clearTimeout(relogio);
        }
      };
      resolve({ res, quadros, ate, fim, sair: () => req.destroy() });
    });
    req.on('error', reject);
    t.after(() => req.destroy());
  });
}

const temAgente = (id) => ({ retrato }) => retrato.sessoes.some(
  (sessao) => sessao.agentes.some((agente) => agente.id === id));

const arquivoEventos = (dir) => path.join(dir, 'forge', 'eventos.jsonl');
const linhasDe = async (dir) => (await readFile(arquivoEventos(dir), 'utf8')).split('\n').filter(Boolean);
const evento = (extras) => JSON.stringify({ t: Date.now(), tipo: 'SubagentStart', sessao: 's1',
  agente: 'a1', agenteTipo: 'revisor', tool: null, arquivo: null, alvo: null, pergunta: false,
  segundoPlano: false, motivo: null, ...extras });

async function gravarEventos(dir, texto) {
  await mkdir(path.join(dir, 'forge'), { recursive: true });
  await writeFile(arquivoEventos(dir), texto);
}

// --- acesso ---

test('código na URL grava o cookie e redireciona', async (t) => {
  const servidor = await ligar(t);
  const { status, cabecalhos } = await pedir(servidor, { caminho: `/?c=${CODIGO}` });
  assert.equal(status, 303);
  assert.equal(cabecalhos.location, '/');
  assert.deepEqual(cabecalhos['set-cookie'], [`${servidor.cookie}; HttpOnly; SameSite=Strict; Path=/`]);
  assert.equal(cabecalhos['referrer-policy'], 'no-referrer');
  assert.equal(cabecalhos['cache-control'], 'no-store');
  assert.equal((await abrir(servidor, '/')).status, 200);
});

test('código com caracteres especiais funciona da URL ao cookie', async (t) => {
  const codigo = 'a;b=c d%é';
  const servidor = await iniciar({ dir: await projeto(t), porta: 0, codigo, codigoHook: CODIGO_HOOK });
  t.after(() => servidor.fechar());
  const { cabecalhos } = await pedir(servidor, { caminho: `/?c=${encodeURIComponent(codigo)}` });
  const cookie = cabecalhos['set-cookie'][0].split(';')[0];
  assert.equal((await pedir(servidor, { cabecalhos: { cookie } })).status, 200);
});

test('código errado, vazio ou ausente recebe 401 e nenhum cookie', async (t) => {
  const servidor = await ligar(t);
  const nome = `forge_${servidor.porta}`;
  const casos = [
    { caminho: '/?c=errado' },
    { caminho: '/?c=' },
    { caminho: '/?c=errado', cabecalhos: { cookie: servidor.cookie } },
    { caminho: '/' },
    { caminho: '/ao-vivo' },
    { caminho: '/app.js' },
    { caminho: '/nao-existe' },
    { caminho: `/app.js?c=${CODIGO}` },
    { cabecalhos: { cookie: `${nome}=errado` } },
    { cabecalhos: { cookie: `${nome}=` } },
    { cabecalhos: { cookie: `${nome}=%` } },
    { cabecalhos: { cookie: `outro=${CODIGO}` } },
    { cabecalhos: { 'x-forge': CODIGO_HOOK } },
    { metodo: 'POST', caminho: '/fila', cabecalhos: { origin: servidor.url }, corpo: '{}' },
  ];
  for (const caso of casos) {
    const { status, cabecalhos } = await pedir(servidor, caso);
    assert.equal(status, 401, JSON.stringify(caso));
    assert.equal(cabecalhos['set-cookie'], undefined);
  }
});

test('Host de fora recebe 421 em toda rota, mesmo com os códigos certos', async (t) => {
  const servidor = await ligar(t);
  const { porta } = servidor;
  for (const host of ['malvado.com', `malvado.com:${porta}`, '127.0.0.1', `127.0.0.1:${porta + 1}`,
    `127.0.0.1:${porta}.malvado.com`]) {
    for (const [metodo, caminho] of [['GET', '/'], ['GET', `/?c=${CODIGO}`], ['GET', '/ao-vivo'],
      ['POST', '/fila'], ['POST', '/hook']]) {
      const { status } = await pedir(servidor, { metodo, caminho, corpo: metodo === 'POST' ? '{}' : undefined,
        cabecalhos: { host, cookie: servidor.cookie, origin: servidor.url, 'x-forge': CODIGO_HOOK } });
      assert.equal(status, 421, `${host} ${metodo} ${caminho}`);
    }
  }
  assert.equal((await abrir(servidor, '/', { host: `localhost:${porta}` })).status, 200);
});

test('Origin errado ou ausente em /fila recebe 403 e nada muda', async (t) => {
  const servidor = await ligar(t);
  const corpo = { acao: 'criar', titulo: 'Invasora' };
  for (const origin of ['http://malvado.com', 'null', `https://127.0.0.1:${servidor.porta}`,
    `http://127.0.0.1:${servidor.porta + 1}`]) {
    assert.equal((await agir(servidor, corpo, { origin })).status, 403, origin);
  }
  const semOrigin = await pedir(servidor, { metodo: 'POST', caminho: '/fila',
    cabecalhos: { cookie: servidor.cookie }, corpo: JSON.stringify(corpo) });
  assert.equal(semOrigin.status, 403);
  assert.deepEqual((await lerFila(servidor.dir)).features, []);
  const local = await agir(servidor, corpo, { origin: `http://localhost:${servidor.porta}` });
  assert.equal(local.status, 200);
});

test('Origin de fora também é recusado na leitura', async (t) => {
  const servidor = await ligar(t);
  assert.equal((await abrir(servidor, '/ao-vivo', { origin: 'http://localhost:3000' })).status, 403);
});

test('hook sem o cabeçalho certo recebe 401 e não registra nada', async (t) => {
  const servidor = await ligar(t);
  for (const cabecalhos of [{}, { 'x-forge': 'errado' }, { 'x-forge': CODIGO },
    { cookie: servidor.cookie, origin: servidor.url }]) {
    assert.equal((await avisar(servidor, inicioDeAgente(), cabecalhos)).status, 401);
  }
  const { ate } = await ouvir(t, servidor);
  assert.deepEqual((await ate(() => true)).retrato, { sessoes: [] });
});

test('respostas trazem a política de conteúdo e nenhum cabeçalho CORS', async (t) => {
  const servidor = await ligar(t);
  const respostas = [
    await abrir(servidor, '/'),
    await pedir(servidor),
    await avisar(servidor, {}),
    await agir(servidor, { acao: 'criar', titulo: 'Uma' }),
    await pedir(servidor, { metodo: 'OPTIONS', caminho: '/fila',
      cabecalhos: { origin: 'http://malvado.com', 'access-control-request-method': 'POST' } }),
  ];
  for (const { cabecalhos } of respostas) {
    assert.equal(cabecalhos['content-security-policy'], "default-src 'self'; "
      + "style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:");
    assert.equal(cabecalhos['x-content-type-options'], 'nosniff');
    assert.deepEqual(Object.keys(cabecalhos).filter((nome) => nome.startsWith('access-control')), []);
  }
});

test('não inicia sem os dois códigos', async (t) => {
  const dir = await projeto(t);
  await assert.rejects(iniciar({ dir, porta: 0, codigo: '', codigoHook: CODIGO_HOOK }), TypeError);
  await assert.rejects(iniciar({ dir, porta: 0, codigo: CODIGO }), TypeError);
});

// --- arquivos ---

test('página inicial é servida como HTML', async (t) => {
  const { status, cabecalhos, texto } = await abrir(await ligar(t), '/');
  assert.equal(status, 200);
  assert.equal(cabecalhos['content-type'], 'text/html; charset=utf-8');
  assert.match(texto, /<title>.+<\/title>/);
});

test('todo módulo que a página importa é servido', async (t) => {
  const servidor = await ligar(t);
  const { texto } = await abrir(servidor, '/app.js');
  const modulos = [...texto.matchAll(/from '\.(\/[\w-]+\.js)'/g)].map((m) => m[1]);
  assert.ok(modulos.includes('/igualar.js'));
  for (const modulo of modulos) {
    const resposta = await abrir(servidor, modulo);
    assert.equal(resposta.status, 200, modulo);
    assert.match(resposta.cabecalhos['content-type'], /^text\/javascript/);
  }
});

test('caminho com ../ ou fora da lista → 404', async (t) => {
  const servidor = await ligar(t);
  for (const caminho of ['/../package.json', '/..%2fpackage.json', '/web/../../package.json',
    '/index.html', '/src/servidor.mjs', '/constructor', '/hook', '/fila', '//', 'http://malvado.com/']) {
    assert.equal((await abrir(servidor, caminho)).status, 404, caminho);
  }
});

// --- hook ---

test('arquivo da lista que falta no disco → 404', async (t) => {
  const servidor = await ligar(t);
  const original = fsp.readFile;
  const { mock } = t.mock.method(fsp, 'readFile', async (alvo, ...resto) => {
    if (String(alvo).endsWith('/logo.svg')) throw Object.assign(new Error('não há'), { code: 'ENOENT' });
    return original(alvo, ...resto);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.restore();
    syncBuiltinESMExports();
  });
  const { status, texto } = await abrir(servidor, '/logo.svg');
  assert.deepEqual([status, texto], [404, 'Não encontrado.']);
  assert.equal((await abrir(servidor, '/estilo.css')).status, 200);
});

test('hook autorizado devolve 200 {} e o agente aparece ao vivo', async (t) => {
  const servidor = await ligar(t);
  const { ate, res } = await ouvir(t, servidor);
  assert.match(res.headers['content-type'], /^text\/event-stream/);
  const primeiro = await ate(() => true);
  assert.deepEqual(Object.keys(primeiro), ['agora', 'retrato', 'fila', 'naoLidos']);
  assert.ok(Math.abs(Date.now() - primeiro.agora) < 5000);
  assert.deepEqual(primeiro.fila, { versao: 1, features: [] });

  const { status, texto, cabecalhos } = await avisar(servidor, inicioDeAgente());
  assert.deepEqual([status, texto, cabecalhos['content-type']], [200, '{}', 'application/json; charset=utf-8']);
  await ate(temAgente('a1'));
});

test('hook malformado devolve 200', async (t) => {
  const servidor = await ligar(t);
  for (const corpo of ['', '{', 'null', '[]', '"texto"', '{}', '\u0000\ufffd',
    { session_id: 's1', hook_event_name: 'Desconhecido' },
    { session_id: { a: 1 }, hook_event_name: 'Stop' },
    { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: { a: 1 }, tool_input: 3 },
    { session_id: 's1', hook_event_name: 'SubagentStart', agent_id: ['x'] }]) {
    const { status, texto } = await avisar(servidor, corpo);
    assert.deepEqual([status, texto], [200, '{}'], JSON.stringify(corpo));
  }
  await avisar(servidor, inicioDeAgente({ session_id: 'boa' }));
  const { ate } = await ouvir(t, servidor);
  const { retrato } = await ate(temAgente('a1'));
  assert.deepEqual(retrato.sessoes.map((sessao) => sessao.id), ['boa']);
});

test('hook acima de 1 MB é descartado com 200', async (t) => {
  const servidor = await ligar(t);
  const grande = await avisar(servidor, inicioDeAgente({ agent_id: 'grande', extra: 'x'.repeat(MB) }));
  assert.deepEqual([grande.status, grande.texto], [200, '{}']);
  await avisar(servidor, inicioDeAgente({ agent_id: 'cabe', extra: 'x'.repeat(MB - 500) }));
  const { ate } = await ouvir(t, servidor);
  assert.equal(temAgente('grande')(await ate(temAgente('cabe'))), false);
});

test('hook responde sem esperar o disco', async (t) => {
  let soltar;
  const preso = new Promise((resolve) => { soltar = resolve; });
  const original = fsp.appendFile;
  const { mock } = t.mock.method(fsp, 'appendFile', async (...args) => {
    await preso;
    return original(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.restore();
    syncBuiltinESMExports();
  });
  const servidor = await ligar(t);
  const espera = new AbortController();
  const primeiro = await Promise.race([
    Promise.all([avisar(servidor, inicioDeAgente()), avisar(servidor, inicioDeAgente({ agent_id: 'a2' }))]),
    esperar(1500, 'travou', { signal: espera.signal }),
  ]);
  espera.abort();
  soltar();
  assert.notEqual(primeiro, 'travou');
  await servidor.fechar();
  assert.equal((await linhasDe(servidor.dir)).length, 2);
});

test('falha de disco não perde evento: entra na gravação seguinte', async (t) => {
  const servidor = await ligar(t);
  const original = fsp.appendFile;
  // Grava metade e falha, como um disco cheio.
  const { mock } = t.mock.method(fsp, 'appendFile', async (alvo, texto) => {
    await original(alvo, texto.slice(0, 20));
    throw Object.assign(new Error('falha injetada'), { code: 'ENOSPC' });
  });
  syncBuiltinESMExports();
  const restaurar = () => {
    mock.restore();
    syncBuiltinESMExports();
  };
  t.after(restaurar);
  assert.equal((await avisar(servidor, inicioDeAgente())).status, 200);
  while (!mock.callCount()) await esperar(5);
  await esperar(50);
  restaurar();
  await avisar(servidor, inicioDeAgente({ agent_id: 'a2' }));
  await servidor.fechar();
  assert.deepEqual((await linhasDe(servidor.dir)).map((linha) => JSON.parse(linha).agente), ['a1', 'a2']);
});

test('eventos.jsonl não contém o comando enviado', async (t) => {
  const servidor = await ligar(t);
  const segredo = 'conteudo-secreto';
  await avisar(servidor, { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: segredo });
  await avisar(servidor, { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Bash',
    tool_input: { command: segredo }, tool_response: { stdout: segredo } });
  await avisar(servidor, { session_id: 's1', hook_event_name: 'Stop', last_assistant_message: segredo });
  await servidor.fechar();
  assert.deepEqual((await linhasDe(servidor.dir)).map((linha) => JSON.parse(linha).tipo),
    ['UserPromptSubmit', 'PostToolUse', 'Stop']);
  assert.doesNotMatch(await readFile(arquivoEventos(servidor.dir), 'utf8'), new RegExp(segredo));
});

// --- histórico ---

test('reinício mostra o histórico', async (t) => {
  const primeiro = await ligar(t);
  await avisar(primeiro, inicioDeAgente());
  await primeiro.fechar();
  const segundo = await ligar(t, primeiro.dir);
  const { ate } = await ouvir(t, segundo);
  await ate(temAgente('a1'));
});

test('linha corrompida é pulada, e a última sem fim não estraga a próxima', async (t) => {
  const dir = await projeto(t);
  await gravarEventos(dir, [evento(), '{"t":1', 'null', '3', '{}', '{"t":1,"sessao":"x"}',
    evento({ agente: 'a2' }), '{"t":17'].join('\n'));
  const servidor = await ligar(t, dir);
  await avisar(servidor, inicioDeAgente({ agent_id: 'a3' }));
  await servidor.fechar();
  const { ate } = await ouvir(t, await ligar(t, dir));
  const { retrato } = await ate(temAgente('a3'));
  assert.deepEqual(retrato.sessoes.map(({ id, agentes }) => [id, agentes.map((a) => a.id)]),
    [['s1', ['a1', 'a2', 'a3']]]);
});

test('acima de 5 MB fica a metade mais nova, sem perder o que chega durante o corte', async (t) => {
  const dir = await projeto(t);
  const linhas = [];
  let bytes = 0;
  while (bytes <= 5 * MB) {
    linhas.push(evento({ tipo: 'PostToolUse', agente: `v${linhas.length}`, sessao: `s${linhas.length % 5}` }));
    bytes += linhas.at(-1).length + 1;
  }
  await gravarEventos(dir, `${linhas.join('\n')}\n`);
  const servidor = await ligar(t, dir);
  const novos = Array.from({ length: 40 }, (_, i) => `n${i}`);
  await Promise.all(novos.map((id) => avisar(servidor, inicioDeAgente({ agent_id: id }))));
  await servidor.fechar();

  const { size } = await stat(arquivoEventos(dir));
  assert.ok(size > 2.4 * MB && size < 2.6 * MB, `ficou com ${size}`);
  const ficaram = (await linhasDe(dir)).map((linha) => JSON.parse(linha).agente);
  const antigos = ficaram.filter((id) => id.startsWith('v'));
  assert.deepEqual(antigos, linhas.slice(-antigos.length).map((linha) => JSON.parse(linha).agente));
  assert.deepEqual(ficaram.filter((id) => id.startsWith('n')).sort(), [...novos].sort());
});

// --- fila ---

test('criar, mover e responder pela página', async (t) => {
  const servidor = await ligar(t);
  const { dir } = servidor;
  const a = await agir(servidor, { acao: 'criar', titulo: 'Primeira', autor: 'agente' });
  assert.equal(a.status, 200);
  assert.equal(a.json.titulo, 'Primeira');
  const b = await agir(servidor, { acao: 'criar', titulo: 'Segunda' });
  const movida = await agir(servidor, { acao: 'mover', id: b.json.id, posicao: 0, autor: 'agente' });
  assert.deepEqual([movida.status, movida.json.prioridade], [200, 0]);
  await definirDados(dir, b.json.id, 'consulta');
  const { pedido } = await pedirAprovacao(dir, b.json.id, 'plano');
  const aprovada = await agir(servidor, { acao: 'responder', id: b.json.id, resposta: 'aprovar', pedido });
  assert.deepEqual([aprovada.status, aprovada.json.estado], [200, 'andamento']);

  // Só pedido do gestor entra em pedidos.jsonl: o autor do corpo foi ignorado.
  const pedidos = await readFile(path.join(dir, 'forge', 'pedidos.jsonl'), 'utf8');
  assert.deepEqual(pedidos.trim().split('\n').map((linha) => JSON.parse(linha).tipo),
    ['criar', 'criar', 'priorizar', 'aprovar']);
});

test('erros da fila viram status e código', async (t) => {
  const servidor = await ligar(t);
  const { id } = (await agir(servidor, { acao: 'criar', titulo: 'Uma' })).json;
  const casos = [
    [{ acao: 'criar', titulo: ' ' }, 422, 'TITULO_INVALIDO'],
    [{ acao: 'criar' }, 422, 'TITULO_INVALIDO'],
    [{ acao: 'mover', id, posicao: 'x' }, 422, 'VALOR_INVALIDO'],
    [{ acao: 'mover', id: 'f-nada', posicao: 0 }, 404, 'FEATURE_INEXISTENTE'],
    [{ acao: 'responder', id, resposta: 'aprovar' }, 422, 'NADA_A_RESPONDER'],
    [{ acao: 'apagar', id }, 400, 'PEDIDO_INVALIDO'],
    [{ acao: 'constructor' }, 400, 'PEDIDO_INVALIDO'],
    ['{', 400, 'PEDIDO_INVALIDO'],
    ['null', 400, 'PEDIDO_INVALIDO'],
  ];
  for (const [corpo, status, codigo] of casos) {
    const resposta = await agir(servidor, corpo);
    assert.deepEqual([resposta.status, resposta.json.erro], [status, codigo], JSON.stringify(corpo));
    assert.ok(resposta.json.mensagem);
  }
  const { pedido } = await pedirAprovacao(servidor.dir, id, 'plano');
  const semDados = await agir(servidor, { acao: 'responder', id, resposta: 'aprovar', pedido });
  assert.deepEqual([semDados.status, semDados.json.erro], [422, 'FALTA_DADOS']);
});

test('resposta a pedido que mudou, ou sem dizer qual, → 409', async (t) => {
  const servidor = await ligar(t);
  const { id } = (await agir(servidor, { acao: 'criar', titulo: 'Uma' })).json;
  const { pedido } = await pedirAprovacao(servidor.dir, id, 'plano');
  await pedirAprovacao(servidor.dir, id, 'entrega');
  for (const corpo of [{ pedido }, {}, { autor: 'agente' }]) {
    const resposta = await agir(servidor, { acao: 'responder', id, resposta: 'aprovar', ...corpo });
    assert.equal(resposta.status, 409);
    assert.deepEqual(resposta.json,
      { erro: 'PEDIDO_MUDOU', mensagem: 'O pedido mudou. Confira de novo antes de responder.' });
  }
});

test('fila ocupada ou disco fora → 503; erro inesperado → 500 sem detalhe', async (t) => {
  const servidor = await ligar(t);
  let falha;
  const { mock } = t.mock.method(fsp, 'mkdir', async () => { throw falha; });
  syncBuiltinESMExports();
  t.after(() => {
    mock.restore();
    syncBuiltinESMExports();
  });
  for (const [code, status, erro] of [['FILA_OCUPADA', 503, 'FILA_OCUPADA'],
    ['ENOSPC', 503, 'DISCO_INDISPONIVEL'], [undefined, 500, 'ERRO_INTERNO']]) {
    falha = Object.assign(new Error('caminho /segredo'), { code });
    const resposta = await agir(servidor, { acao: 'criar', titulo: 'Uma' });
    assert.deepEqual([resposta.status, resposta.json.erro], [status, erro]);
    if (status === 500) assert.doesNotMatch(resposta.texto, /segredo/);
  }
});

test('corpo acima de 10 KB em /fila → 413', async (t) => {
  const servidor = await ligar(t);
  const { status } = await agir(servidor, { acao: 'criar', titulo: 'Uma', extra: 'x'.repeat(10 * 1024) });
  assert.equal(status, 413);
  assert.deepEqual((await lerFila(servidor.dir)).features, []);
});

// --- ao vivo ---

test('ação da página chega a todas as conexões', async (t) => {
  const servidor = await ligar(t);
  const conexoes = [await ouvir(t, servidor), await ouvir(t, servidor)];
  await agir(servidor, { acao: 'criar', titulo: 'Nova' });
  for (const { ate } of conexoes) await ate(({ fila }) => fila.features[0]?.titulo === 'Nova', 1000);
});

test('só o painel de demonstração marca o quadro', async (t) => {
  const quadroDe = async (extras) => (await ouvir(t, await ligar(t, null, extras))).ate(() => true);
  assert.equal((await quadroDe({ demo: true })).demo, true);
  assert.equal('demo' in await quadroDe(), false);
  assert.equal('demo' in await quadroDe({ demo: false }), false);
});

test('a demonstração se declara como demonstração', { timeout: 10_000 }, async (t) => {
  const demo = spawn(process.execPath, [fileURLToPath(new URL('../demo/demo.mjs', import.meta.url)), 'vazio'],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  const fim = new Promise((acabou) => { demo.on('close', acabou); });
  t.after(() => {
    demo.kill('SIGTERM');
    return fim;
  });
  let saida = '';
  for await (const parte of demo.stdout.setEncoding('utf8')) {
    saida += parte;
    if (saida.includes('Projeto:')) break;
  }
  const url = new URL(saida.split('\n')[0]);
  const servidor = { porta: Number(url.port), cookie: `forge_${url.port}=${url.searchParams.get('c')}` };
  assert.equal((await (await ouvir(t, servidor)).ate(() => true)).demo, true);
});

test('mudança externa na fila chega pelo SSE em até 2 s', async (t) => {
  const servidor = await ligar(t);
  const { ate } = await ouvir(t, servidor);
  await ate(({ fila }) => fila.features.length === 0);
  await criar(servidor.dir, 'De fora', 'agente');
  await ate(({ fila }) => fila.features[0]?.titulo === 'De fora', 2000);
});

test('pedido do gestor conta como não lido até um Claude ler', async (t) => {
  const servidor = await ligar(t);
  const { ate } = await ouvir(t, servidor);
  assert.equal((await ate(() => true)).naoLidos, 0);
  await agir(servidor, { acao: 'criar', titulo: 'Uma' });
  await agir(servidor, { acao: 'criar', titulo: 'Duas' });
  const [, { id }] = (await lerFila(servidor.dir)).features;
  await agir(servidor, { acao: 'mover', id, posicao: 0 });
  await ate(({ naoLidos }) => naoLidos === 3);
  // Outro processo lê: só o cursor muda, e o quadro novo chega em até 2 s.
  const lidos = await pedidosNovos(servidor.dir);
  await ate(({ naoLidos, fila }) => naoLidos === 0 && fila.features.length === 2, 2000);
  // E devolver conta de novo.
  await devolverPedidos(servidor.dir, lidos.slice(2));
  await ate(({ naoLidos }) => naoLidos === 1, 2000);
});

test('sessão que esperava há muito tempo não volta vermelha ao abrir o painel', async (t) => {
  const dir = await projeto(t);
  const antes = Date.now() - 11 * 60_000;
  await gravarEventos(dir, `${evento({ t: antes, tipo: 'PermissionRequest', tool: 'Bash' })}\n`);
  const servidor = await ligar(t, dir);
  const { ate } = await ouvir(t, servidor);
  const { retrato: { sessoes: [s] } } = await ate(temAgente('a1'));
  assert.deepEqual([s.status, s.desde, s.agentes[0].status, s.agentes[0].fim], ['concluido', antes, 'concluido', antes]);
  await avisar(servidor, { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Read', agent_id: 'a1', agent_type: 'revisor' });
  await ate(({ retrato }) => retrato.sessoes[0].status === 'trabalhando' && retrato.sessoes[0].agentes[0].status === 'trabalhando');
});

test('fila.json inválido não derruba o ao vivo', async (t) => {
  const servidor = await ligar(t);
  const { ate } = await ouvir(t, servidor);
  await ate(({ fila }) => fila !== null);
  await mkdir(path.join(servidor.dir, 'forge'), { recursive: true });
  await writeFile(path.join(servidor.dir, 'forge', 'fila.json'), '{quebrado');
  assert.equal((await ate(({ fila }) => fila === null)).erroFila, 'FILA_INVALIDA');
  const resposta = await agir(servidor, { acao: 'criar', titulo: 'Uma' });
  assert.deepEqual([resposta.status, resposta.json.erro], [500, 'FILA_INVALIDA']);
  await avisar(servidor, inicioDeAgente());
  await ate(temAgente('a1'));
});

test('no máximo 4 envios por segundo, e o último estado sempre chega', async (t) => {
  const servidor = await ligar(t);
  const { ate, quadros } = await ouvir(t, servidor);
  const fim = performance.now() + 1300;
  let n = 0;
  while (performance.now() < fim) {
    n += 1;
    await avisar(servidor, inicioDeAgente({ agent_id: `a${n}` }));
  }
  await ate(temAgente(`a${n}`), 1000);
  assert.ok(n > 10);
  // Folga de 100 ms: o intervalo é contado no envio, aqui se mede a chegada.
  for (let i = 4; i < quadros.length; i += 1) {
    assert.ok(quadros[i].em - quadros[i - 4].em > 900, `5 quadros em ${quadros[i].em - quadros[i - 4].em} ms`);
  }
  assert.ok(quadros.length >= 4);
});

test('conexão parada não acumula quadros nem segura as outras, e recebe o último ao voltar', async (t) => {
  const dir = await projeto(t);
  const muitos = Array.from({ length: 15_000 }, (_, i) => evento({ agente: `v${i}` }));
  await gravarEventos(dir, `${muitos.join('\n')}\n`);
  const servidor = await ligar(t, dir);
  const parada = await ouvir(t, servidor);
  parada.res.pause();
  const ativa = await ouvir(t, servidor);
  for (let i = 0; i < 12; i += 1) {
    await avisar(servidor, inicioDeAgente({ agent_id: `n${i}` }));
    await ativa.ate(temAgente(`n${i}`), 5000);
  }
  parada.res.resume();
  await parada.ate(temAgente('n11'), 5000);
  assert.ok(parada.quadros.length < ativa.quadros.length,
    `${parada.quadros.length} de ${ativa.quadros.length}`);
});

test('sem evento novo, reenvia a cada 15 s', async (t) => {
  const { mock } = t.mock.method(globalThis, 'setInterval', () => null);
  const servidor = await ligar(t);
  const { ate, quadros } = await ouvir(t, servidor);
  await ate(() => true);
  await esperar(400);
  assert.equal(quadros.length, 1);
  const [batida] = mock.calls.map((chamada) => chamada.arguments).find(([, ms]) => ms === 15_000);
  batida();
  await ate(({ agora }) => agora > quadros[0].dados.agora);
});

// --- ciclo de vida ---

test('escuta só em 127.0.0.1 e informa porta e url', async (t) => {
  const { porta, url } = await ligar(t);
  assert.ok(porta > 0);
  assert.equal(url, `http://127.0.0.1:${porta}`);
  // Um servidor em 0.0.0.0 atenderia em todos os endereços da máquina.
  const outros = Object.values(networkInterfaces()).flat()
    .filter(({ family, internal }) => family === 'IPv4' && !internal).map(({ address }) => address);
  if (process.platform === 'linux') outros.push('127.0.0.2');
  if (outros.length === 0) t.skip('esta máquina só tem o 127.0.0.1');
  for (const endereco of outros) {
    const atendeu = await new Promise((resolve) => {
      const conexao = net.connect({ host: endereco, port: porta, timeout: 1000 });
      const fim = (resposta) => { conexao.destroy(); resolve(resposta); };
      conexao.on('connect', () => fim(true)).on('error', () => fim(false)).on('timeout', () => fim(false));
    });
    assert.equal(atendeu, false, endereco);
  }
});

test('porta em uso → PORTA_OCUPADA', async (t) => {
  const { porta, dir } = await ligar(t);
  await assert.rejects(iniciar({ dir, porta, codigo: CODIGO, codigoHook: CODIGO_HOOK }),
    { code: 'PORTA_OCUPADA' });
});

test('fechar encerra as conexões ao vivo e pode ser chamado de novo', async (t) => {
  const servidor = await ligar(t);
  const { fim, ate } = await ouvir(t, servidor);
  await ate(() => true);
  const inicio = performance.now();
  await Promise.all([servidor.fechar(), servidor.fechar(), fim]);
  assert.ok(performance.now() - inicio < 1000);
  await assert.rejects(pedir(servidor), { code: 'ECONNREFUSED' });
});

test('fechar não deixa o processo preso', async (t) => {
  const dir = await projeto(t);
  const codigo = `
    import http from 'node:http';
    const { iniciar } = await import(process.argv[1]);
    const s = await iniciar({ dir: process.argv[2], porta: 0, codigo: 'a', codigoHook: 'b' });
    // Conexão ao vivo e um pedido que nunca termina de chegar.
    const preso = http.request({ port: s.porta, host: '127.0.0.1', method: 'POST', path: '/hook',
      headers: { 'x-forge': 'b', 'content-length': 10 } });
    preso.on('error', () => {});
    preso.write('{');
    http.get({ port: s.porta, host: '127.0.0.1', path: '/ao-vivo',
      headers: { cookie: 'forge_' + s.porta + '=a' } }, (res) => {
      res.on('error', () => {});
      res.once('data', () => s.fechar());
    });`;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', codigo,
    new URL('../src/servidor.mjs', import.meta.url).href, dir], { timeout: 8000 });
});
