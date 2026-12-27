#!/usr/bin/env node
// Linha de comando do painel: abre o servidor, configura o projeto, atualiza features e leva
// ao agente os pedidos do gestor.
import { AsyncLocalStorage } from 'node:async_hooks';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { acompanhados, conferirAjustes, conferirPainel, configurado, configurar, protegerDoGit,
  retirar, temHooksHTTP } from '../src/configurar.mjs';
import { traduzir } from '../src/disco.mjs';
import { lerEntrada } from '../src/entrada.mjs';
import { criar, definirDados, devolverPedidos, etapa, lerFila, pedidosNovos, pedirAprovacao, relatar,
  responder } from '../src/fila.mjs';
import { lerPainel, limparSobras, noAr, obterPainel, salvarPainel, situacao, urlDoPainel, vivo }
  from '../src/painel.mjs';
import { iniciar } from '../src/servidor.mjs';
import { comTrava } from '../src/trava.mjs';

const CLI = fileURLToPath(import.meta.url);
const CONFERENCIA = 500;
// `pendentes` roda antes de cada mensagem do gestor: não fica esperando a fila.
const ESPERA_PENDENTES = 300;
// Quanto `pendentes` espera o painel responder antes de desistir.
const ESPERA_PAINEL = 500;
const SINAIS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const PORTA_INDISPONIVEL = new Set(['PORTA_OCUPADA', 'EACCES']);
const PASSAGEIROS = new Set(['FILA_OCUPADA', 'DISCO_INDISPONIVEL']);
const MARCA = '\0'; // nenhum argumento de verdade traz este caractere
const OPCOES = { projeto: { type: 'string' } };

const AJUDA = `Uso: forge <comando> [--projeto <pasta>]

  abrir                          liga o painel e mostra o endereço
  configurar                     liga o projeto ao painel (hooks do Claude Code)
  criar <titulo>                 põe uma feature na fila
  etapa <id> <etapa> <valor>     atualiza uma etapa
  dados <id> <consulta|altera>   diz se a feature altera dados
  pedir <id> <plano|entrega>     pede a aprovação do gestor
  resposta <id> <aprovar|ajustar> [comentario]
                                 registra o que o gestor respondeu na conversa
  relato <id> <texto>            registra o relato do Revisor
  fila                           mostra a fila em JSON
  ouvir                          mostra cada pedido novo, sem encerrar
  pendentes                      mostra os pedidos novos e sai

Com - no lugar do comentario ou do texto, ele é lido da entrada padrão.
`;

const COMANDOS = new Map([
  ['abrir', { args: [], rodar: abrir }],
  ['configurar', { args: [], rodar: configurarProjeto }],
  ['criar', { args: ['titulo'], rodar: acao((dir, titulo) => criar(dir, titulo, 'agente')) }],
  ['etapa', { args: ['id', 'etapa', 'valor'], rodar: acao(etapa) }],
  ['dados', { args: ['id', 'consulta|altera'], rodar: acao(definirDados) }],
  ['pedir', { args: ['id', 'plano|entrega'], rodar: acao(pedirAprovacao) }],
  ['resposta', { args: ['id', 'aprovar|ajustar'], opcional: 'comentario',
    rodar: acao(async (dir, id, valor, comentario) => responder(dir, id, valor, 'agente', null,
      await textoDe(comentario))) }],
  ['relato', { args: ['id', 'texto'], rodar: acao(async (dir, id, texto) => relatar(dir, id, await textoDe(texto))) }],
  ['fila', { args: [], rodar: acao(lerFila) }],
  ['ouvir', { args: [], rodar: ouvir }],
  ['pendentes', { args: [], rodar: pendentes }],
]);

// Quem lê a saída pode ir embora (| head, Monitor encerrado): cada escrita trata o seu erro.
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

try {
  await principal(process.argv.slice(2));
} catch (falha) {
  process.stderr.write(`${mensagem(falha)}\n`);
  // `pendentes` roda antes de cada mensagem do gestor e não pode travar a conversa.
  process.exitCode = ehPendentes(process.argv.slice(2)) ? 0 : 1;
}

async function principal(argv) {
  const { projeto, positionals } = lerArgumentos(argv);
  const [nome, ...args] = positionals;
  if (nome === undefined) {
    process.stdout.write(AJUDA);
    return;
  }
  const comando = COMANDOS.get(nome);
  if (!comando) throw erro(`Comando desconhecido: ${nome}. Rode sem comando para ver a ajuda.`);
  const sobram = args.length - comando.args.length;
  if (sobram < 0 || sobram > (comando.opcional ? 1 : 0)) {
    const uso = [nome, ...comando.args.map((a) => `<${a}>`), ...(comando.opcional ? [`[${comando.opcional}]`] : [])];
    throw erro(`Uso: forge ${uso.join(' ')}`);
  }
  const dir = path.resolve(projeto);
  const pasta = await stat(dir).catch(() => null);
  if (!pasta?.isDirectory()) throw erro(`A pasta do projeto não existe: ${dir}`);
  await comando.rodar(dir, ...args);
}

