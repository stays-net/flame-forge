// Fila de features, pedidos e decisões do gestor em disco. Servidor e linha de comando usam ao mesmo tempo.
import { randomBytes } from 'node:crypto';
import { appendFile, readFile, rm, truncate } from 'node:fs/promises';
import path from 'node:path';
import { decisao, relato, validarComentario, validarRelato } from './decisoes.mjs';
import { comRetentativa, conferirForge, lerTexto, nuloSeNaoExiste, trocarArquivo as gravar }
  from './disco.mjs';
import { aoDesfazer, comTrava } from './trava.mjs';

const ETAPAS = ['plano', 'construcao', 'teste', 'revisao', 'entrega'];
const DEPOIS_DA_CONSTRUCAO = { teste: 'pendente', revisao: 'pendente', entrega: 'pendente' };
const VALORES = ['pendente', 'andamento', 'concluida'];
const ESTADOS = ['fila', 'andamento', 'pronta'];
const DADOS = ['consulta', 'altera'];
const APROVACOES = ['plano', 'entrega'];
const RESPOSTAS = ['aprovar', 'ajustar'];
const AUTORES = ['gestor', 'agente'];
const TIPOS = ['criar', 'priorizar', ...RESPOSTAS];
const MAXIMO_TITULO = 120;
const FIM_DE_LINHA = 10; // o byte do \n
const ID = /^[\w-]+$/;

// Um arquivo malformado é recusado inteiro e nunca é alterado: quem conserta é quem o editou.
export async function lerFila(dir) {
  await conferirForge(dir);
  const texto = await lerTexto(caminho(dir, 'fila.json'));
  if (texto === null) return { versao: 1, features: [] };
  let fila = null;
  try {
    fila = JSON.parse(texto);
  } catch {
    // cai no erro abaixo
  }
  if (fila?.versao !== 1 || !Array.isArray(fila.features) || !fila.features.every(ehFeature)
    || new Set(fila.features.map((f) => f.id)).size < fila.features.length) {
    throw erro('FILA_INVALIDA', 'O arquivo da fila está danificado. Nada foi alterado. Desfaça a última '
      + 'mudança em forge/fila.json ou renomeie o arquivo para começar uma fila nova.');
  }
  fila.features.forEach(identificarAntigo);
  return fila;
}

// Só o que usamos precisa ter o formato esperado; campos a mais ficam como estão.
function ehFeature(f) {
  const umDe = (valor, aceitos) => valor === undefined || valor === null || aceitos.includes(valor);
  return typeof f?.id === 'string' && ID.test(f.id)
    && typeof f.titulo === 'string' && f.titulo.trim() !== ''
    && ESTADOS.includes(f.estado) && Number.isFinite(f.prioridade)
    && ETAPAS.every((nome) => VALORES.includes(f.etapas?.[nome]))
    && umDe(f.dados, DADOS) && umDe(f.aguarda, APROVACOES);
}

// Filas gravadas antes de o pedido ter identificador: sai do próprio conteúdo, para ser o
// mesmo a cada leitura, e fica gravado na próxima mudança.
function identificarAntigo(feature) {
  if (feature.aguarda && !feature.pedido) {
    feature.pedido = `r-${feature.id}-${feature.aguarda}-${feature.atualizada}`;
  }
}

export async function criar(dir, titulo, autor) {
  const limpo = validarTitulo(titulo);
  validar(autor, AUTORES, 'Autor');
  return comTrava(dir, async (aindaMinha) => {
    const fila = await lerFila(dir);
    const agora = Date.now();
    const feature = {
      id: novoId('f', fila.features),
      titulo: limpo,
      estado: 'fila',
      prioridade: fila.features.length,
      dados: null,
      etapas: Object.fromEntries(ETAPAS.map((nome) => [nome, 'pendente'])),
      aguarda: null,
      pedido: null, // identifica o que o gestor está vendo quando responde
      criada: agora,
      atualizada: agora,
    };
    fila.features.push(feature);
    renumerar(fila.features);
    await salvar(dir, fila, feature, { autor, tipo: 'criar' }, aindaMinha);
    return feature;
  });
}

