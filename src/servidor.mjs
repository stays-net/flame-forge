// Servidor local do painel: recebe os hooks, guarda o estado e atende a página.
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { cookieAceito, cookieDeAcesso, hostAceito, mesmoCodigo, origemAceita } from './acesso.mjs';
import { aplicar, criarEstado, encerrarParados } from './estado.mjs';
import { normalizar } from './eventos.mjs';
import { criar, mover, responder } from './fila.mjs';
import { abrirRegistro, ehEvento } from './registro.mjs';
import { criarTransmissao } from './transmissao.mjs';

const LIMITE_HOOK = 1024 * 1024;
const LIMITE_FILA = 10 * 1024;
// Ao fechar, tempo para os pedidos em andamento terminarem.
const DESPEDIDA = 1000;
const WEB = new URL('../web/', import.meta.url);
const HTML = 'text/html; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
const JSON_UTF8 = 'application/json; charset=utf-8';
const TEXTO = 'text/plain; charset=utf-8';
const ARQUIVOS = new Map([
  ['/', ['index.html', HTML]],
  ['/estilo.css', ['estilo.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', JS]],
  ['/igualar.js', ['igualar.js', JS]],
  ['/mapa.js', ['mapa.js', JS]],
  ['/filtro.js', ['filtro.js', JS]],
  ['/linha.js', ['linha.js', JS]],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']],
]);
const CABECALHOS = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' https://fonts.googleapis.com; "
    + "font-src https://fonts.gstatic.com; img-src 'self' data:",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  // Com no-referrer o navegador pode mandar Origin nulo no POST da própria página.
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};
// O autor é sempre o gestor, diga o corpo o que disser.
const ACOES = new Map([
  ['criar', (dir, { titulo }) => criar(dir, titulo, 'gestor')],
  ['mover', (dir, { id, posicao }) => mover(dir, id, posicao, 'gestor')],
  ['responder', (dir, { id, resposta, pedido }) => responder(dir, id, resposta, 'gestor', pedido)],
]);
const STATUS_DO_ERRO = new Map([
  ['FEATURE_INEXISTENTE', 404],
  ['TITULO_INVALIDO', 422],
  ['VALOR_INVALIDO', 422],
  ['NADA_A_RESPONDER', 422],
  ['FALTA_DADOS', 422],
  ['PEDIDO_MUDOU', 409],
  ['FILA_INVALIDA', 500],
  ['LINK_RECUSADO', 500],
  ['PASTA_DO_GIT', 500],
  ['FILA_OCUPADA', 503],
  ['DISCO_INDISPONIVEL', 503],
]);

// `demo`: os dados são de mentira, e a tela tem de dizer isso.
export async function iniciar({ dir, porta: pedida, codigo, codigoHook, demo }) {
  if (!codigo || !codigoHook) throw new TypeError('Faltam os códigos de acesso.');
  const registro = await abrirRegistro(dir);
  const estado = criarEstado();
  registro.eventos.forEach((evento) => aplicarSeValido(estado, evento));
  encerrarParados(estado, Date.now());

  const servidor = http.createServer();
  await escutar(servidor, pedida);
  const { port: porta } = servidor.address();
  const transmissao = criarTransmissao(dir, estado, { demo });
  const contexto = { dir, porta, codigo, codigoHook, estado, registro, transmissao };
  servidor.on('request', (req, res) => {
    atender(contexto, req, res).catch(() => {
      // Pedido interrompido no meio ou erro inesperado: nada interno sai na resposta.
      if (res.headersSent) res.destroy();
      else recusar(res, 500, 'Algo deu errado. Tente de novo.');
    });
  });

  let fechado = null;
  return {
    porta,
    url: `http://127.0.0.1:${porta}`,
    fechar() {
      fechado ??= encerrar(servidor, transmissao, registro);
      return fechado;
    },
  };
}

function escutar(servidor, porta) {
  return new Promise((resolve, reject) => {
    servidor.once('error', (falha) => {
      reject(falha.code !== 'EADDRINUSE' ? falha
        : Object.assign(new Error(`A porta ${porta} já está em uso.`), { code: 'PORTA_OCUPADA' }));
    });
    servidor.listen(porta, '127.0.0.1', resolve);
  });
}

async function encerrar(servidor, transmissao, registro) {
  transmissao.fechar();
  await new Promise((resolve) => {
    const prazo = setTimeout(() => servidor.closeAllConnections(), DESPEDIDA);
    servidor.close(() => {
      clearTimeout(prazo);
      resolve();
    });
  });
  await registro.fechar();
}

