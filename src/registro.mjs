// Histórico de eventos em disco (eventos.jsonl). Só um servidor por pasta escreve aqui.
import { appendFile, mkdir, readFile, truncate } from 'node:fs/promises';
import path from 'node:path';
import { comRetentativa, conferirForge, lerTexto, medir, trocarArquivo } from './disco.mjs';

const LIMITE = 5 * 1024 * 1024;
const FIM_DE_LINHA = 10;

export async function abrirRegistro(dir) {
  const arquivo = path.join(dir, 'forge', 'eventos.jsonl');
  await conferirForge(dir);
  const texto = await lerTexto(arquivo) ?? '';
  // Uma gravação interrompida pode ter deixado a última linha sem fim.
  let semFim = texto !== '' && !texto.endsWith('\n');
  let pendentes = [];
  let gravando = null;

  // Um lote por vez; o que chega durante a gravação ou o corte espera na memória.
  async function esvaziar() {
    while (pendentes.length) {
      const lote = pendentes;
      pendentes = [];
      try {
        await gravar(lote.join(''));
      } catch {
        // Disco indisponível: tenta de novo junto com o próximo evento.
        pendentes = lote.concat(pendentes);
        break;
      }
    }
    gravando = null;
  }

  async function gravar(linhas) {
    await conferirForge(dir); // um link pode ter chegado com o painel aberto
    await mkdir(path.dirname(arquivo), { recursive: true });
    const antes = await medir(arquivo) ?? 0;
    const novo = (semFim ? '\n' : '') + linhas;
    try {
      await comRetentativa(() => appendFile(arquivo, novo));
      semFim = false;
    } catch (falha) {
      // Tira o que entrou pela metade, para o lote não ficar repetido.
      semFim = true;
      await truncate(arquivo, antes).catch(() => {});
      throw falha;
    }
    if (antes + Buffer.byteLength(novo) > LIMITE) {
      // Sem conseguir cortar, o arquivo segue inteiro e o próximo lote tenta de novo.
      await cortar(arquivo).catch(() => {});
    }
  }

  return {
    eventos: texto.split('\n').map(lerEvento).filter(Boolean),
    anexar(evento) {
      pendentes.push(`${JSON.stringify(evento)}\n`);
      gravando ??= esvaziar();
    },
    async fechar() {
      await gravando;
      await esvaziar();
    },
  };
}

// O formato mínimo para o estado não falhar com um evento estranho.
export function ehEvento(evento) {
  const textoOuNulo = (valor) => valor === null || typeof valor === 'string';
  return Number.isFinite(evento?.t) && typeof evento.tipo === 'string'
    && typeof evento.sessao === 'string' && textoOuNulo(evento.agente) && textoOuNulo(evento.tool);
}

// Mantém a metade mais nova, a partir de uma linha inteira.
async function cortar(arquivo) {
  const dados = await readFile(arquivo);
  const inicio = dados.indexOf(FIM_DE_LINHA, Math.floor(dados.length / 2)) + 1;
  await trocarArquivo(arquivo, dados.subarray(inicio));
}

function lerEvento(linha) {
  try {
    return JSON.parse(linha);
  } catch {
    return null;
  }
}