export async function mover(dir, id, posicao, autor) {
  if (!Number.isInteger(posicao)) throw erro('VALOR_INVALIDO', 'A posição deve ser um número inteiro.');
  validar(autor, AUTORES, 'Autor');
  return alterar(dir, id, (feature, features) => {
    if (feature.estado !== 'fila') {
      throw erro('VALOR_INVALIDO', 'Só dá para mudar a ordem do que ainda está na fila.');
    }
    const naFila = features.filter((f) => f.estado === 'fila')
      .sort((a, b) => a.prioridade - b.prioridade);
    const de = naFila.indexOf(feature);
    const para = Math.min(Math.max(posicao, 0), naFila.length - 1);
    if (de === para) return null;
    naFila.splice(de, 1);
    naFila.splice(para, 0, feature);
    naFila.forEach((f, i) => { f.prioridade = i; });
    return { autor, tipo: 'priorizar' };
  });
}

export async function etapa(dir, id, nome, valor) {
  validar(nome, ETAPAS, 'Etapa');
  validar(valor, VALORES, 'Situação da etapa');
  return alterar(dir, id, (feature) => {
    feature.etapas[nome] = valor;
    if (valor !== 'concluida') retomar(feature);
  });
}

export async function definirDados(dir, id, valor) {
  validar(valor, DADOS, 'Tipo de acesso aos dados');
  return alterar(dir, id, (feature) => {
    // O plano aprovado só consultava: alterar dados precisa de outra aprovação.
    const passouAAlterar = feature.dados === 'consulta' && valor === 'altera';
    if (passouAAlterar && feature.etapas.plano === 'concluida') {
      // Já estava tudo feito: o que vem depois do plano vai ser refeito.
      if (terminada(feature)) Object.assign(feature.etapas, { construcao: 'pendente', ...DEPOIS_DA_CONSTRUCAO });
      esperar(feature, 'plano');
    }
    // O gestor vê os dados junto do pedido: se mudam, a resposta dele não vale mais.
    else if (feature.aguarda && feature.dados !== valor) feature.pedido = novoId('r');
    feature.dados = valor;
  });
}

export async function pedirAprovacao(dir, id, qual) {
  validar(qual, APROVACOES, 'Aprovação');
  return alterar(dir, id, (feature) => {
    if (feature.aguarda === qual && feature.estado !== 'pronta') return null;
    esperar(feature, qual);
    return undefined;
  });
}

function terminada(feature) {
  return feature.estado === 'pronta' || ETAPAS.every((nome) => feature.etapas[nome] === 'concluida');
}

function esperar(feature, qual) {
  feature.aguarda = qual;
  feature.pedido = novoId('r');
  feature.etapas[qual] = 'andamento';
  retomar(feature);
}

// Pronta sai da tela da fila: se há mais o que fazer, volta.
function retomar(feature) {
  if (feature.estado === 'pronta') feature.estado = 'andamento';
}

// `autor`: gestor responde pelo painel; agente registra o que o gestor respondeu na conversa.
// `pedido`: o identificador do que foi visto. Obrigatório para o gestor.
export async function responder(dir, id, resposta, autor, pedido, comentario) {
  validar(resposta, RESPOSTAS, 'Resposta');
  validar(autor, AUTORES, 'Autor');
  const limpo = validarComentario(comentario);
  return alterar(dir, id, (feature) => {
    if (!feature.aguarda) {
      throw erro('NADA_A_RESPONDER', 'Essa feature não está esperando resposta.');
    }
    if (autor === 'gestor' && pedido !== feature.pedido) {
      throw erro('PEDIDO_MUDOU', 'O pedido mudou. Confira de novo antes de responder.');
    }
    if (resposta === 'aprovar') aprovar(feature);
    else ajustar(feature);
    const respondida = feature.aguarda;
    feature.aguarda = null;
    feature.pedido = null;
    return { autor, tipo: resposta, etapa: respondida, comentario: limpo };
  });
}

