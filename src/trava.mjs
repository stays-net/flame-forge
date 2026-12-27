// Trava entre processos: um arquivo criado com 'wx' que guarda a marca única de quem o tem.
import { randomBytes } from 'node:crypto';
import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { comRetentativa, comSaldo, conferirForge, PASSAGEIROS, traduzir } from './disco.mjs';

const INTERVALO = 25;
const PRAZO = 3000;
const ABANDONADA = 10_000;
// Tempo de novas tentativas com a trava na mão. Somado (ação, desfazer, esperar o guarda e
// soltar) fica abaixo de 3 s, bem longe de a trava ser dada como abandonada.
const NA_ACAO = 1500;
const AO_DESFAZER = 400;
const AO_SOLTAR = 300;
const MARCA = /^\d+-[0-9a-f]{12}$/;

// Desfazer tem saldo próprio: a ação pode ter gasto o dela inteiro.
export function aoDesfazer(acao) {
  return comSaldo(AO_DESFAZER, acao);
}

// `acao` recebe aindaMinha(): a trava ainda é desta chamada e não venceu?
// `prazo`: quanto esperar pela trava antes de desistir com FILA_OCUPADA.
export async function comTrava(dir, acao, prazo = PRAZO) {
  try {
    await conferirForge(dir);
    const pasta = path.join(dir, 'forge');
    await mkdir(pasta, { recursive: true });
    const trava = path.join(pasta, '.trava');
    const marca = await tomar(trava, prazo);
    const aindaMinha = async () => {
      const atual = await comRetentativa(() => examinar(trava));
      return atual?.marca === marca && !atual.abandonada;
    };
    try {
      return await comSaldo(NA_ACAO, () => acao(aindaMinha));
    } finally {
      // Falhar ao soltar não troca o erro da ação nem desmente o que já foi salvo:
      // a trava que sobrar expira sozinha.
      await comSaldo(AO_SOLTAR, () => apagarSeForDe(trava, marca, AO_SOLTAR)).catch(() => {});
    }
  } catch (erro) {
    throw traduzir(erro);
  }
}

async function tomar(arquivo, prazo = PRAZO) {
  const marca = `${process.pid}-${randomBytes(6).toString('hex')}`;
  const limite = Date.now() + prazo;
  for (;;) {
    try {
      await writeFile(arquivo, marca, { flag: 'wx' });
      return marca;
    } catch (erro) {
      if (erro.code !== 'EEXIST' && !PASSAGEIROS.has(erro.code)) throw erro;
      const atual = await examinar(arquivo).catch(nuloSePassageiro);
      if (atual?.abandonada) {
        const resta = Math.max(0, limite - Date.now());
        await apagarSeForDe(arquivo, atual.marca, resta).catch(nuloSePassageiro);
      }
      if (Date.now() >= limite) {
        if (erro.code !== 'EEXIST') throw erro;
        throw Object.assign(new Error('A fila está ocupada. Tente de novo em instantes.'),
          { code: 'FILA_OCUPADA' });
      }
      await esperar(INTERVALO);
    }
  }
}

// Soltar a trava e tomar uma abandonada passam por aqui. O guarda, um por marca, deixa um
// processo só conferir e apagar; assim ninguém apaga a trava nova de outro.
async function apagarSeForDe(arquivo, marca, prazo) {
  const guarda = `${arquivo}.${marca}`;
  await tomar(guarda, prazo);
  try {
    const atual = await comRetentativa(() => examinar(arquivo));
    if (atual?.marca === marca) await apagar(arquivo);
  } finally {
    await apagar(guarda);
  }
}

function apagar(arquivo) {
  return comRetentativa(() => rm(arquivo, { force: true }));
}

function nuloSePassageiro(erro) {
  if (PASSAGEIROS.has(erro.code)) return null;
  throw erro;
}

// null só quando o arquivo não existe.
async function examinar(arquivo) {
  let aberto;
  try {
    aberto = await open(arquivo, 'r');
    const { mtimeMs } = await aberto.stat();
    const texto = await aberto.readFile('utf8');
    return {
      // Quem morreu antes de escrever a marca é identificado pela hora do arquivo.
      marca: MARCA.test(texto) ? texto : `vazia-${Math.trunc(mtimeMs)}`,
      abandonada: Date.now() - mtimeMs > ABANDONADA,
    };
  } catch (erro) {
    if (erro.code === 'ENOENT') return null;
    throw erro;
  } finally {
    await aberto?.close();
  }
}
