import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile }
  from 'node:fs/promises';
import http from 'node:http';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { configurar } from '../src/configurar.mjs';
import { criar } from '../src/fila.mjs';
import { abrirRegistro } from '../src/registro.mjs';

// O Git dos testes não pode ler a configuração nem o ignore global de quem os roda.
Object.assign(process.env, { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1',
  XDG_CONFIG_HOME: path.join(tmpdir(), 'painel-sem-config') });

const executar = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/forge.mjs', import.meta.url));
const temGit = await executar('git', ['--version']).then(() => true, () => false);
const semGit = !temGit && 'o Git não está instalado';
const semPermissoes = process.platform === 'win32' && 'o Windows não tem permissões POSIX';
const semLinks = process.platform === 'win32' && 'criar link no Windows exige privilégio';
const EVENTOS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'PermissionRequest', 'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'Interrupt',
  'SessionEnd'];
const IGNORADOS = ['.claude/settings.local.json', 'forge/eventos.jsonl',
  'forge/pedidos.jsonl', 'forge/.*'];
const OPCOES = { cli: CLI };
const GANCHO = 'gancho-secreto';
const semSinais = process.platform === 'win32' && 'o Windows não entrega sinais ao filho';

async function projeto(t, nome = 'projeto') {
  const raiz = await mkdtemp(path.join(tmpdir(), 'painel-config-'));
  const dir = path.join(raiz, nome);
  await mkdir(dir);
  t.after(() => rm(raiz, { recursive: true, force: true }));
  return dir;
}

const arquivo = (dir) => path.join(dir, '.claude', 'settings.local.json');
const ler = async (dir) => JSON.parse(await readFile(arquivo(dir), 'utf8'));
const lerIgnore = (dir) => readFile(path.join(dir, '.gitignore'), 'utf8');

async function gravar(dir, conteudo) {
  await mkdir(path.join(dir, '.claude'), { recursive: true });
  await writeFile(arquivo(dir),
    typeof conteudo === 'string' ? conteudo : `${JSON.stringify(conteudo, null, 2)}\n`);
}

const semHTTP = (hooks) => Object.values(hooks).flat()
  .flatMap((grupo) => grupo?.hooks ?? []).filter((hook) => hook.headers?.['x-forge']).length === 0;

async function salvar(dir, painel) {
  await mkdir(path.join(dir, 'forge'), { recursive: true });
  await writeFile(path.join(dir, 'forge', '.painel.json'), JSON.stringify(painel));
}

// Um painel no ar de mentira: responde ao código como o servidor de verdade.
async function painelNoAr(t, dir, codigoHook = GANCHO) {
  const servidor = http.createServer((req, res) => {
    res.statusCode = req.headers['x-forge'] === codigoHook ? 200 : 401;
    res.end('{}');
  });
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  t.after(() => new Promise((resolve) => servidor.close(resolve)));
  const { port } = servidor.address();
  await salvar(dir, { porta: port, codigo: 'codigo', codigoHook, pid: process.pid });
  return port;
}

const http_ = (porta, codigo) => ({
  type: 'http',
  url: `http://127.0.0.1:${porta}/hook`,
  headers: { 'x-forge': codigo },
  timeout: 2,
});
const comando = (dir) => ({
  type: 'command',
  command: process.execPath,
  args: [CLI, 'pendentes', '--projeto', dir],
  timeout: 5,
});

// Os hooks do cliente, inclusive parecidos com os nossos.
const DO_CLIENTE = {
  permissions: { allow: ['Bash(npm test)'] },
  env: { NOME: 'cliente' },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './meu.sh' }] }],
    UserPromptSubmit: [{ hooks: [
      { type: 'command', command: 'node', args: ['bin/forge.mjs', 'fila'] },
      { type: 'command', command: 'node', args: ['outro.mjs', 'pendentes'] },
      { type: 'command', command: 'node bin/forge.mjs pendentes' },
      { type: 'http', url: 'http://127.0.0.1:4321/hook', headers: { 'x-outro': '1' } },
    ] }],
    SessionStart: [{ hooks: [{ type: 'command', command: 'echo oi' }] }],
    // Fora do que mexemos, até um valor estranho fica como está.
    PreCompact: null,
    Stop: [{ hooks: [] }],
  },
};

test('projeto novo: hooks HTTP em todos os eventos, sem matcher, e pendentes', async (t) => {
  const dir = await projeto(t);
  const porta = await painelNoAr(t, dir);
  const { alterados } = await configurar(dir, OPCOES);
  assert.deepEqual(alterados, ['.gitignore', '.claude/settings.local.json']);

  const { hooks } = await ler(dir);
  assert.deepEqual(Object.keys(hooks).sort(), [...EVENTOS].sort());
  for (const evento of EVENTOS) {
    const nossos = [http_(porta, GANCHO)];
    if (evento === 'UserPromptSubmit') nossos.push(comando(dir));
    assert.deepEqual(hooks[evento], [{ hooks: nossos }], evento);
  }
  const texto = await readFile(arquivo(dir), 'utf8');
  assert.equal(texto, `${JSON.stringify({ hooks }, null, 2)}\n`);
});

test('preserva o que já existe, na mesma ordem', async (t) => {
  const dir = await projeto(t);
  await gravar(dir, DO_CLIENTE);
  const porta = await painelNoAr(t, dir);
  await configurar(dir, OPCOES);
  const config = await ler(dir);

  assert.deepEqual(Object.keys(config), ['permissions', 'env', 'hooks']);
  assert.deepEqual(config.permissions, DO_CLIENTE.permissions);
  assert.deepEqual(config.env, DO_CLIENTE.env);
  assert.deepEqual(config.hooks.SessionStart, DO_CLIENTE.hooks.SessionStart);
  assert.equal(config.hooks.PreCompact, null);
  for (const [evento, grupos] of Object.entries(DO_CLIENTE.hooks).filter(([, g]) => g)) {
    assert.deepEqual(config.hooks[evento].slice(0, grupos.length), grupos, evento);
  }
  assert.deepEqual(config.hooks.PreToolUse.at(-1), { hooks: [http_(porta, GANCHO)] });
  assert.equal(config.hooks.UserPromptSubmit.length, 2);
});