// Um texto pode começar com traço ("- faltou o filtro"). Opção nenhuma tem espaço no nome: a marca
// impede que ele seja lido como uma.
function lerArgumentos(argv) {
  const marcar = (arg) => (/^-[^=]*\s/.test(arg) ? MARCA + arg : arg);
  const desmarcar = (arg) => (arg.startsWith(MARCA) ? arg.slice(MARCA.length) : arg);
  try {
    const { values, positionals } = parseArgs({ args: argv.map(marcar), options: OPCOES, allowPositionals: true });
    return { projeto: desmarcar(values.projeto ?? '.'), positionals: positionals.map(desmarcar) };
  } catch {
    throw erro('Opção inválida ou sem valor. A única opção é --projeto <pasta>.');
  }
}

// Vale mesmo com argumentos errados, em qualquer ordem.
function ehPendentes(argv) {
  const { positionals } = parseArgs({ args: argv, options: OPCOES, strict: false });
  return positionals[0] === 'pendentes';
}

// - no lugar do texto: vem da entrada. É lido antes de a fila travar.
function textoDe(arg) {
  return arg === '-' ? lerEntrada(process.stdin) : arg;
}

// Comandos que só chamam a fila e mostram o resultado.
function acao(fazer) {
  return async (dir, ...args) => {
    process.stdout.write(`${JSON.stringify(await fazer(dir, ...args), null, 2)}\n`);
  };
}

async function abrir(dir) {
  const sinal = aguardarSinal();
  const { servidor, painel } = await protegendo(dir, () => ligar(dir));
  await limparSobras(dir).catch(() => {}); // sobra não impede o painel de abrir
  await avisarAcompanhados(dir);
  await atualizarHooks(dir);
  // O endereço sai por último: quando aparece, os hooks já estão no lugar.
  process.stdout.write(`${urlDoPainel(painel)}\n`);
  if (!servidor) return; // já estava no ar: os hooks são de quem o ligou
  await sinal;
  await encerrarPainel(dir, servidor);
}

// Antes de qualquer código ir para o disco: .gitignore em dia e .painel.json fora do Git.
async function protegendo(dir, fazer) {
  const ignorou = await protegerDoGit(dir);
  try {
    await conferirPainel(dir);
    return await fazer(ignorou);
  } catch (falha) {
    if (!ignorou) throw falha;
    throw erro(`${mensagem(falha)} O .gitignore foi alterado.`);
  }
}

// Retira os hooks HTTP e só então fecha. Falhar ao retirar não prende a saída.
async function encerrarPainel(dir, servidor) {
  let fechado;
  try {
    await comTrava(dir, async () => {
      const painel = await lerPainel(dir);
      // Se outro servidor assumiu o projeto, os hooks agora são dele.
      if (!painel || painel.pid === process.pid || await situacao(painel) === 'fora') {
        await retirar(dir);
      }
      // Para de escutar ainda sob a trava: ninguém repõe hooks para um painel que está saindo.
      fechado = servidor.fechar();
    });
  } catch (falha) {
    process.stderr.write(`Os hooks do painel não foram retirados. ${mensagem(falha)}\n`);
  }
  await (fechado ?? servidor.fechar());
}

// Um servidor por projeto: conferir e ligar acontecem sob a trava.
async function ligar(dir) {
  await obterPainel(dir);
  // O servidor nasce fora do contexto da trava; dentro, herdaria o limite de tentativas dela.
  const foraDaTrava = AsyncLocalStorage.snapshot();
  let servidor = null;
  try {
    return await comTrava(dir, async () => {
      const painel = await lerPainel(dir);
      const situacao = await noAr(painel);
      if (situacao === 'no-ar') return { servidor: null, painel };
      if (situacao === 'mudo' && vivo(painel.pid)) {
        // O número pode ter passado para outro programa: não mande encerrar.
        throw erro('O painel deste projeto parece aberto, mas não responde. Se houver um terminal com '
          + 'ele, feche-o com Ctrl+C e tente de novo. Se não houver, reinicie o computador.');
      }
      // Só os códigos saem do arquivo: ele pode ter vindo de fora com outras opções.
      const { codigo, codigoHook } = painel;
      const ligarNa = (porta) => foraDaTrava(() => iniciar({ dir, porta, codigo, codigoHook }));
      try {
        servidor = await ligarNa(painel.porta);
      } catch (falha) {
        if (!PORTA_INDISPONIVEL.has(falha.code)) throw falha;
        servidor = await ligarNa(0);
        process.stderr.write(`A porta ${painel.porta} está em uso por outro programa. `
          + `O painel passou para a porta ${servidor.porta}.\n`);
      }
      const atual = { ...painel, porta: servidor.porta, pid: process.pid };
      await salvarPainel(dir, atual);
      return { servidor, painel: atual };
    });
  } catch (falha) {
    await servidor?.fechar();
    throw falha;
  }
}

