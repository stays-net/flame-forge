// Linha do tempo: uma faixa por agente. Pura: recebe dados e devolve HTML.
// As posições vão em atributos SVG, porque o CSP bloqueia style embutido.
import { escapar, limitar, montarArvore, PERMISSAO, rotulo } from './mapa.js';

const NOMES = { w: 'Trabalhando', e: 'Esperando subagente', v: PERMISSAO, p: 'Parado' };
const LEGENDA = { ...NOMES, f: 'Concluído' };
const DIA = 24 * 60 * 60_000;
// Pausa menor que isto é encurtada sem marca.
const PAUSA_MARCADA = 10 * 60_000;

export function duracao(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const dois = (valor) => String(valor).padStart(2, '0');
  if (h > 47) return `${Math.floor(h / 24)} dias`;
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h${dois(m)}` : `${dois(m)}:${dois(s % 60)}`;
}

export function desenharLinha({ agentes: todos, agora }) {
  const agentes = limitar(todos);
  if (!agentes.length) return '<p class="vazio">Nenhum subagente ainda.</p>';
  const { inicio, fim, posicao, pausas } = criarEscala(agentes, agora);
  const { pai } = montarArvore(agentes);
  const cortes = pausas.map(([de, ate]) => `<rect class="corte" ${faixa(posicao, de, ate)} y="0" height="100%">`
    + `<title>Ninguém trabalhou por ${duracao(ate - de)}</title></rect>`).join('');
  const linhas = agentes.map((agente) => {
    const trechos = agente.trechos.map(([k, de, ate]) =>
      `<rect class="${escapar(k)}" ${faixa(posicao, de, ate)} y="${k === 'p' ? 12.5 : 11.5}" height="${k === 'p' ? 1 : 3}">`
      + `<title>${NOMES[k] ?? ''} ${duracao(ate - de)}, ${hora(de)} a ${hora(ate)}</title></rect>`).join('');
    const ponto = agente.status === 'concluido'
      ? `<circle class="f" cx="${pct(posicao(agente.fim))}" cy="13" r="4"><title>Concluído ${hora(agente.fim)}</title></circle>` : '';
    const nome = escapar(rotulo(agente));
    return `<div class="t${pai(agente) ? ' filho' : ''}" data-chave="${escapar(agente.id)}"><span title="${nome}">${nome}</span>`
      + `<svg role="img" aria-label="Trabalhou ${duracao(agente.trabalhado)}">${cortes}${trechos}${ponto}</svg></div>`;
  }).join('');
  const resto = todos.length - agentes.length;
  const quando = fim - inicio > DIA * 0.75 ? (t) => `${data(t)} ${hora(t)}` : hora;
  return `<div class="legenda">${Object.entries(LEGENDA).map(([k, nome]) => `<span class="${k}">${nome}</span>`).join('')}</div>`
    + `${TRAMA}${linhas}<div class="t eixo"><span></span><div><em>${quando(inicio)}</em><em>${quando(fim)}</em></div></div>`
    + (resto ? `<p class="vazio">Mais ${resto}</p>` : '');
}

const TRAMA = '<svg class="trama" width="0" height="0" aria-hidden="true"><defs><pattern id="trama" width="5" height="5" '
  + 'patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M.5 0V5" stroke="#1c383d"/></pattern></defs></svg>';

// Encurta os trechos em que ninguém trabalhou, para o resto caber na tela.
function criarEscala(agentes, agora) {
  const inicio = Math.min(...agentes.map((a) => a.inicio));
  const fim = Math.max(...agentes.map((a) => (a.status === 'concluido' ? a.fim : agora)));
  const ocupados = agentes.flatMap((a) => a.trechos.filter(([k]) => k !== 'p')).sort((a, b) => a[1] - b[1]);
  const vagos = [];
  let ate = inicio;
  for (const [, de, termina] of ocupados) {
    if (de > ate) vagos.push([ate, de]);
    ate = Math.max(ate, termina);
  }
  if (fim > ate) vagos.push([ate, fim]);
  const trabalho = fim - inicio - vagos.reduce((soma, [de, a]) => soma + a - de, 0);
  const maximo = Math.max(trabalho * 0.012, 1);
  const encolhido = (t) => vagos.reduce((c, [de, a]) => {
    const dentro = Math.min(t, a) - de;
    return dentro > 0 && a - de > maximo ? c - dentro * (1 - maximo / (a - de)) : c;
  }, t - inicio);
  const total = encolhido(fim) || 1;
  return {
    inicio,
    fim,
    posicao: (t) => encolhido(t) / total * 100,
    pausas: vagos.filter(([de, a]) => a - de > Math.max(maximo, PAUSA_MARCADA)),
  };
}

const pct = (valor) => `${Math.round(valor * 100) / 100}%`;

const faixa = (posicao, de, ate) => `x="${pct(posicao(de))}" width="${pct(posicao(ate) - posicao(de))}"`;

const hora = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

const data = (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