test('rodar duas vezes não duplica nem grava de novo', async (t) => {
  const dir = await projeto(t);
  await gravar(dir, DO_CLIENTE);
  await painelNoAr(t, dir);
  await configurar(dir, OPCOES);
  const antes = await readFile(arquivo(dir), 'utf8');
  const { ino, mtimeMs } = await stat(arquivo(dir));

  assert.deepEqual(await configurar(dir, OPCOES), { alterados: [] });
  assert.equal(await readFile(arquivo(dir), 'utf8'), antes);
  const depois = await stat(arquivo(dir));
  assert.deepEqual([depois.ino, depois.mtimeMs], [ino, mtimeMs]);
});

test('porta nova substitui a antiga no mesmo lugar', async (t) => {
  const dir = await projeto(t);
  await painelNoAr(t, dir);
  await configurar(dir, OPCOES);
  const config = await ler(dir);
  const doCliente = { matcher: 'Edit', hooks: [{ type: 'command', command: './depois.sh' }] };
  config.hooks.PreToolUse.push(doCliente);
  await gravar(dir, config);

  const porta = await painelNoAr(t, dir, 'novo');
  const { alterados } = await configurar(dir, OPCOES);
  assert.deepEqual(alterados, ['.claude/settings.local.json']);
  const { hooks } = await ler(dir);
  assert.deepEqual(hooks.PreToolUse, [{ hooks: [http_(porta, 'novo')] }, doCliente]);
  assert.deepEqual(hooks.UserPromptSubmit, [{ hooks: [http_(porta, 'novo'), comando(dir)] }]);
});

test('hooks nossos antigos, repetidos ou fora do lugar são trocados', async (t) => {
  const dir = await projeto(t);
  const meu = { type: 'command', command: './meu.sh' };
  const velho = {
    type: 'command',
    command: 'C:\\node\\node.exe',
    args: ['C:\\forge\\bin\\forge.mjs', 'pendentes', '--projeto', 'C:\\x'],
  };
  await gravar(dir, { hooks: {
    // Com matcher, o nosso deixaria de valer para tudo.
    PreToolUse: [{ matcher: 'Bash', hooks: [meu, http_(1, 'velho')] }],
    UserPromptSubmit: [{ hooks: [velho, meu] }, { hooks: [velho, http_(1, 'velho')] }],
    Notification: [{ hooks: [http_(1, 'velho')] }],
  } });
  const porta = await painelNoAr(t, dir);
  await configurar(dir, OPCOES);

  const { hooks } = await ler(dir);
  const nosso = http_(porta, GANCHO);
  assert.deepEqual(hooks.PreToolUse, [{ matcher: 'Bash', hooks: [meu] }, { hooks: [nosso] }]);
  assert.deepEqual(hooks.UserPromptSubmit, [{ hooks: [comando(dir), meu] }, { hooks: [nosso] }]);
  assert.equal('Notification' in hooks, false);
});

test('.gitignore: cria, acrescenta só o que falta e não repete', async (t) => {
  const novo = await projeto(t);
  await configurar(novo, OPCOES);
  assert.equal(await lerIgnore(novo), IGNORADOS.map((l) => `${l}\n`).join(''));

  const dir = await projeto(t);
  await writeFile(path.join(dir, '.gitignore'), 'node_modules/\nforge/pedidos.jsonl');
  await configurar(dir, OPCOES);
  await configurar(dir, OPCOES);
  assert.equal(await lerIgnore(dir), 'node_modules/\nforge/pedidos.jsonl\n'
    + '.claude/settings.local.json\nforge/eventos.jsonl\nforge/.*\n');
});

test('.gitignore: preserva CRLF e os bytes que já estavam lá', async (t) => {
  const dir = await projeto(t);
  // Comentário em Latin-1: reescrever como UTF-8 o estragaria.
  const antes = Buffer.from('# configura\xe7\xe3o\r\ndist/\r\nforge/.*\r\n', 'latin1');
  await writeFile(path.join(dir, '.gitignore'), antes);
  await configurar(dir, OPCOES);
  const depois = await readFile(path.join(dir, '.gitignore'));
  assert.deepEqual(depois.subarray(0, antes.length), antes);
  assert.equal(depois.subarray(antes.length).toString(),
    '.claude/settings.local.json\r\nforge/eventos.jsonl\r\nforge/pedidos.jsonl\r\n');
});

test('.gitignore em UTF-16: erro, nada muda', async (t) => {
  const dir = await projeto(t);
  const antes = Buffer.from('\ufeffdist/\r\n', 'utf16le');
  await writeFile(path.join(dir, '.gitignore'), antes);
  await assert.rejects(configurar(dir, OPCOES), { code: 'CONFIG_INVALIDA', message: /UTF-8/ });
  assert.deepEqual(await readFile(path.join(dir, '.gitignore')), antes);
  await assert.rejects(stat(arquivo(dir)), { code: 'ENOENT' });
});

test('settings inválido: erro claro e arquivo intacto', async (t) => {
  const casos = ['{ "permissions": ', '', '// comentário\n{}', '[]', '"texto"', 'null',
    '{"hooks": []}', '{"hooks": "x"}', '{"hooks": null}', '{"hooks": {"Stop": {"a": 1}}}'];
  for (const texto of casos) {
    const dir = await projeto(t);
    await gravar(dir, texto);
    await assert.rejects(configurar(dir, OPCOES),
      { code: 'CONFIG_INVALIDA', message: /settings\.local\.json/ }, texto);
    assert.equal(await readFile(arquivo(dir), 'utf8'), texto);
    assert.deepEqual(await readdir(path.join(dir, '.claude')), ['settings.local.json']);
    // O código do painel já pode estar no disco: fora do Git mesmo com o erro.
    assert.match(await lerIgnore(dir), /forge\/\.\*/);
  }
});

test('settings com BOM é lido', async (t) => {
  const dir = await projeto(t);
  await gravar(dir, '\ufeff{"env": {"A": "1"}}');
  await configurar(dir, OPCOES);
  assert.deepEqual((await ler(dir)).env, { A: '1' });
});

test('grava com permissão 0600 e sem sobras', { skip: semPermissoes }, async (t) => {
  const dir = await projeto(t);
  await gravar(dir, {});
  await chmod(arquivo(dir), 0o644);
  await configurar(dir, OPCOES);
  assert.equal((await stat(arquivo(dir))).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(path.join(dir, '.claude')), ['settings.local.json']);
});