// Registra o relato do Revisor. A fila não muda.
export async function relatar(dir, id, texto) {
  const limpo = validarRelato(texto);
  return comTrava(dir, async (aindaMinha) => {
    const feature = achar(await lerFila(dir), id);
    await anexarTodos(dir, [['decisoes.md', relato(feature, limpo)]], aindaMinha, () => {});
    return feature;
  });
}

// Entrega todos os pedidos ainda não lidos; o cursor conta as linhas já consumidas.
// `espera` limita a espera pela trava.
export async function pedidosNovos(dir, { espera } = {}) {
  // Sem nada por ler não há o que travar, esperar nem criar.
  const { linhas: total, anterior: visto } = await lerPendentes(dir);
  if (visto === String(total.length) || (visto === null && !total.length)) return [];
  return comTrava(dir, async () => {
    const { linhas, lidas, anterior } = await lerPendentes(dir);
    if (anterior !== String(linhas.length)) {
      await gravar(caminho(dir, '.cursor'), String(linhas.length));
    }
    return linhas.slice(lidas).map(lerPedido).filter(Boolean);
  }, espera);
}

// Devolve pedidos que não chegaram a ninguém: o próximo pedidosNovos os entrega, na ordem
// dada e antes dos não lidos. O que outro leitor recebeu nesse meio-tempo segue como lido.
export async function devolverPedidos(dir, pedidos) {
  if (!pedidos.length) return;
  await comTrava(dir, async (aindaMinha) => {
    const arquivo = caminho(dir, 'pedidos.jsonl');
    const cursor = caminho(dir, '.cursor');
    const { linhas, lidas, anterior } = await lerPendentes(dir);
    const voltam = new Set(pedidos.map((pedido) => pedido.id));
    const volta = (linha) => voltam.has(lerPedido(linha)?.id);
    const jaLidas = linhas.slice(0, lidas).filter((linha) => !volta(linha));
    const novas = [
      ...jaLidas,
      ...pedidos.map((pedido) => JSON.stringify(pedido)),
      ...linhas.slice(lidas).filter((linha) => !volta(linha)),
    ];
    // Três gravações, para que parar no meio só repita pedidos:
    // 1. recua o cursor até o primeiro devolvido no arquivo atual (nunca avança);
    const primeiro = linhas.findIndex(volta);
    await gravar(cursor, String(primeiro < 0 ? lidas : Math.min(lidas, primeiro)));
    // 2. troca o arquivo, igual ao atual até esse ponto;
    try {
      await gravar(arquivo, novas.map((linha) => `${linha}\n`).join(''));
    } catch (falha) {
      await aoDesfazer(async () => {
        if (anterior !== null && await aindaMinha()) await gravar(cursor, anterior);
      }).catch(() => {}); // quem chamou precisa ver a falha original
      throw falha;
    }
    // 3. marca como lido o que outros receberam. Se falhar, os devolvidos já estão na fila.
    await gravar(cursor, String(jaLidas.length)).catch(() => {});
  });
}

// Quantos pedidos do gestor ainda não chegaram a nenhum Claude.
export async function contarNaoLidos(dir) {
  const { linhas, lidas } = await lerPendentes(dir);
  return linhas.slice(lidas).filter(lerPedido).length;
}

// Sem a trava serve só para espiar.
async function lerPendentes(dir) {
  await conferirForge(dir);
  const linhas = (await lerTexto(caminho(dir, 'pedidos.jsonl')) ?? '').split('\n');
  if (linhas.at(-1) === '') linhas.pop();
  const anterior = await lerTexto(caminho(dir, '.cursor'));
  let lidas = Number(anterior);
  // Cursor estragado ou além do fim: melhor entregar de novo que perder pedido.
  if (!Number.isInteger(lidas) || lidas < 0 || lidas > linhas.length) lidas = 0;
  return { linhas, lidas, anterior };
}