async function configurarProjeto(dir) {
  await conferirAjustes(dir);
  await protegendo(dir, async (ignorou) => {
    await obterPainel(dir);
    const { alterados } = await configurar(dir, { cli: CLI });
    if (ignorou) alterados.unshift('.gitignore');
    await avisarAcompanhados(dir);
    const linhas = alterados.map((arquivo) => `Alterado: ${arquivo}\n`).join('');
    process.stdout.write(linhas || 'O projeto já estava configurado.\n');
  });
}

function avisar(avisos) {
  for (const aviso of avisos) process.stderr.write(`${aviso}\n`);
}

async function avisarAcompanhados(dir) {
  const arquivos = await acompanhados(dir);
  if (arquivos.length > 0) {
    avisar([`Atenção: o Git já acompanha ${arquivos.join(', ')}. O .gitignore não basta; `
      + 'tire do Git com "git rm --cached" antes de enviar o projeto.']);
  }
}

// Põe em dia os hooks de um projeto já configurado (HTTP, porta, código ou Node novos). Sem
// mudança, nada é gravado. Falhar aqui não derruba o painel.
async function atualizarHooks(dir) {
  try {
    if (await configurado(dir)) await configurar(dir, { cli: CLI });
    else avisar(['Falta ligar o Claude Code ao painel: rode o comando configurar neste projeto.']);
  } catch (falha) {
    process.stderr.write(`Os hooks do projeto não foram atualizados. ${mensagem(falha)}\n`);
  }
}

async function ouvir(dir) {
  const parar = new AbortController();
  aguardarSinal().then(() => parar.abort());
  let avisado = false;
  while (!parar.signal.aborted) {
    try {
      if (!await entregar(dir)) return;
      avisado = false;
    } catch (falha) {
      if (!PASSAGEIROS.has(falha.code)) throw falha;
      if (!avisado) process.stderr.write(`${falha.message}\n`);
      avisado = true;
    }
    await esperar(CONFERENCIA, undefined, { signal: parar.signal }).catch(() => {});
  }
}

async function pendentes(dir) {
  aguardarSinal(); // um sinal não interrompe a entrega; o processo sai quando ela acaba
  try {
    await entregar(dir, { espera: ESPERA_PENDENTES });
  } catch (falha) {
    // Fila ocupada: os pedidos ficam para a próxima mensagem.
    if (falha.code !== 'FILA_OCUPADA') throw falha;
  } finally {
    await limparHooks(dir);
  }
}

// O painel caiu sem encerrar direito: tira os hooks HTTP que ficaram para trás.
async function limparHooks(dir) {
  try {
    if (!await temHooksHTTP(dir)) return;
    await comTrava(dir, async () => {
      const painel = await lerPainel(dir);
      if (!painel || await situacao(painel, ESPERA_PAINEL) === 'fora') await retirar(dir);
    }, ESPERA_PENDENTES);
  } catch {
    // Nunca falha a conversa por isso: a próxima mensagem tenta de novo.
  }
}

// Uma linha por pedido. Devolve false se ninguém mais está lendo; o que não saiu volta à fila.
async function entregar(dir, opcoes) {
  const pedidos = await pedidosNovos(dir, opcoes);
  let saiu = 0;
  try {
    while (saiu < pedidos.length && await escrever(linhaDoPedido(pedidos[saiu]))) saiu += 1;
  } finally {
    if (saiu < pedidos.length) await devolver(dir, pedidos.slice(saiu));
  }
  return saiu === pedidos.length;
}

// O título vem do gestor: entre aspas e escapado, nunca abre uma segunda linha.
function linhaDoPedido({ tipo, feature, etapa: respondida, titulo }) {
  // O JSON.stringify deixa passar DEL, os controles C1 (U+0085 quebra linha) e U+2028/2029.
  const citado = JSON.stringify(titulo).replace(/[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const campo = respondida ? ` etapa=${respondida}` : '';
  return `PEDIDO ${tipo} feature=${feature}${campo} ${citado}\n`;
}

function escrever(texto) {
  return new Promise((resolve) => {
    process.stdout.write(texto, (falha) => resolve(!falha));
  });
}

async function devolver(dir, pedidos) {
  try {
    await devolverPedidos(dir, pedidos);
  } catch (falha) {
    const features = pedidos.map((pedido) => pedido.feature).join(', ');
    process.stderr.write(`Estes pedidos não foram entregues e não voltaram para a fila: ${features}. `
      + `${mensagem(falha)}\n`);
  }
}

function aguardarSinal() {
  // `on`, não `once`: um segundo sinal também não derruba no meio.
  return new Promise((resolve) => {
    for (const sinal of SINAIS) process.on(sinal, resolve);
  });
}

// Só mostra mensagens nossas; as do Node e do sistema vêm em inglês.
function mensagem(falha) {
  const { code, message } = traduzir(falha);
  return code && !code.startsWith('ERR_') ? message : 'Algo deu errado. Tente de novo.';
}

function erro(texto) {
  return Object.assign(new Error(texto), { code: 'USO' });
}