async function atender(contexto, req, res) {
  const { porta, codigo, codigoHook, transmissao } = contexto;
  const { method: metodo, headers: cabecalhos } = req;
  // Sem normalizar: caminho que não está escrito igual à lista não existe.
  const [caminho, ...busca] = req.url.split('?');
  for (const [nome, valor] of Object.entries(CABECALHOS)) res.setHeader(nome, valor);

  if (!hostAceito(cabecalhos.host, porta)) {
    recusar(res, 421, 'Endereço não permitido.');
    return;
  }
  if (metodo === 'POST' && caminho === '/hook') {
    if (mesmoCodigo(cabecalhos['x-forge'], codigoHook)) await receberHook(contexto, req, res);
    else recusar(res, 401, 'Código inválido.');
    return;
  }
  const codigoNaUrl = new URLSearchParams(busca.join('?')).get('c');
  const entrando = metodo === 'GET' && caminho === '/' && codigoNaUrl !== null;
  if (entrando ? !mesmoCodigo(codigoNaUrl, codigo) : !cookieAceito(cabecalhos.cookie, porta, codigo)) {
    recusar(res, 401, 'Abra o painel pelo link que aparece no terminal.');
    return;
  }
  // O navegador só omite Origin em leitura.
  const { origin: origem } = cabecalhos;
  if ((metodo !== 'GET' || origem !== undefined) && !origemAceita(origem, porta)) {
    recusar(res, 403, 'Origem não permitida.');
    return;
  }

  if (entrando) {
    res.writeHead(303, { Location: '/', 'Set-Cookie': cookieDeAcesso(porta, codigo),
      'Referrer-Policy': 'no-referrer' }).end();
  } else if (metodo === 'POST' && caminho === '/fila') {
    await agirNaFila(contexto, req, res);
  } else if (metodo === 'GET' && caminho === '/ao-vivo') {
    transmissao.conectar(res);
  } else if (metodo === 'GET' && ARQUIVOS.has(caminho)) {
    await servirArquivo(res, ...ARQUIVOS.get(caminho));
  } else {
    recusar(res, 404, 'Não encontrado.');
  }
}

// Está no caminho de toda tool do Claude: responde antes de interpretar ou gravar.
async function receberHook({ estado, registro, transmissao }, req, res) {
  const corpo = await lerCorpo(req, LIMITE_HOOK);
  responderJson(res, 200, {});
  const evento = normalizar(lerJson(corpo), Date.now());
  if (!aplicarSeValido(estado, evento)) return;
  registro.anexar(evento);
  transmissao.avisar();
}

// Um evento estranho não pode derrubar o hook nem impedir o painel de iniciar.
function aplicarSeValido(estado, evento) {
  if (!ehEvento(evento)) return false;
  try {
    aplicar(estado, evento);
    return true;
  } catch {
    return false;
  }
}

async function agirNaFila({ dir, transmissao }, req, res) {
  const corpo = await lerCorpo(req, LIMITE_FILA);
  if (corpo === null) {
    responderErro(res, 413, 'PEDIDO_GRANDE', 'O pedido é grande demais.');
    return;
  }
  const pedido = lerJson(corpo);
  const acao = ACOES.get(pedido?.acao);
  if (!acao) {
    responderErro(res, 400, 'PEDIDO_INVALIDO', 'Pedido não reconhecido.');
    return;
  }
  try {
    responderJson(res, 200, await acao(dir, pedido));
    transmissao.avisar();
  } catch (falha) {
    const status = STATUS_DO_ERRO.get(falha.code);
    if (status) responderErro(res, status, falha.code, falha.message);
    else responderErro(res, 500, 'ERRO_INTERNO', 'Algo deu errado. Tente de novo.');
  }
}

async function servirArquivo(res, nome, tipo) {
  let dados;
  try {
    dados = await readFile(new URL(nome, WEB));
  } catch (falha) {
    if (falha.code !== 'ENOENT') throw falha;
    recusar(res, 404, 'Não encontrado.');
    return;
  }
  res.writeHead(200, { 'Content-Type': tipo }).end(dados);
}

// null = passou do limite. Lê até o fim mesmo assim, para quem envia receber a resposta.
async function lerCorpo(req, limite) {
  let partes = [];
  let tamanho = 0;
  for await (const parte of req) {
    tamanho += parte.length;
    if (tamanho > limite) partes = [];
    else partes.push(parte);
  }
  return tamanho > limite ? null : Buffer.concat(partes).toString('utf8');
}

function lerJson(texto) {
  try {
    return JSON.parse(texto);
  } catch {
    return null;
  }
}

function responderJson(res, status, dados) {
  res.writeHead(status, { 'Content-Type': JSON_UTF8 }).end(JSON.stringify(dados));
}

function responderErro(res, status, erro, mensagem) {
  responderJson(res, status, { erro, mensagem });
}

function recusar(res, status, texto) {
  res.writeHead(status, { 'Content-Type': TEXTO }).end(texto);
}
