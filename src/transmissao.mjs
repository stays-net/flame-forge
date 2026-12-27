// Envio ao vivo (SSE): todas as conexões recebem o mesmo quadro completo, no máximo 4 por segundo.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { retrato } from './estado.mjs';
import { contarNaoLidos, lerFila } from './fila.mjs';

const INTERVALO = 250;
// O retrato muda com o tempo (sumido, ocioso) mesmo sem evento.
const BATIDA = 15_000;
// fs.watch falha em alguns sistemas; olhar data e tamanho vale em todos.
const CONFERENCIA = 1000;
const VIGIADOS = ['fila.json', 'pedidos.jsonl', '.cursor'];

export function criarTransmissao(dir, estado, { demo } = {}) {
  const conexoes = new Set();
  // Quem ainda não recebeu o quadro anterior pula o novo e é atendido quando esvaziar.
  const atrasadas = new Set();
  let ultimo = -Infinity;
  let relogio = null;
  let mudou = false;
  let assinatura = null;

  function avisar() {
    mudou = true;
    if (relogio || !conexoes.size) return;
    relogio = setTimeout(enviar, Math.max(0, ultimo + INTERVALO - performance.now()));
  }

  async function enviar() {
    mudou = false;
    try {
      const daFila = await lerParaTela(dir);
      const agora = Date.now();
      const quadro = `data: ${JSON.stringify({ agora, retrato: retrato(estado, agora), ...daFila, ...(demo && { demo: true }) })}\n\n`;
      for (const res of conexoes) {
        if (res.writableNeedDrain) atrasadas.add(res);
        else res.write(quadro);
      }
    } catch {
      // Um quadro que não pôde ser montado não derruba o servidor; o próximo tenta de novo.
    }
    ultimo = performance.now();
    relogio = null;
    // Mudança que chegou durante a leitura da fila.
    if (mudou) avisar();
  }

  async function conferirFila() {
    if (!conexoes.size) return;
    const atual = (await Promise.all(
      VIGIADOS.map((nome) => assinar(path.join(dir, 'forge', nome))),
    )).join();
    if (atual === assinatura) return;
    assinatura = atual;
    avisar();
  }

  const tarefas = [setInterval(avisar, BATIDA), setInterval(conferirFila, CONFERENCIA)];

  return {
    avisar,
    conectar(res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.flushHeaders();
      conexoes.add(res);
      res.on('error', () => {});
      res.on('drain', () => { if (atrasadas.delete(res)) avisar(); });
      res.on('close', () => {
        conexoes.delete(res);
        atrasadas.delete(res);
      });
      avisar();
    },
    fechar() {
      tarefas.forEach(clearInterval);
      clearTimeout(relogio);
      for (const res of conexoes) res.destroy();
      conexoes.clear();
    },
  };
}

async function lerParaTela(dir) {
  // null = não deu para saber agora.
  const naoLidos = await contarNaoLidos(dir).catch(() => null);
  try {
    return { fila: await lerFila(dir), naoLidos };
  } catch (falha) {
    return { fila: null, erroFila: falha.code ?? 'ERRO_INTERNO', naoLidos };
  }
}

async function assinar(arquivo) {
  try {
    const { mtimeMs, size, ino } = await stat(arquivo);
    return `${mtimeMs}-${size}-${ino}`;
  } catch {
    return 'ausente';
  }
}