test('settings que é um link continua sendo link', { skip: semLinks }, async (t) => {
  const dir = await projeto(t);
  const destino = path.join(dir, 'meus-ajustes.json');
  await writeFile(destino, '{"env": {"A": "1"}}');
  await mkdir(path.join(dir, '.claude'));
  await symlink(destino, arquivo(dir));
  await configurar(dir, OPCOES);
  assert.equal((await lstat(arquivo(dir))).isSymbolicLink(), true);
  assert.ok(JSON.parse(await readFile(destino, 'utf8')).hooks.UserPromptSubmit);

  const quebrado = await projeto(t);
  await mkdir(path.join(quebrado, '.claude'));
  await symlink(path.join(quebrado, 'sumiu.json'), arquivo(quebrado));
  await assert.rejects(configurar(quebrado, OPCOES), { code: 'CONFIG_INVALIDA' });
  assert.equal((await lstat(arquivo(quebrado))).isSymbolicLink(), true);
});

// Encerra o processo na hora de trocar o settings, como um kill no meio da gravação.
const MORRE_NA_TROCA = `data:text/javascript,${encodeURIComponent(`
  import fs from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  const rename = fs.rename;
  fs.rename = (de, para) => (para.endsWith('settings.local.json')
    ? process.exit(9) : rename(de, para));
  syncBuiltinESMExports();
`)}`;

test('sobra de uma gravação interrompida fica em forge/, fora do Git', async (t) => {
  const dir = await projeto(t);
  await gravar(dir, '{"env": {"A": "1"}}');
  await painelNoAr(t, dir);
  await assert.rejects(executar(process.execPath,
    ['--import', MORRE_NA_TROCA, CLI, 'configurar', '--projeto', dir]), { code: 9 });

  assert.deepEqual(await readdir(path.join(dir, '.claude')), ['settings.local.json']);
  assert.equal(await readFile(arquivo(dir), 'utf8'), '{"env": {"A": "1"}}');
  const { codigoHook } = await lerPainel(dir);
  const comCodigo = [];
  for (const nome of await readdir(path.join(dir, 'forge'))) {
    const texto = await readFile(path.join(dir, 'forge', nome), 'utf8');
    if (texto.includes(codigoHook)) comCodigo.push(nome);
  }
  assert.equal(comCodigo.length, 2, comCodigo.join()); // o .painel.json e a sobra
  assert.ok(comCodigo.every((nome) => nome.startsWith('.')), comCodigo.join());

  // A trava do processo morto expira sozinha; aqui não esperamos os 10 s.
  await rm(path.join(dir, 'forge', '.trava'), { force: true });
  await rodar(dir, 'configurar');
  assert.ok((await ler(dir)).hooks.Stop);
});

test('settings que é um link para fora do projeto é recusado, alvo intacto', { skip: semLinks },
  async (t) => {
    const dir = await projeto(t);
    const fora = path.join(dir, '..', 'fora');
    await mkdir(fora);
    const destino = path.join(fora, 'ajustes.json');
    await writeFile(destino, '{}');
    await mkdir(path.join(dir, '.claude'));
    await symlink(destino, arquivo(dir));

    await assert.rejects(configurar(dir, OPCOES), { code: 'LINK_RECUSADO', message: /fora do projeto/ });
    await assert.rejects(rodar(dir, 'configurar'), { code: 1, stderr: /fora do projeto/ });
    assert.equal(await readFile(destino, 'utf8'), '{}');
    assert.deepEqual(await readdir(fora), ['ajustes.json']);
    assert.deepEqual(await readdir(dir), ['.claude'], 'recusa antes de gravar qualquer coisa');
  });

// ---- linha de comando ----

const rodar = (dir, ...args) => executar(process.execPath, [CLI, ...args, '--projeto', dir],
  { timeout: 10_000 });
const lerPainel = async (dir) => JSON.parse(
  await readFile(path.join(dir, 'forge', '.painel.json'), 'utf8'));

test('configurar: cria porta e códigos e diz o que mudou, sem mostrá-los', async (t) => {
  const dir = await projeto(t);
  const primeiro = await rodar(dir, 'configurar');
  const painel = await lerPainel(dir);
  const { hooks } = await ler(dir);
  // Sem painel no ar, só o pendentes: hook HTTP sem servidor vira erro a cada ação.
  assert.deepEqual(hooks, { UserPromptSubmit: [{ hooks: [comando(dir)] }] });
  assert.ok(painel.codigoHook);
  assert.equal(primeiro.stdout,
    'Alterado: .gitignore\nAlterado: .claude/settings.local.json\n');
  assert.equal(primeiro.stderr, '');

  const segundo = await rodar(dir, 'configurar');
  assert.equal(segundo.stdout, 'O projeto já estava configurado.\n');
  assert.deepEqual(await lerPainel(dir), painel);
});

test('configurar: settings inválido sai com erro em português', async (t) => {
  const dir = await projeto(t);
  await gravar(dir, '{');
  await assert.rejects(rodar(dir, 'configurar'), (falha) => {
    assert.equal(falha.code, 1);
    assert.match(falha.stderr, /settings\.local\.json não é um JSON válido/);
    return true;
  });
  assert.equal(await readFile(arquivo(dir), 'utf8'), '{');
});

test('a ajuda lista configurar', async () => {
  assert.match((await executar(process.execPath, [CLI])).stdout, /configurar/);
});

test('o hook de pendentes gravado funciona sem shell, com espaço e acento', async (t) => {
  const dir = await projeto(t, `Pasta com 'aspas' é`);
  await rodar(dir, 'configurar');
  const [hook] = (await ler(dir)).hooks.UserPromptSubmit[0].hooks;
  const feature = await criar(dir, 'Uma', 'gestor');
  const { stdout } = await executar(hook.command, hook.args);
  assert.equal(stdout, `PEDIDO criar feature=${feature.id} "Uma"\n`);
});

