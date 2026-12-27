// Liga o projeto do cliente ao painel: grava os hooks em .claude/settings.local.json, que é do
// cliente (o que não for nosso fica como está), e tira os arquivos locais do Git.
import { appendFile, lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { comRetentativa, conferirForge, foraDoProjeto, lerTexto, real, recusarLink,
  recusarPastaDoGit, trocarArquivo } from './disco.mjs';
import { exposicao, rastreados } from './git.mjs';
import { lerPainel, situacao } from './painel.mjs';
import { comTrava } from './trava.mjs';

const AJUSTES = '.claude/settings.local.json';
const PAINEL = 'forge/.painel.json';
const IGNORADOS = [AJUSTES, 'forge/eventos.jsonl', 'forge/pedidos.jsonl', 'forge/.*'];
const EVENTOS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'PermissionRequest', 'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'Interrupt',
  'SessionEnd'];
// O arquivo é do cliente, que pode estar editando: se mudar entre ler e gravar, recomeça.
const TENTATIVAS = 5;

// Chame antes de gravar qualquer código no projeto. Devolve true se mexeu no .gitignore.
export async function protegerDoGit(dir) {
  // Antes da trava, que já cria a pasta forge/.
  await conferirForge(dir);
  await recusarLink(path.join(dir, '.gitignore'), 'O .gitignore');
  return comTrava(dir, () => ignorar(dir));
}

// Depois de protegerDoGit e antes de criar os códigos.
export async function conferirPainel(dir) {
  await conferir(PAINEL, path.join(await real(dir), PAINEL));
}

// Chame antes de gravar qualquer coisa: recusa um settings.local.json que leve para fora.
export async function conferirAjustes(dir) {
  await localizar(dir);
}

// Grava o pendentes, que marca o projeto como configurado. Os hooks HTTP só existem com o
// painel no ar: sem servidor, o Claude Code mostra um erro a cada ação.
export async function configurar(dir, { cli }) {
  await conferirAjustes(dir);
  await recusarLink(path.join(dir, '.gitignore'), 'O .gitignore');
  return comTrava(dir, async () => {
    const alterados = [];
    // Primeiro o .gitignore: o código não pode chegar ao disco antes de estar fora do Git.
    if (await ignorar(dir)) alterados.push('.gitignore');
    // Lidos sob a mesma trava que grava: porta e código não mudam no meio.
    const painel = await lerPainel(dir);
    const situacaoAtual = painel ? await situacao(painel) : 'fora';
    // Com o painel mudo, os HTTP ficam como estão (undefined).
    let gancho = null;
    if (situacaoAtual === 'mudo') gancho = undefined;
    if (situacaoAtual === 'no-ar') gancho = ganchoHTTP(painel);
    const nossos = {
      http: gancho,
      // Com args não há shell: espaço, acento e aspas no caminho chegam como estão.
      pendentes: {
        type: 'command',
        command: process.execPath,
        args: [cli, 'pendentes', '--projeto', dir],
        timeout: 5,
      },
    };
    try {
      if (await alterar(dir, nossos, { conferindo: true })) alterados.push(AJUSTES);
    } catch (falha) {
      // Um código que já estava lá sai.
      if (falha.code === 'CODIGO_EXPOSTO') await retirar(dir);
      throw falha;
    }
    return { alterados };
  });
}

// O projeto foi configurado? Quem marca é o pendentes.
export async function configurado(dir) {
  return temNosso(await lerAjustes(dir), 'pendentes');
}

export async function temHooksHTTP(dir) {
  return temNosso(await lerAjustes(dir), 'http');
}

// Tira só os nossos hooks HTTP. Chame sob a trava (comTrava). Devolve true se gravou.
export async function retirar(dir) {
  return await temHooksHTTP(dir) && alterar(dir, { http: null });
}

export const acompanhados = (dir) => rastreados(dir, IGNORADOS);

// `arquivo` é o caminho real de onde o código vai ficar.
async function conferir(nome, arquivo) {
  const motivo = await exposicao(arquivo);
  if (motivo) {
    throw Object.assign(new Error(`O código não foi gravado em ${nome}: ${motivo}.`),
      { code: 'CODIGO_EXPOSTO' });
  }
}

