// Linha do tempo: o agente principal e, abaixo, uma faixa por subagente. Pura: recebe dados e devolve HTML.
// As posições vão em atributos SVG, porque o CSP bloqueia style embutido.
import { escapar, limitar, montarArvore, PERMISSAO, rotulo } from './mapa.js';

const ESPERANDO = 'Esperando você';
const NOMES = { w: 'Trabalhando', e: 'Esperando subagente', v: PERMISSAO, p: 'Parado' };
// O principal também pergunta, e pode esperar um comando em segundo plano.
const NOMES_DO_PRINCIPAL = { ...NOMES, v: ESPERANDO, e: 'Esperando subagente ou tarefa em segundo plano' };
const LEGENDA = { ...NOMES, v: ESPERANDO, f: 'Concluído' };
const DIA = 24 * 60 * 60_000;
// Pausa menor que isto é encurtada sem marca.
const PAUSA_MARCADA = 10 * 60_000;
// Larguras na escala, em partes do tempo trabalhado.
const PAUSA = 0.012;
const ESPERA = { minimo: 0.012, teto: 0.25, soma: 0.6 };

export function duracao(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const dois = (valor) => String(valor).padStart(2, '0');
  if (h > 47) return `${Math.floor(h / 24)} dias`;
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h${dois(m)}` : `${dois(m)}:${dois(s % 60)}`;
}

// `umaFeature`: só o tempo de uma feature; no intervalo, os agentes podem ter trabalhado em outra.
// `principal`: a sessão com o nome que ela tem na tela. Não é subagente: não entra no limite.
export function desenharLinha({ principal = null, agentes: todos, agora, umaFeature = false }) {
  const agentes = limitar(todos);
  const vazio = agentes.length ? '' : '<p class="vazio">Nenhum subagente ainda.</p>';
  if (!principal && vazio) return vazio;
  const escala = criarEscala(principal, agentes, agora);
  const { inicio, fim, posicao, pausas } = escala;
  const { pai } = montarArvore(agentes);
  const cortes = pausas.map(([de, ate]) => `<rect class="corte" ${faixa(posicao, de, ate)} y="0" height="100%">`
    + `<title>${umaFeature ? 'Nada desta feature por' : 'Ninguém trabalhou por'} ${duracao(ate - de)}</title></rect>`).join('');
  const linhas = agentes.map((agente) => {
    const ponto = agente.status === 'concluido'
      ? `<circle class="f" cx="${pct(posicao(agente.fim))}" cy="13" r="4"><title>Concluído ${hora(agente.fim)}</title></circle>` : '';
    const nome = escapar(rotulo(agente));
    return `<div class="t${pai(agente) ? ' filho' : ''}" data-chave="${escapar(agente.id)}"><span title="${nome}">${nome}</span>`
      + `<svg role="img" aria-label="Trabalhou ${duracao(agente.trabalhado)}">${cortes}`
      + `${desenharTrechos(agente.trechos, escala, { nomes: NOMES, meio: 13, altura: 3 })}${ponto}</svg></div>`;
  }).join('');
  const resto = todos.length - agentes.length;
  const quando = fim - inicio > DIA * 0.75 ? (t) => `${data(t)} ${hora(t)}` : hora;
  return `<div class="legenda">${Object.entries(LEGENDA).map(([k, nome]) => `<span class="${k}">${nome}</span>`).join('')}</div>`
    + `${TRAMA}${principal ? desenharPrincipal(principal, escala, cortes) : ''}${linhas}`
    + `<div class="t eixo"><span></span><div><em>${quando(inicio)}</em><em>${quando(fim)}</em></div></div>${vazio}`
    + (resto ? `<p class="vazio">Mais ${resto}</p>` : '');
}

function desenharPrincipal({ id, nome, dica = nome, trechos, esperou }, escala, cortes) {
  const trabalhou = somar(trechos.filter(([k]) => k === 'w').map(([, de, ate]) => ate - de));
  // À vista, sem passar o mouse. Menos de um segundo sairia 00:00.
  const espera = esperou >= 1000 ? `esperou você ${duracao(esperou)}` : '';
  return `<div class="t principal" data-chave="s:${escapar(id)}"><span title="${escapar(dica)}">${escapar(nome)}${espera && `<small>${espera}</small>`}</span>`
    + `<svg role="img" aria-label="Trabalhou ${duracao(trabalhou)}${espera && `, ${espera}`}">${cortes}`
    + `${desenharTrechos(trechos, escala, { nomes: NOMES_DO_PRINCIPAL, meio: 20, altura: 7 })}</svg></div>`;
}

function desenharTrechos(trechos, { posicao, encurtadas }, { nomes, meio, altura }) {
  return trechos.map(([k, de, ate, permissao]) => {
    const alto = k === 'p' ? 1 : altura;
    const quebras = k === 'v' || k === 'e' ? encurtadas.filter(([a, b]) => a < ate && b > de) : [];
    return `<rect class="${escapar(k)}" ${faixa(posicao, de, ate)} y="${meio - alto / 2}" height="${alto}">`
      + `<title>${(permissao ? PERMISSAO : nomes[k]) ?? ''} ${duracao(ate - de)}, ${hora(de)} a ${hora(ate)}`
      + `${quebras.length ? ' (encurtado no desenho)' : ''}</title></rect>`
      // Dois riscos no meio, como num eixo cortado.
      + quebras.map(([a, b]) => `<svg class="quebra" x="${pct((posicao(a) + posicao(b)) / 2)}" y="${meio}">`
        + `<path d="M-4 ${altura}L0 ${-altura}M1 ${altura}L5 ${-altura}"/></svg>`).join('');
  }).join('');
}

const TRAMA = '<svg class="trama" width="0" height="0" aria-hidden="true"><defs><pattern id="trama" width="5" height="5" '
  + 'patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M.5 0V5" stroke="#1c383d"/></pattern></defs></svg>';

// O tempo trabalhado vale o que durou. A espera tem largura mínima, para aparecer, e um teto, para não
// esmagar o resto. A pausa, sem ninguém trabalhando nem esperando, quase some.
function criarEscala(principal, agentes, agora) {
  const inicio = Math.min(...agentes.map((a) => a.inicio), ...(principal ? [principal.trechos[0][1]] : []));
  const fim = Math.max(...agentes.map((a) => (a.status === 'concluido' ? a.fim : agora)),
    ...(principal ? [principal.trechos.at(-1)[2]] : []));
  const partes = dividir(principal?.trechos ?? [], agentes, inicio, fim);
  const duracoes = (...tipos) => partes.filter(([tipo]) => tipos.includes(tipo)).map(([, de, ate]) => ate - de);
  // Sem trabalho nenhum, as esperas se comparam entre si.
  const trabalho = somar(duracoes('trabalho', 'juntos')) || fim - inicio || 1;
  const pausa = Math.max(trabalho * PAUSA, 1);
  const esperas = duracoes('espera');
  const minimo = Math.min(trabalho * ESPERA.minimo, trabalho * ESPERA.soma / (esperas.length + duracoes('juntos').length));
  const teto = Math.max(minimo, Math.min(trabalho * ESPERA.teto, dividirSobra(esperas, trabalho * ESPERA.soma)));
  const largura = {
    trabalho: (ms) => ms,
    juntos: (ms) => Math.max(ms, minimo),
    espera: (ms) => Math.min(Math.max(ms, minimo), teto),
    pausa: (ms) => Math.min(ms, pausa),
  };
  const pontos = [[inicio, 0]];
  for (const [tipo, de, ate] of partes) pontos.push([ate, pontos.at(-1)[1] + largura[tipo](ate - de)]);
  const total = pontos.at(-1)[1] || 1;
  const maiores = (tipo, limite) => partes.filter(([qual, de, ate]) => qual === tipo && ate - de > limite)
    .map(([, de, ate]) => [de, ate]);
  return {
    inicio,
    fim,
    posicao: (t) => interpolar(pontos, t) / total * 100,
    pausas: maiores('pausa', Math.max(pausa, PAUSA_MARCADA)),
    encurtadas: maiores('espera', teto),
  };
}

// Corta o tempo onde muda quem trabalha: [tipo, de, até]. Em `juntos`, um subagente trabalha enquanto o
// principal espera a pessoa.
function dividir(doPrincipal, agentes, inicio, fim) {
  const mudancas = [
    ...doPrincipal.map((trecho) => [trecho, trecho[0] === 'v' ? 'pessoa' : 'espera']),
    ...agentes.flatMap((a) => a.trechos).map((trecho) => [trecho, 'espera']),
  ].filter(([[k]]) => k !== 'p').flatMap(([[k, de, ate], espera]) => {
    const quem = k === 'w' ? 'trabalho' : espera;
    return [[de, quem, 1], [ate, quem, -1]];
  }).sort((a, b) => a[0] - b[0]);
  const ativos = { trabalho: 0, espera: 0, pessoa: 0 };
  const tipo = () => {
    if (ativos.trabalho) return ativos.pessoa ? 'juntos' : 'trabalho';
    return ativos.espera || ativos.pessoa ? 'espera' : 'pausa';
  };
  const partes = [];
  const fechar = (ate) => {
    const de = partes.at(-1)?.[2] ?? inicio;
    if (ate <= de) return;
    if (partes.at(-1)?.[0] === tipo()) partes.at(-1)[2] = ate;
    else partes.push([tipo(), de, ate]);
  };
  for (const [t, quem, soma] of mudancas) {
    fechar(Math.min(t, fim));
    ativos[quem] += soma;
  }
  fechar(fim);
  return partes;
}

// O maior tamanho por espera que cabe em `espaco`: as curtas deixam a sobra para as longas.
function dividirSobra(esperas, espaco) {
  let sobra = espaco;
  const crescente = [...esperas].sort((a, b) => a - b);
  for (const [i, ms] of crescente.entries()) {
    const cada = sobra / (crescente.length - i);
    if (ms > cada) return cada;
    sobra -= ms;
  }
  return Infinity;
}

function interpolar(pontos, t) {
  let [a, b] = [0, pontos.length - 1];
  while (b - a > 1) {
    const meio = (a + b) >> 1;
    if (pontos[meio][0] <= t) a = meio;
    else b = meio;
  }
  const [[t1, x1], [t2, x2]] = [pontos[a], pontos[b]];
  return t2 > t1 ? x1 + (x2 - x1) * Math.min(1, Math.max(0, (t - t1) / (t2 - t1))) : x1;
}

const somar = (valores) => valores.reduce((soma, valor) => soma + valor, 0);

const pct = (valor) => `${Math.round(valor * 100) / 100}%`;

const faixa = (posicao, de, ate) => `x="${pct(posicao(de))}" width="${pct(posicao(ate) - posicao(de))}"`;

const hora = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

const data = (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