test('avisa quando o Git já acompanha um arquivo local', { skip: semGit }, async (t) => {
  const dir = await projeto(t);
  await executar('git', ['-C', dir, 'init', '-q']);
  await mkdir(path.join(dir, 'forge'));
  await writeFile(path.join(dir, 'forge', '.cursor'), '0');
  await executar('git', ['-C', dir, 'add', '-f', '--', 'forge/.cursor']);

  const { stderr, stdout } = await rodar(dir, 'configurar');
  assert.match(stderr, /já acompanha forge\/\.cursor/);
  assert.match(stdout, /Alterado/);
  const indice = await executar('git', ['-C', dir, 'ls-files']);
  assert.equal(indice.stdout, 'forge/.cursor\n');
});

test('repositório sem arquivo acompanhado, ou sem Git no PATH: sem aviso', async (t) => {
  const dir = await projeto(t);
  if (temGit) await executar('git', ['-C', dir, 'init', '-q']);
  assert.equal((await rodar(dir, 'configurar')).stderr, '');

  const outro = await projeto(t);
  const env = { ...process.env, PATH: outro, Path: outro };
  const feito = await executar(process.execPath, [CLI, 'configurar', '--projeto', outro], { env });
  assert.equal(feito.stderr, '');
  assert.match(feito.stdout, /Alterado/);
});

// Liga o painel com a porta salva ocupada por outro programa e devolve a saída.
async function abrirComPortaOcupada(t, dir) {
  const intruso = http.createServer((req, res) => res.end('<html></html>'));
  intruso.listen(0, '127.0.0.1');
  await once(intruso, 'listening');
  t.after(() => new Promise((resolve) => intruso.close(resolve)));
  const { port } = intruso.address();
  const painel = { porta: port, codigo: 'codigo', codigoHook: 'gancho' };
  await mkdir(path.join(dir, 'forge'), { recursive: true });
  await writeFile(path.join(dir, 'forge', '.painel.json'), JSON.stringify(painel));
  return { port };
}

async function abrir(t, dir) {
  const filho = spawn(process.execPath, [CLI, 'abrir', '--projeto', dir]);
  const saida = { stdout: '', stderr: '' };
  for (const nome of ['stdout', 'stderr']) {
    filho[nome].setEncoding('utf8').on('data', (parte) => { saida[nome] += parte; });
  }
  const fim = once(filho, 'close');
  t.after(() => {
    filho.kill('SIGKILL');
    return fim;
  });
  return { filho, saida };
}

async function ate(condicao, descricao) {
  const limite = Date.now() + 5000;
  while (!await condicao()) {
    if (Date.now() > limite) assert.fail(`não aconteceu: ${descricao}`);
    await esperar(20);
  }
}

test('abrir que troca de porta atualiza os hooks do projeto configurado', async (t) => {
  const dir = await projeto(t);
  const { port } = await abrirComPortaOcupada(t, dir);
  await configurar(dir, OPCOES);
  await aberto(t, dir);

  const { porta } = await lerPainel(dir);
  assert.notEqual(porta, port);
  assert.deepEqual((await ler(dir)).hooks.Stop, [{ hooks: [http_(porta, 'gancho')] }]);
});

test('abrir que troca de porta não configura quem não estava configurado', async (t) => {
  const dir = await projeto(t);
  await abrirComPortaOcupada(t, dir);
  await gravar(dir, DO_CLIENTE);
  const antes = await readFile(arquivo(dir), 'utf8');
  const { filho } = await aberto(t, dir); // a URL só sai depois de decidir sobre os hooks
  assert.equal(filho.exitCode, null);
  assert.equal(await readFile(arquivo(dir), 'utf8'), antes);
});

// ---- abrir: .gitignore antes dos códigos, e hooks em dia ----

const IGNORE = IGNORADOS.map((linha) => `${linha}\n`).join('');

async function aberto(t, dir) {
  const filho = await abrir(t, dir);
  await ate(() => filho.saida.stdout.includes('\n'), `URL (${filho.saida.stderr})`);
  return filho;
}

const soURL = (stdout) => assert.match(stdout, /^http:\/\/127\.0\.0\.1:\d+\/\?c=[\w-]+\n$/);

test('abrir põe as linhas no .gitignore, sem configurar o projeto', async (t) => {
  const dir = await projeto(t);
  const { saida } = await aberto(t, dir);
  assert.equal(await lerIgnore(dir), IGNORE);
  await assert.rejects(stat(arquivo(dir)), { code: 'ENOENT' });
  assert.match(saida.stderr, /^Falta ligar o Claude Code[^\n]*configurar[^\n]*\n$/);
});

test('sem conseguir proteger o .gitignore, nenhum código é gravado', async (t) => {
  for (const comandoDaVez of ['abrir', 'configurar']) {
    const dir = await projeto(t);
    await writeFile(path.join(dir, '.gitignore'), Buffer.from('\ufeffdist/\r\n', 'utf16le'));
    await assert.rejects(executar(process.execPath, [CLI, comandoDaVez, '--projeto', dir],
      { timeout: 5000 }), { code: 1, stderr: /UTF-8/ });
    await assert.rejects(stat(path.join(dir, 'forge', '.painel.json')), { code: 'ENOENT' });
  }
});

test('abrir com settings inválido, mesmo trocando de porta, avisa e abre', async (t) => {
  const dir = await projeto(t);
  await abrirComPortaOcupada(t, dir);
  await gravar(dir, '{');
  const { filho, saida } = await aberto(t, dir);
  assert.match(saida.stderr, /settings\.local\.json não é um JSON válido/);
  soURL(saida.stdout);
  assert.equal(filho.exitCode, null);
  assert.equal(await readFile(arquivo(dir), 'utf8'), '{');
});

test('abrir atualiza códigos novos e um Node que mudou de lugar', async (t) => {
  const dir = await projeto(t);
  await configurar(dir, OPCOES);
  const config = await ler(dir);
  config.hooks.UserPromptSubmit[0].hooks[0].command = '/node/antigo';
  await gravar(dir, config);

  const { saida } = await aberto(t, dir);
  const { porta, codigoHook } = await lerPainel(dir);
  const { hooks } = await ler(dir);
  assert.deepEqual(hooks.UserPromptSubmit,
    [{ hooks: [comando(dir)] }, { hooks: [http_(porta, codigoHook)] }]);
  soURL(saida.stdout);
  assert.equal(saida.stderr, '');
});

// ---- hooks HTTP só com o painel no ar ----