function ganchoHTTP({ porta, codigoHook }) {
  return {
    type: 'http',
    url: `http://127.0.0.1:${porta}/hook`,
    headers: { 'x-forge': codigoHook },
    timeout: 2,
  };
}

function temNosso(config, tipo) {
  return Object.values(config.hooks ?? {}).some((grupos) => Array.isArray(grupos)
    && grupos.some((grupo) => Array.isArray(grupo?.hooks)
      && grupo.hooks.some((hook) => tipoNosso(hook) === tipo)));
}

// Só acrescenta ao fim: o que já estava no arquivo não é reescrito.
async function ignorar(dir) {
  const arquivo = path.join(dir, '.gitignore');
  await recusarLink(arquivo, 'O .gitignore');
  const texto = await lerTexto(arquivo) ?? '';
  if (texto.includes('\0')) throw invalida('O .gitignore não está em texto UTF-8.');
  const linhas = new Set(texto.replace(/^\ufeff/, '').split('\n').map((linha) => linha.trimEnd()));
  const faltam = IGNORADOS.filter((linha) => !linhas.has(linha));
  if (faltam.length === 0) return false;
  const fim = texto.includes('\r\n') ? '\r\n' : '\n';
  const emenda = texto === '' || texto.endsWith('\n') ? '' : fim;
  await comRetentativa(() => appendFile(arquivo, `${emenda}${faltam.join(fim)}${fim}`));
  return true;
}

// Onde gravar: se o arquivo for um link, o alvo dele, desde que dentro do projeto.
async function localizar(dir) {
  const arquivo = path.join(dir, AJUSTES);
  const destino = await real(arquivo);
  const projeto = await real(dir);
  if (path.relative(projeto, destino).split(path.sep)[0] === '..'
    || path.isAbsolute(path.relative(projeto, destino))) throw foraDoProjeto(`O ${AJUSTES}`);
  for (let pasta = path.dirname(destino); pasta !== projeto; pasta = path.dirname(pasta)) {
    await recusarPastaDoGit(pasta, path.relative(projeto, pasta));
  }
  // Um link que aponta para o nada: gravar por cima dele o apagaria.
  const info = await lstat(destino).catch(() => null);
  if (info?.isSymbolicLink()) throw invalida(`O ${AJUSTES} é um link para um arquivo que não existe.`);
  return destino;
}

async function lerAjustes(dir) {
  return interpretar(await lerTexto(await localizar(dir)));
}

function interpretar(texto) {
  if (texto === null) return {};
  let config;
  try {
    config = JSON.parse(texto.replace(/^\ufeff/, ''));
  } catch {
    throw invalida(`O ${AJUSTES} não é um JSON válido. Corrija o arquivo e tente de novo.`);
  }
  validar(config);
  return config;
}

// Só o que vamos mexer precisa ter o formato esperado.
function validar(config) {
  const eventosValidos = (hooks) => ehObjeto(hooks)
    && EVENTOS.every((evento) => hooks[evento] === undefined || Array.isArray(hooks[evento]));
  if (!ehObjeto(config) || (config.hooks !== undefined && !eventosValidos(config.hooks))) {
    throw invalida(`O ${AJUSTES} não tem o formato esperado. Corrija o arquivo e tente de novo.`);
  }
}

// Para cada tipo nosso: um hook = pôr, null = tirar, undefined = deixar como está.
function aplicar(config, { http, pendentes }) {
  config.hooks ??= {};
  const { hooks } = config;
  const manter = new Set();
  if (http === undefined) manter.add('http');
  if (pendentes === undefined) manter.add('pendentes');
  for (const evento of new Set([...Object.keys(hooks), ...EVENTOS])) {
    const grupos = hooks[evento] === undefined ? [] : hooks[evento];
    if (!Array.isArray(grupos)) continue;
    const nossos = new Map();
    if (http && EVENTOS.includes(evento)) nossos.set('http', http);
    if (pendentes && evento === 'UserPromptSubmit') nossos.set('pendentes', pendentes);
    const novos = trocar(grupos, nossos, manter);
    if (novos.length === 0) {
      if (grupos.length > 0) delete hooks[evento];
    } else {
      hooks[evento] = novos;
    }
  }
}

