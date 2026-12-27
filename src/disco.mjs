// Leitura e gravação dos arquivos do painel, e o que ele se recusa a tocar. O projeto pode vir de
// fora (clone, zip): um link nos nossos arquivos faria o painel gravar em qualquer lugar da máquina.
import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';

const INTERVALO = 25;
const SEM_TRAVA = 500;
const NOSSOS = new Set(['fila.json', 'decisoes.md', 'pedidos.jsonl', 'eventos.jsonl', '.painel.json',
  '.cursor', '.trava']);
const saldo = new AsyncLocalStorage();
// No Windows, um arquivo sendo apagado ou trocado dá EPERM/EACCES por instantes.
export const PASSAGEIROS = new Set(['EPERM', 'EACCES', 'EBUSY']);

// Todas as tentativas feitas sob o mesmo saldo gastam dele; não use uma dentro de outra.
export async function comRetentativa(acao) {
  const conta = saldo.getStore() ?? { resta: SEM_TRAVA };
  for (;;) {
    const inicio = Date.now();
    try {
      return await acao();
    } catch (erro) {
      if (!PASSAGEIROS.has(erro.code) || conta.resta <= 0) throw erro;
      await esperar(INTERVALO);
      conta.resta -= Date.now() - inicio;
    }
  }
}

export function comSaldo(resta, acao) {
  return saldo.run({ resta }, acao);
}

// Erro do sistema (EACCES, ENOSPC...) vira um só, que o gestor entende. Os nossos passam.
export function traduzir(erro) {
  if (!/^E[A-Z0-9]+$/.test(erro?.code)) return erro;
  const mensagem = 'Não foi possível ler ou gravar no disco. Tente de novo.';
  return Object.assign(new Error(mensagem, { cause: erro }), { code: 'DISCO_INDISPONIVEL' });
}

export function nuloSeNaoExiste(falha) {
  if (falha.code === 'ENOENT') return null;
  throw falha;
}

// null = o arquivo não existe.
export async function lerTexto(arquivo) {
  try {
    return await comRetentativa(() => readFile(arquivo, 'utf8')).catch(nuloSeNaoExiste);
  } catch (falha) {
    throw traduzir(falha);
  }
}

// null = o arquivo não existe.
export async function medir(arquivo) {
  const dados = await comRetentativa(() => stat(arquivo)).catch(nuloSeNaoExiste);
  return dados?.size ?? null;
}

// Troca o arquivo de uma vez: quem lê vê o antigo ou o novo, nunca pela metade. O temporário
// começa com ponto, para o .gitignore cobrir uma sobra. `antes` roda logo antes da troca.
export async function trocarArquivo(arquivo, conteudo, { mode, temporario = provisorio(arquivo), antes } = {}) {
  try {
    await rm(temporario, { force: true }); // uma sobra manteria a permissão antiga
    await writeFile(temporario, conteudo, { mode, flag: 'wx' }); // 'wx' não segue link
    await antes?.();
    await comRetentativa(() => rename(temporario, arquivo));
  } finally {
    await rm(temporario, { force: true });
  }
}

function provisorio(arquivo) {
  const nome = path.basename(arquivo);
  return path.join(path.dirname(arquivo), `${nome.startsWith('.') ? '' : '.'}${nome}.${process.pid}.tmp`);
}

// O dono de uma sobra de trocarArquivo, também com os nomes antigos, sem ponto. null = não é nossa.
export function donoDaSobra(nome) {
  const [, dono] = /^\.?(?:fila\.json|pedidos\.jsonl|eventos\.jsonl|painel\.json|cursor|ajustes)\.(\d+)\.tmp$/
    .exec(nome) ?? [];
  return dono ? Number(dono) : null;
}

// O caminho sem links, mesmo que o fim dele ainda não exista.
export async function real(caminho) {
  try {
    return await realpath(caminho);
  } catch (falha) {
    if (falha.code !== 'ENOENT') throw traduzir(falha);
    return path.join(await real(path.dirname(caminho)), path.basename(caminho));
  }
}

// ---------- recusas

// Chame antes de ler ou gravar qualquer coisa em forge/.
export async function conferirForge(dir) {
  const pasta = path.join(dir, 'forge');
  await recusarLink(pasta, 'A pasta forge');
  const itens = await listar(pasta);
  const link = itens.find((item) => NOSSOS.has(item.name.toLowerCase()) && item.isSymbolicLink());
  if (link) throw linkRecusado(`O forge/${link.name}`);
  if (pareceGit(itens)) throw pastaDoGit('forge');
}

export async function recusarLink(arquivo, nome) {
  const info = await lstat(arquivo).catch(nuloSeNaoExiste).catch((falha) => { throw traduzir(falha); });
  if (info?.isSymbolicLink()) throw linkRecusado(nome);
}

// Uma pasta com o formato interno do Git traz configuração própria, que pode mandar o Git
// executar programas.
export async function recusarPastaDoGit(pasta, nome) {
  if (pareceGit(await listar(pasta))) throw pastaDoGit(nome);
}

function pareceGit(itens) {
  const nomes = new Set(itens.map((item) => item.name.toLowerCase()));
  return nomes.has('head') && ['objects', 'refs', 'commondir'].some((nome) => nomes.has(nome));
}

async function listar(pasta) {
  try {
    return await readdir(pasta, { withFileTypes: true });
  } catch (falha) {
    if (falha.code === 'ENOENT') return [];
    throw traduzir(falha);
  }
}

export function foraDoProjeto(nome) {
  return Object.assign(new Error(`${nome} é um link para fora do projeto, e o painel não grava lá. `
    + 'Troque o link por um arquivo de verdade e tente de novo.'), { code: 'LINK_RECUSADO' });
}

function linkRecusado(nome) {
  return Object.assign(new Error(`${nome} é um link, e o painel não usa links ali. `
    + 'Troque o link por um arquivo ou pasta de verdade e tente de novo.'), { code: 'LINK_RECUSADO' });
}

function pastaDoGit(nome) {
  return Object.assign(new Error(`A pasta ${nome} tem o formato interno do Git, e o painel não a usa. `
    + 'Confira de onde veio o projeto, tire essa pasta e tente de novo.'), { code: 'PASTA_DO_GIT' });
}