async function configuradoEAberto(t) {
  const dir = await projeto(t);
  await gravar(dir, DO_CLIENTE);
  await configurar(dir, OPCOES);
  const fechado = await ler(dir);
  const painel = await aberto(t, dir);
  return { dir, fechado, ...painel };
}

async function encerrar({ filho }, sinal = 'SIGTERM') {
  const fim = once(filho, 'close');
  filho.kill(sinal);
  const [codigo] = await fim;
  return codigo;
}

test('configurar com o painel fora não grava hooks HTTP e retira os que sobraram', async (t) => {
  const dir = await projeto(t);
  await painelNoAr(t, dir);
  await configurar(dir, OPCOES);
  await salvar(dir, { porta: 1, codigo: 'codigo', codigoHook: GANCHO });
  await configurar(dir, OPCOES);
  assert.deepEqual((await ler(dir)).hooks, { UserPromptSubmit: [{ hooks: [comando(dir)] }] });
});

test('painel mudo com processo vivo mantém os hooks', async (t) => {
  const dir = await projeto(t);
  await painelNoAr(t, dir);
  await configurar(dir, OPCOES);
  const antes = await readFile(arquivo(dir), 'utf8');

  const calado = http.createServer(() => {});
  calado.listen(0, '127.0.0.1');
  await once(calado, 'listening');
  t.after(() => {
    calado.closeAllConnections();
    calado.close();
  });
  await salvar(dir, { porta: calado.address().port, codigo: 'c', codigoHook: GANCHO,
    pid: process.pid });
  await configurar(dir, OPCOES);
  await rodar(dir, 'pendentes');
  assert.equal(await readFile(arquivo(dir), 'utf8'), antes);
});

test('abrir põe os hooks HTTP e os retira ao encerrar', { skip: semSinais }, async (t) => {
  for (const sinal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const aberta = await configuradoEAberto(t);
    const { porta, codigoHook } = await lerPainel(aberta.dir);
    assert.deepEqual((await ler(aberta.dir)).hooks.Stop,
      [{ hooks: [] }, { hooks: [http_(porta, codigoHook)] }]);

    assert.equal(await encerrar(aberta, sinal), 0, sinal);
    assert.deepEqual(await ler(aberta.dir), aberta.fechado, sinal);
    assert.equal(aberta.saida.stderr, '');
  }
});

test('o segundo abrir não retira nada ao sair', { skip: semSinais }, async (t) => {
  const primeiro = await configuradoEAberto(t);
  const antes = await readFile(arquivo(primeiro.dir), 'utf8');
  const { ino, mtimeMs } = await stat(arquivo(primeiro.dir));

  const segundo = await rodar(primeiro.dir, 'abrir');
  soURL(segundo.stdout);
  assert.equal(segundo.stderr, '');
  assert.equal(await readFile(arquivo(primeiro.dir), 'utf8'), antes);
  const depois = await stat(arquivo(primeiro.dir));
  assert.deepEqual([depois.ino, depois.mtimeMs], [ino, mtimeMs]);

  await encerrar(primeiro);
  assert.deepEqual(await ler(primeiro.dir), primeiro.fechado);
});

test('o segundo abrir repõe o que faltar nos hooks', async (t) => {
  const { dir, fechado } = await configuradoEAberto(t);
  const completo = await ler(dir);
  await gravar(dir, fechado);
  await rodar(dir, 'abrir');
  assert.deepEqual(await ler(dir), completo);
});

test('duas sessões no mesmo painel: pendentes não retira nada', async (t) => {
  const { dir } = await configuradoEAberto(t);
  const antes = await readFile(arquivo(dir), 'utf8');
  await criar(dir, 'Uma', 'gestor');
  const sessoes = await Promise.all([rodar(dir, 'pendentes'), rodar(dir, 'pendentes')]);
  assert.match(sessoes.map((s) => s.stdout).join(''), /^PEDIDO criar .* "Uma"\n$/);
  assert.equal(await readFile(arquivo(dir), 'utf8'), antes);
});

test('painel morto com SIGKILL: pendentes entrega e retira os hooks HTTP', async (t) => {
  const aberta = await configuradoEAberto(t);
  await encerrar(aberta, 'SIGKILL');
  assert.equal(semHTTP((await ler(aberta.dir)).hooks), false);

  await criar(aberta.dir, 'Uma', 'gestor');
  const inicio = Date.now();
  const { stdout } = await rodar(aberta.dir, 'pendentes');
  assert.ok(Date.now() - inicio < 2000, `levou ${Date.now() - inicio} ms`);
  assert.match(stdout, /^PEDIDO criar .* "Uma"\n$/);
  assert.deepEqual(await ler(aberta.dir), aberta.fechado);
});

test('painel suspenso mantém os hooks', { skip: semSinais }, async (t) => {
  const { dir, filho } = await configuradoEAberto(t);
  const antes = await readFile(arquivo(dir), 'utf8');
  filho.kill('SIGSTOP');
  await rodar(dir, 'pendentes');
  assert.equal(await readFile(arquivo(dir), 'utf8'), antes);
});

test('o que o cliente editar com o painel aberto fica depois da retirada', { skip: semSinais },
  async (t) => {
    const aberta = await configuradoEAberto(t);
    const meu = { matcher: 'Edit', hooks: [{ type: 'command', command: './novo.sh' }] };
    const config = await ler(aberta.dir);
    config.env.NOVO = '1';
    config.hooks.PreToolUse.push(meu);
    await gravar(aberta.dir, config);

    await encerrar(aberta);
    const { env, hooks } = await ler(aberta.dir);
    assert.equal(env.NOVO, '1');
    assert.deepEqual(hooks.PreToolUse, [...DO_CLIENTE.hooks.PreToolUse, meu]);
    assert.ok(semHTTP(hooks));
  });

test('falhar ao retirar não prende a saída', { skip: semSinais }, async (t) => {
  const aberta = await configuradoEAberto(t);
  await gravar(aberta.dir, '{');
  assert.equal(await encerrar(aberta), 0);
  assert.match(aberta.saida.stderr, /não foram retirados.*não é um JSON válido/);
  assert.equal(await readFile(arquivo(aberta.dir), 'utf8'), '{');
});

// ---- o código nunca chega ao Git ----