function aprovar(feature) {
  if (feature.aguarda === 'plano') {
    if (!feature.dados) {
      throw erro('FALTA_DADOS',
        'Antes de aprovar o plano, é preciso definir se a feature só consulta ou altera dados.');
    }
    feature.estado = 'andamento';
  } else {
    feature.estado = 'pronta';
  }
  feature.etapas[feature.aguarda] = 'concluida';
}

function ajustar(feature) {
  feature.estado = 'andamento';
  if (feature.aguarda === 'plano') {
    feature.etapas.plano = 'andamento';
    return;
  }
  // O que vem depois da construção vai ser refeito.
  Object.assign(feature.etapas, { construcao: 'andamento', ...DEPOIS_DA_CONSTRUCAO });
}

function achar(fila, id) {
  const feature = fila.features.find((f) => f.id === id);
  if (!feature) throw erro('FEATURE_INEXISTENTE', 'Essa feature não existe.');
  return feature;
}

// Ciclo comum sob a trava. `mudar` devolve null se nada mudou, ou { autor, tipo, etapa, comentario }
// se há o que registrar além da fila.
function alterar(dir, id, mudar) {
  return comTrava(dir, async (aindaMinha) => {
    const fila = await lerFila(dir);
    const feature = achar(fila, id);
    const estadoAntes = feature.estado;
    const acao = mudar(feature, fila.features);
    if (acao === null) return feature;
    if (feature.estado !== estadoAntes) renumerar(fila.features);
    feature.atualizada = Date.now();
    await salvar(dir, fila, feature, acao, aindaMinha);
    return feature;
  });
}

// Quem está na fila fica com 0..n-1; as demais vêm depois. Nenhuma prioridade se repete.
function renumerar(features) {
  const foraDaFila = (f) => Number(f.estado !== 'fila');
  [...features]
    .sort((a, b) => foraDaFila(a) - foraDaFila(b) || a.prioridade - b.prioridade)
    .forEach((f, i) => { f.prioridade = i; });
}

// Grava a fila e o que a acompanha. Se algo não entra, a fila volta a ser o que era, para que dê
// para repetir a ação.
async function salvar(dir, fila, feature, acao, aindaMinha) {
  const arquivo = caminho(dir, 'fila.json');
  const anterior = await lerTexto(arquivo);
  await gravar(arquivo, `${JSON.stringify(fila, null, 2)}\n`);
  await anexarTodos(dir, acompanham(feature, acao), aindaMinha,
    () => (anterior === null ? apagar(arquivo) : gravar(arquivo, anterior)));
}

// [arquivo, texto] de cada registro da ação. O pedido vai por último: é ele que move o agente.
function acompanham(feature, acao) {
  const registros = [];
  if (RESPOSTAS.includes(acao?.tipo)) registros.push(['decisoes.md', decisao(feature, acao)]);
  if (acao?.autor === 'gestor') registros.push(['pedidos.jsonl', linhaDoPedido(feature, acao)]);
  return registros;
}

// `etapa` (plano ou entrega) só existe em aprovar e ajustar.
function linhaDoPedido(feature, { tipo, etapa: respondida }) {
  return `${JSON.stringify({ id: novoId('p'), tipo, feature: feature.id, etapa: respondida,
    titulo: feature.titulo, em: Date.now() })}\n`;
}

// Anexa cada texto ao seu arquivo. Se um não entra, tira o que anexou dos outros e `voltar`
// desfaz o que veio antes.
async function anexarTodos(dir, registros, aindaMinha, voltar) {
  const desfazer = [voltar];
  try {
    for (const [nome, texto] of registros) {
      const anexo = { arquivo: caminho(dir, nome), antes: null, novo: '' };
      // Antes de anexar: uma falha pode deixar linha pela metade.
      desfazer.unshift(() => retirar(anexo));
      await anexar(anexo, texto);
    }
  } catch (falha) {
    await aoDesfazer(async () => {
      for (const passo of desfazer) {
        // Sem a trava outro pode já ter gravado por cima: não se mexe em mais nada.
        const tentar = async () => {
          if (await aindaMinha()) await passo();
        };
        await tentar().catch(() => {}); // os outros ainda voltam, e quem chamou vê a falha original
      }
    });
    throw falha;
  }
}

