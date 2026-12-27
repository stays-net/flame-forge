// Porta e códigos do painel do projeto (forge/.painel.json), usados por quem abre o painel
// e por quem configura os hooks.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { lstat, readdir, rm } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { conferirForge, donoDaSobra, lerTexto, trocarArquivo } from './disco.mjs';
import { comTrava } from './trava.mjs';

// Quanto esperar um servidor responder antes de dá-lo como fora do ar.
const SEM_RESPOSTA = 1500;
const RECENTE = 60_000;

const caminho = (dir) => path.join(dir, 'forge', '.painel.json');

export const urlDoPainel = ({ porta, codigo }) =>
  `http://127.0.0.1:${porta}/?c=${encodeURIComponent(codigo)}`;

// null = ainda não existe, ou está danificado e precisa ser refeito.
export async function lerPainel(dir) {
  await conferirForge(dir);
  const texto = await lerTexto(caminho(dir));
  if (texto === null) return null;
  try {
    const painel = JSON.parse(texto);
    const inteiro = Number.isInteger(painel.porta) && painel.porta > 0 && painel.porta < 65536
      && typeof painel.codigo === 'string' && painel.codigo !== ''
      && typeof painel.codigoHook === 'string' && painel.codigoHook !== '';
    return inteiro ? painel : null;
  } catch {
    return null;
  }
}

// Quem chegar primeiro cria; os demais recebem os mesmos códigos.
export function obterPainel(dir) {
  return comTrava(dir, async () => {
    let painel = await lerPainel(dir);
    if (!painel) {
      painel = { porta: await portaLivre(), codigo: novoCodigo(), codigoHook: novoCodigo() };
      await salvarPainel(dir, painel);
    }
    return painel;
  });
}

// Chame sob a trava (comTrava).
export function salvarPainel(dir, painel) {
  return trocarArquivo(caminho(dir), `${JSON.stringify(painel)}\n`, { mode: 0o600 });
}

// Tira os temporários que uma gravação interrompida deixou em forge/. Um recente de processo
// vivo pode estar em uso.
export function limparSobras(dir) {
  return comTrava(dir, async () => {
    const pasta = path.join(dir, 'forge');
    for (const nome of await readdir(pasta)) {
      const dono = donoDaSobra(nome);
      const arquivo = path.join(pasta, nome);
      const recente = async () => Date.now() - (await lstat(arquivo)).mtimeMs < RECENTE;
      if (dono !== null && !(vivo(dono) && await recente())) await rm(arquivo, { force: true }).catch(() => {});
    }
  });
}

// O servidor deste projeto está naquela porta? Só ele aceita o codigoHook.
// 'no-ar', 'fora' (recusou ou não é ele) ou 'mudo' (não respondeu a tempo).
export function noAr({ porta, codigoHook }, espera = SEM_RESPOSTA) {
  return new Promise((resolve) => {
    const prazo = AbortSignal.timeout(espera);
    const semNoAr = () => resolve(prazo.aborted ? 'mudo' : 'fora');
    const req = http.request({
      host: '127.0.0.1',
      port: porta,
      method: 'POST',
      path: '/hook',
      headers: { 'x-forge': codigoHook },
      agent: false,
      signal: prazo,
    }, async (res) => {
      try {
        let corpo = '';
        for await (const parte of res) {
          corpo += parte;
          if (corpo.length > 2) break;
        }
        // Outro programa na porta pode responder 200 a tudo.
        resolve(res.statusCode === 200 && corpo === '{}' ? 'no-ar' : 'fora');
      } catch {
        semNoAr();
      }
    });
    req.on('error', semNoAr);
    req.end('{}');
  });
}

// Como noAr, mas quem não responde e já não tem processo está fora: no Windows a recusa de uma
// porta fechada pode demorar mais que a espera.
export async function situacao(painel, espera) {
  const resposta = await noAr(painel, espera);
  return resposta === 'mudo' && !vivo(painel.pid) ? 'fora' : resposta;
}

export function vivo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (falha) {
    return falha.code === 'EPERM'; // existe, mas é de outro usuário
  }
}

function novoCodigo() {
  return randomBytes(24).toString('base64url');
}

async function portaLivre() {
  const servidor = http.createServer();
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const { port } = servidor.address();
  await new Promise((resolve) => servidor.close(resolve));
  return port;
}