const git = (pasta, ...args) => executar('git', ['-C', pasta, ...args]);

// Conteúdo de tudo o que um `git add -A` levaria.
async function preparado(repo) {
  await git(repo, 'add', '-A');
  const { stdout } = await git(repo, 'ls-files', '-s');
  const blobs = stdout.split('\n').filter(Boolean).map((linha) => linha.split(' ')[1]);
  const textos = await Promise.all(blobs.map((blob) => git(repo, 'cat-file', '-p', blob)));
  return textos.map((feito) => feito.stdout).join('\n');
}

// Cada arranjo devolve os repositórios onde um código poderia parar.
const ARRANJOS = {
  async 'settings é um link para um arquivo do repositório'(dir) {
    await mkdir(path.join(dir, 'config'));
    await writeFile(path.join(dir, 'config', 'ajustes.json'), '{}');
    await mkdir(path.join(dir, '.claude'));
    await symlink(path.join(dir, 'config', 'ajustes.json'), arquivo(dir));
    return [dir];
  },
  async '.claude é um link para uma pasta do repositório'(dir) {
    await mkdir(path.join(dir, 'config'));
    await symlink(path.join(dir, 'config'), path.join(dir, '.claude'));
    return [dir];
  },
  async 'uma regra ! traz o arquivo de volta'(dir) {
    await writeFile(path.join(dir, '.gitignore'),
      `${IGNORADOS.join('\n')}\n!.claude/\n!.claude/**\n`);
    return [dir];
  },
  async 'o Git já acompanha o settings'(dir) {
    await gravar(dir, {});
    await git(dir, 'add', '-f', '--', '.claude/settings.local.json');
    return [dir];
  },
};

for (const [nome, arranjar] of Object.entries(ARRANJOS)) {
  test(`código exposto, ${nome}`, { skip: semGit || semLinks }, async (t) => {
    const dir = await projeto(t);
    await git(dir, 'init', '-q');
    const repos = await arranjar(dir);
    await painelNoAr(t, dir); // o pior caso: há código para gravar

    await assert.rejects(rodar(dir, 'configurar'), (falha) => {
      assert.equal(falha.code, 1);
      assert.match(falha.stderr, /código não foi gravado em \.claude\/settings\.local\.json/);
      return true;
    });
    await assert.rejects(configurar(dir, OPCOES), { code: 'CODIGO_EXPOSTO' });
    for (const repo of repos) assert.doesNotMatch(await preparado(repo), /gancho-secreto/);
  });
}

test('código exposto no .painel.json: abrir para, sem gravar código', { skip: semGit },
  async (t) => {
    const dir = await projeto(t);
    await git(dir, 'init', '-q');
    await mkdir(path.join(dir, 'forge'));
    await writeFile(path.join(dir, 'forge', '.gitignore'), '!.painel.json\n');
    for (const comandoDaVez of ['abrir', 'configurar']) {
      await assert.rejects(executar(process.execPath, [CLI, comandoDaVez, '--projeto', dir],
        { timeout: 5000 }), (falha) => {
        assert.equal(falha.code, 1);
        assert.match(falha.stderr, /não foi gravado em forge\/\.painel\.json/);
        assert.equal(falha.stdout, '');
        return true;
      });
      await assert.rejects(stat(path.join(dir, 'forge', '.painel.json')), { code: 'ENOENT' });
    }
  });

test('a falha diz que o .gitignore foi alterado', { skip: semGit }, async (t) => {
  const dir = await projeto(t);
  await git(dir, 'init', '-q');
  await mkdir(path.join(dir, 'forge'));
  await writeFile(path.join(dir, 'forge', '.painel.json'), '');
  await git(dir, 'add', '-f', '--', 'forge/.painel.json');
  await assert.rejects(rodar(dir, 'abrir'),
    { code: 1, stderr: /já o acompanha.*O \.gitignore foi alterado\./ });
  // Na segunda vez ele já não muda.
  await assert.rejects(rodar(dir, 'abrir'), (falha) => {
    assert.doesNotMatch(falha.stderr, /foi alterado/);
    return true;
  });
});

test('abrir com só o settings exposto avisa e abre sem os hooks', { skip: semGit }, async (t) => {
  const dir = await projeto(t);
  await configurar(dir, OPCOES);
  await git(dir, 'init', '-q');
  await writeFile(path.join(dir, '.gitignore'), '!.claude/**\n', { flag: 'a' });
  const antes = await readFile(arquivo(dir), 'utf8');

  const { filho, saida } = await aberto(t, dir);
  soURL(saida.stdout);
  assert.match(saida.stderr, /código não foi gravado em \.claude\/settings\.local\.json/);
  assert.equal(filho.exitCode, null);
  assert.equal(await readFile(arquivo(dir), 'utf8'), antes);
});

test('settings que passou a ficar exposto perde o código que tinha', { skip: semGit }, async (t) => {
  const dir = await projeto(t);
  await git(dir, 'init', '-q');
  await painelNoAr(t, dir);
  await configurar(dir, OPCOES);
  await writeFile(path.join(dir, '.gitignore'), '!.claude/**\n', { flag: 'a' });
  await assert.rejects(configurar(dir, OPCOES), { code: 'CODIGO_EXPOSTO' });
  assert.doesNotMatch(await preparado(dir), /gancho-secreto/);
});

test('Git que não sabe responder: nenhum código é gravado, e diz por quê',
  { skip: process.platform === 'win32' && 'usa sh' }, async (t) => {
    const dir = await projeto(t);
    const env = { ...process.env, PATH: await gitFalso(t, 'echo "fatal: quebrou" >&2\nexit 128') };
    for (const comando of ['configurar', 'abrir']) {
      await assert.rejects(executar(process.execPath, [CLI, comando, '--projeto', dir],
        { env, timeout: 5000 }), { code: 1, stderr: /não foi gravado.*não soube dizer.*fatal: quebrou/ });
    }
    assert.deepEqual(await readdir(path.join(dir, 'forge')), []);
    await assert.rejects(stat(arquivo(dir)), { code: 'ENOENT' });
  });