// Põe cada hook nosso no lugar do antigo; o que sobrar de antigo sai e o que faltar vai no fim.
function trocar(grupos, nossos, manter) {
  const faltam = new Map(nossos);
  const novos = [];
  for (const grupo of grupos) {
    if (!Array.isArray(grupo?.hooks)) {
      novos.push(grupo);
      continue;
    }
    // Num grupo com matcher o nosso deixaria de valer para tudo.
    const valeParaTudo = [undefined, '', '*'].includes(grupo.matcher);
    const hooks = grupo.hooks.flatMap((hook) => {
      const tipo = tipoNosso(hook);
      if (!tipo || manter.has(tipo)) return [hook];
      const novo = valeParaTudo ? faltam.get(tipo) : undefined;
      if (!novo) return [];
      faltam.delete(tipo);
      return [novo];
    });
    // Um grupo que só tinha os nossos sai; um que o cliente deixou vazio fica.
    if (hooks.length > 0 || grupo.hooks.length === 0) novos.push({ ...grupo, hooks });
  }
  if (faltam.size > 0) novos.push({ hooks: [...faltam.values()] });
  return novos;
}

// 'http', 'pendentes' ou null (é do cliente).
function tipoNosso(hook) {
  if (hook?.type === 'http') {
    const cabecalhos = Object.keys(hook.headers ?? {});
    return cabecalhos.some((nome) => nome.toLowerCase() === 'x-forge') ? 'http' : null;
  }
  if (hook?.type !== 'command' || !Array.isArray(hook.args)) return null;
  const nosso = hook.args.includes('pendentes')
    && hook.args.some((arg) => /(^|[\\/])bin[\\/]forge\.mjs$/.test(arg));
  return nosso ? 'pendentes' : null;
}

// Põe ou tira os nossos hooks. Devolve true se gravou. `conferindo`: vai entrar um código, então
// antes de ler pergunta ao Git; a resposta demora, e a leitura tem de ficar perto da gravação.
async function alterar(dir, nossos, { conferindo = false } = {}) {
  for (let vez = 0; vez < TENTATIVAS; vez += 1) {
    const destino = await localizar(dir);
    if (conferindo) await conferir(AJUSTES, destino);
    const texto = await lerTexto(destino);
    const config = interpretar(texto);
    const antes = JSON.stringify(config);
    aplicar(config, nossos);
    if (JSON.stringify(config) === antes) return false;
    const intacto = async () => await localizar(dir) === destino && await lerTexto(destino) === texto;
    if (await gravar(dir, destino, config, intacto)) return true;
  }
  throw Object.assign(new Error(`Outro programa está alterando o ${AJUSTES}. O painel não gravou nada `
    + 'nele. Tente de novo.'), { code: 'CONFIG_MUDANDO' });
}

// Troca o arquivo de uma vez, legível só pelo dono: ele guarda o código dos hooks. O temporário
// fica em forge/, já fora do Git, para uma sobra não levar o código junto. Devolve false, sem
// gravar, se o arquivo mudou desde a leitura.
async function gravar(dir, arquivo, config, intacto) {
  const temporario = path.join(dir, 'forge', `.ajustes.${process.pid}.tmp`);
  await mkdir(path.dirname(arquivo), { recursive: true });
  const mudou = new Error('mudou');
  const antes = async () => { if (!await intacto()) throw mudou; };
  try {
    await trocarArquivo(arquivo, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, temporario, antes });
    return true;
  } catch (falha) {
    if (falha === mudou) return false;
    if (falha.code !== 'EXDEV') throw falha;
    throw invalida(`O ${AJUSTES} fica em outro disco; não dá para trocá-lo de uma vez só.`);
  }
}

const ehObjeto = (valor) => typeof valor === 'object' && valor !== null && !Array.isArray(valor);

function invalida(mensagem) {
  return Object.assign(new Error(mensagem), { code: 'CONFIG_INVALIDA' });
}