// Guarda em `anexo` o tamanho de antes (null = não existia) e o que tentou escrever.
function anexar(anexo, texto) {
  // readFile direto, não lerTexto: tentativa dentro de tentativa multiplica a espera.
  return comRetentativa(async () => {
    // A tentativa anterior pode ter escrito uma parte: sai antes de medir de novo.
    await tirarNosso(anexo);
    anexo.novo = '';
    const atual = await readFile(anexo.arquivo).catch(nuloSeNaoExiste);
    // Uma gravação interrompida, ou quem editou o arquivo, pode ter deixado a última linha sem fim.
    const separador = atual?.length && atual.at(-1) !== FIM_DE_LINHA ? '\n' : '';
    anexo.antes = atual?.length ?? null;
    anexo.novo = separador + texto;
    await appendFile(anexo.arquivo, anexo.novo);
  });
}

function retirar(anexo) {
  return comRetentativa(() => tirarNosso(anexo));
}

// O cliente pode ter salvado o decisoes.md nesse meio-tempo, e o editor dele não usa a trava. Só sai
// o que é nosso: se depois do tamanho de antes há outra coisa, o arquivo fica como está.
// Chame dentro de comRetentativa: cada tentativa precisa ler e conferir de novo.
async function tirarNosso({ arquivo, antes, novo }) {
  if (!novo) return; // nem chegou a anexar
  const atual = await readFile(arquivo).catch(nuloSeNaoExiste);
  if (atual === null || atual.length < antes) return;
  const sobra = atual.subarray(antes ?? 0);
  if (!Buffer.from(novo).subarray(0, sobra.length).equals(sobra)) return;
  if (antes === null) await rm(arquivo, { force: true });
  else if (sobra.length) await truncate(arquivo, antes);
}

function apagar(arquivo) {
  return comRetentativa(() => rm(arquivo, { force: true }));
}

// null = registro inválido, que é pulado. O arquivo pode ter sido mexido: título comprido é
// cortado e etapa desconhecida sai.
function lerPedido(linha) {
  try {
    const pedido = JSON.parse(linha);
    const valido = typeof pedido?.id === 'string' && TIPOS.includes(pedido.tipo)
      && typeof pedido.titulo === 'string'
      && typeof pedido.feature === 'string' && ID.test(pedido.feature);
    if (!valido) return null;
    if (!APROVACOES.includes(pedido.etapa)) delete pedido.etapa;
    pedido.titulo = [...pedido.titulo].slice(0, MAXIMO_TITULO).join('');
    return pedido;
  } catch {
    return null;
  }
}

function novoId(prefixo, existentes = []) {
  let id;
  do {
    id = `${prefixo}-${randomBytes(4).toString('hex')}`;
  } while (existentes.some((item) => item.id === id));
  return id;
}

function caminho(dir, nome) {
  return path.join(dir, 'forge', nome);
}

function validarTitulo(titulo) {
  const limpo = typeof titulo === 'string' ? titulo.trim() : '';
  if (!limpo || limpo.length > MAXIMO_TITULO || /[\r\n\u2028\u2029]/.test(titulo)) {
    throw erro('TITULO_INVALIDO', 'O título precisa ter de 1 a 120 caracteres, em uma linha só.');
  }
  return limpo;
}

function validar(valor, aceitos, nome) {
  if (!aceitos.includes(valor)) {
    throw erro('VALOR_INVALIDO', `${nome}: valor não aceito. Use ${aceitos.join(' ou ')}.`);
  }
}

function erro(code, mensagem) {
  return Object.assign(new Error(mensagem), { code });
}