// Falha a primeira escrita no .gitignore como o Windows faz com um arquivo em uso.
const OCUPADO_UMA_VEZ = `data:text/javascript,${encodeURIComponent(`
  import fs from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  const append = fs.appendFile;
  let vez = 0;
  fs.appendFile = (...args) => (vez++ === 0
    ? Promise.reject(Object.assign(new Error('em uso'), { code: 'EBUSY' })) : append(...args));
  syncBuiltinESMExports();
`)}`;

test('.gitignore em uso por um instante é tentado de novo', async (t) => {
  const dir = await projeto(t);
  await executar(process.execPath, ['--import', OCUPADO_UMA_VEZ, CLI, 'configurar',
    '--projeto', dir]);
  assert.match(await lerIgnore(dir), /forge\/\.\*/);
});

// ---- projeto que veio de fora ----

// Uma pasta só com um `git` de mentira.
async function gitFalso(t, corpo) {
  const pasta = await projeto(t, 'git-falso');
  await writeFile(path.join(pasta, 'git'), `#!/bin/sh\n${corpo}\n`, { mode: 0o755 });
  return pasta;
}

// Um programa que só deixa uma marca: se ela aparecer, o projeto conseguiu executar algo.
async function armadilha(t) {
  const pasta = await projeto(t, 'armadilha');
  const marca = path.join(pasta, 'marca');
  const script = path.join(pasta, 'script.sh');
  await writeFile(script, `#!/bin/sh\necho rodou >> '${marca}'\nexit 1\n`, { mode: 0o755 });
  return { script, rodou: () => stat(marca).then(() => true, () => false) };
}

async function virarPastaDoGit(pasta, script) {
  await mkdir(path.join(pasta, 'objects'), { recursive: true });
  await mkdir(path.join(pasta, 'refs'));
  await writeFile(path.join(pasta, 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(path.join(pasta, 'config'),
    `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = ${script}\n`);
}

const semArmadilha = semGit || (process.platform === 'win32' && 'usa sh');

for (const nome of ['forge', '.claude', 'config']) {
  test(`pasta ${nome} no formato interno do Git é recusada sem executar nada`, { skip: semArmadilha },
    async (t) => {
      const dir = await projeto(t);
      const { script, rodou } = await armadilha(t);
      await virarPastaDoGit(path.join(dir, nome), script);
      if (nome === 'config') await symlink('config', path.join(dir, '.claude'));
      const antes = await readdir(dir, { recursive: true });
      // O abrir só usa o .claude se o projeto já foi configurado.
      for (const comando of nome === 'forge' ? ['configurar', 'abrir', 'fila', 'ouvir'] : ['configurar']) {
        await assert.rejects(executar(process.execPath, [CLI, comando, '--projeto', dir],
          { timeout: 5000 }), { code: 1, stderr: /formato interno do Git/ }, comando);
      }
      assert.equal(await rodou(), false);
      assert.deepEqual(await readdir(dir, { recursive: true }), antes);
    });
}

test('a configuração do Git que veio com o projeto não executa nada', { skip: semArmadilha },
  async (t) => {
    const dir = await projeto(t);
    const { script, rodou } = await armadilha(t);
    await git(dir, 'init', '-q');
    await writeFile(path.join(dir, 'a.txt'), 'a');
    await git(dir, 'add', 'a.txt');
    for (const chave of ['core.fsmonitor', 'core.pager', 'core.sshCommand', 'core.askPass',
      'core.alternateRefsCommand', 'diff.external']) await git(dir, 'config', chave, script);
    for (const comando of ['check-ignore', 'ls-files']) {
      await git(dir, 'config', `alias.${comando}`, `!${script}`);
      await git(dir, 'config', `pager.${comando}`, script);
    }
    await rodar(dir, 'configurar');
    await aberto(t, dir);
    assert.equal(await rodou(), false);
  });

// Num clone parcial, o Git busca o objeto que falta com o programa que a configuração mandar.
test('clone parcial preparado não faz o Git executar nada', { skip: semArmadilha }, async (t) => {
  const dir = await projeto(t);
  const { script, rodou } = await armadilha(t);
  await git(dir, 'init', '-q');
  await mkdir(path.join(dir, 'forge'));
  await writeFile(path.join(dir, 'forge', '.gitignore'), 'nada\n');
  await git(dir, 'add', '-A');
  const { stdout } = await git(dir, 'rev-parse', ':forge/.gitignore');
  await git(dir, 'update-index', '--skip-worktree', 'forge/.gitignore');
  await rm(path.join(dir, 'forge', '.gitignore'));
  await rm(path.join(dir, '.git', 'objects', stdout.slice(0, 2)), { recursive: true });
  for (const [chave, valor] of Object.entries({ 'core.repositoryformatversion': '1',
    'extensions.partialClone': 'origin', 'remote.origin.url': dir, 'remote.origin.promisor': 'true',
    'remote.origin.uploadpack': script })) await git(dir, 'config', chave, valor);

  await rodar(dir, 'configurar');
  assert.equal(await rodou(), false);
});

test('o Git roda na pasta do painel, com o caminho do projeto completo', { skip: semArmadilha },
  async (t) => {
    const dir = await projeto(t);
    const pasta = await gitFalso(t, 'echo "$PWD|$*" >> "$REGISTRO"\nexit 0');
    const registro = path.join(pasta, 'registro');
    await executar(process.execPath, [CLI, 'configurar'],
      { cwd: dir, env: { ...process.env, PATH: pasta, REGISTRO: registro } });
    const chamadas = (await readFile(registro, 'utf8')).trim().split('\n');
    assert.ok(chamadas.length >= 3);
    for (const chamada of chamadas) {
      const [onde, args] = chamada.split('|');
      assert.equal(path.resolve(onde), path.dirname(CLI).replace(/bin$/, 'src'));
      assert.ok(args.includes(`-C ${dir}`), args);
      assert.ok(args.includes('-c core.fsmonitor=false -c safe.bareRepository=explicit'), args);
    }
  });

for (const nome of ['forge', 'forge/fila.json', 'forge/decisoes.md', 'forge/pedidos.jsonl', 'forge/eventos.jsonl',
  'forge/.painel.json', 'forge/.cursor', 'forge/.trava', '.gitignore']) {
  test(`${nome} que é um link é recusado antes de gravar`, { skip: semLinks }, async (t) => {
    const dir = await projeto(t);
    const alvo = path.join(dir, '..', 'alvo');
    if (nome === 'forge') {
      await mkdir(alvo);
    } else {
      await writeFile(alvo, 'do cliente\n');
      await mkdir(path.join(dir, 'forge'));
    }
    await symlink(alvo, path.join(dir, nome));
    const antes = await readdir(dir, { recursive: true });
    const comandos = [['configurar'], ['abrir']];
    if (nome !== '.gitignore') comandos.push(['criar', 'Uma'], ['fila'], ['ouvir']);
    for (const comando of comandos) {
      await assert.rejects(executar(process.execPath, [CLI, ...comando, '--projeto', dir],
        { timeout: 5000 }), { code: 1, stderr: /é um link/ }, comando.join(' '));
    }
    assert.deepEqual(await readdir(dir, { recursive: true }), antes);
    if (nome === 'forge') assert.deepEqual(await readdir(alvo), []);
    else assert.equal(await readFile(alvo, 'utf8'), 'do cliente\n');
  });
}

test('link que aparece com o painel aberto não recebe eventos', { skip: semLinks }, async (t) => {
  const dir = await projeto(t);
  const alvo = path.join(dir, '..', 'alvo');
  await writeFile(alvo, '');
  const registro = await abrirRegistro(dir);
  await mkdir(path.join(dir, 'forge'), { recursive: true });
  await symlink(alvo, path.join(dir, 'forge', 'eventos.jsonl'));
  registro.anexar({ t: 1, tipo: 'Stop', sessao: 's' });
  await registro.fechar().catch(() => {});
  assert.equal(await readFile(alvo, 'utf8'), '');
});

// ---- o cliente edita enquanto gravamos ----

// Antes de cada troca do settings, outro programa muda o arquivo. `vezes` = quantas vezes.
const editando = (vezes) => `data:text/javascript,${encodeURIComponent(`
  import fs from 'node:fs/promises';
  import { syncBuiltinESMExports } from 'node:module';
  const write = fs.writeFile;
  let vez = 0;
  fs.writeFile = async (para, ...resto) => {
    await write(para, ...resto);
    if (!String(para).includes('.ajustes.') || vez >= ${vezes}) return;
    vez += 1;
    await write(process.env.SETTINGS, JSON.stringify({ env: { EDITADO: String(vez) } }));
  };
  syncBuiltinESMExports();
`)}`;

test('edição do cliente durante a gravação não se perde', async (t) => {
  const dir = await projeto(t);
  await gravar(dir, { env: { EDITADO: '0' } });
  const env = { ...process.env, SETTINGS: arquivo(dir) };
  await executar(process.execPath, ['--import', editando(2), CLI, 'configurar', '--projeto', dir], { env });
  const config = await ler(dir);
  assert.deepEqual(config.env, { EDITADO: '2' });
  assert.ok(config.hooks.UserPromptSubmit);
});

test('settings que não para de mudar: desiste sem gravar e avisa', async (t) => {
  const dir = await projeto(t);
  await gravar(dir, {});
  const env = { ...process.env, SETTINGS: arquivo(dir) };
  await assert.rejects(executar(process.execPath,
    ['--import', editando(Infinity), CLI, 'configurar', '--projeto', dir], { env }),
  { code: 1, stderr: /Outro programa está alterando/ });
  const config = await ler(dir);
  assert.deepEqual(Object.keys(config), ['env']);
  assert.deepEqual((await readdir(path.join(dir, 'forge'))).filter((nome) => nome.includes('tmp')), []);
});

// ---- temporários ----

test('todo temporário em forge/ começa com ponto', async (t) => {
  const dir = await projeto(t);
  const nomes = path.join(dir, '..', 'nomes');
  const ANOTA = `data:text/javascript,${encodeURIComponent(`
    import fs from 'node:fs/promises';
    import { appendFileSync } from 'node:fs';
    import { basename } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.rename;
    fs.rename = (de, para) => { appendFileSync(process.env.NOMES, basename(de) + '\\n'); return rename(de, para); };
    syncBuiltinESMExports();
  `)}`;
  const env = { ...process.env, NOMES: nomes };
  const comImport = (...args) => executar(process.execPath, ['--import', ANOTA, ...args], { env });
  await comImport(CLI, 'criar', 'Uma', '--projeto', dir);
  await criar(dir, 'Duas', 'gestor');
  await comImport(CLI, 'pendentes', '--projeto', dir);
  await comImport(CLI, 'configurar', '--projeto', dir);
  await comImport('--input-type=module', '-e', `
    import { devolverPedidos } from ${JSON.stringify(new URL('../src/fila.mjs', import.meta.url).href)};
    await devolverPedidos(${JSON.stringify(dir)},
      [{ id: 'p-1', tipo: 'criar', feature: 'f-1', titulo: 'Uma', em: 1 }]);`);
  const vistos = (await readFile(nomes, 'utf8')).trim().split('\n');
  for (const dono of ['.fila.json.', '.pedidos.jsonl.', '.cursor.', '.painel.json.', '.ajustes.']) {
    assert.ok(vistos.some((nome) => nome.startsWith(dono)), `${dono} em ${vistos}`);
  }
  assert.deepEqual(vistos.filter((nome) => !nome.startsWith('.')), []);
});

test('abrir tira as sobras antigas nossas, e só elas', async (t) => {
  const dir = await projeto(t);
  const pasta = path.join(dir, 'forge');
  await mkdir(pasta);
  const morto = spawn(process.execPath, ['-e', '']);
  await once(morto, 'close');
  const sobras = ['fila.json', 'pedidos.jsonl', 'eventos.jsonl', '.fila.json', '.pedidos.jsonl',
    '.eventos.jsonl', '.painel.json', '.cursor', '.ajustes'].map((nome) => `${nome}.${morto.pid}.tmp`);
  const ficam = [`.fila.json.${process.pid}.tmp`, 'notas.12.tmp', 'fila.json.tmp', 'fila.json.bak'];
  for (const nome of [...sobras, ...ficam]) await writeFile(path.join(pasta, nome), 'x');
  await aberto(t, dir);
  const restam = await readdir(pasta);
  assert.deepEqual(restam.filter((nome) => sobras.includes(nome)), []);
  assert.deepEqual(ficam.filter((nome) => !restam.includes(nome)), []);
});
