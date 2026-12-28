// Filtro por feature: um círculo para cada uma no topo e o recorte do que os agentes fizeram nela.
// Puro: recebe dados e devolve dados ou HTML. Nada de style embutido, que o CSP bloqueia.
import { escapar } from './mapa.js';

const SITUACAO = { esperando: 'Esperando você', trabalhando: 'Trabalhando', segundo_plano: 'Em segundo plano',
  concluido: 'Pronta', parada: 'Parada' };
// Além das abertas, as prontas mais recentes que têm agentes no histórico.
const MAXIMO_PRONTAS = 3;
const DO_TRECHO = { v: 'esperando', w: 'trabalhando', e: 'segundo_plano' };

const TODAS = '<path d="M4 4H10V10H4ZM14 4H20V10H14ZM4 14H10V20H4ZM14 14H20V20H14Z"/>';
// O primeiro que combina com o título, já sem acento e em minúsculas.
const ICONES = [
  [/limp|faxin|arrum/, '<path d="M14 3L11 12M7 12H15L17 21H5ZM9 16V21M13 16V21"/>'],
  [/manuten|conserto|reparo|vistoria/, '<path d="M20 7L16 11L13 8L17 4A5 5 0 0 0 11 10L4 17L7 20L14 13A5 5 0 0 0 20 7Z"/>'],
  [/check|chegada|saida|chave|acesso|login/, '<path d="M12 12A4 4 0 1 0 4 12A4 4 0 0 0 12 12ZM12 12H21V16M17 12V15"/>'],
  [/mensag|aviso|alerta|chat|whats|mail|lembrete/, '<path d="M4 5H20V16H11L7 20V16H4ZM8 10H16"/>'],
  [/finance|receita|pagament|pre[cç]o|tarifa|repasse|fatur|comiss/, '<path d="M12 3V21M16.5 7H10A2.5 2.5 0 0 0 10 12H14A2.5 2.5 0 0 1 14 17H7"/>'],
  [/calend|agenda|reserva|meu dia/, '<path d="M4 6H20V20H4ZM4 10H20M8 3V7M16 3V7"/>'],
  [/relatorio|ocupa|dashboard|painel|indicador|grafico|resumo/, '<path d="M4 4V20H20M8 16V12M12 16V8M16 16V10"/>'],
  [/hosped|proprietari|cliente|equipe|contato/, '<path d="M16 8A4 4 0 1 0 8 8A4 4 0 0 0 16 8ZM4 20A8 7 0 0 1 20 20"/>'],
  [/planilha|tabela|lista|export|import/, '<path d="M4 5H20V19H4ZM4 10H20M4 14.5H20M10 5V19"/>'],
  [/imove|imovel|anuncio|casa|quarto|apartament/, '<path d="M3 12L12 4L21 12M6 10V20H18V10M10 20V14H14V20"/>'],
];
const PADRAO = '<path d="M12 3L14 10L21 12L14 14L12 21L10 14L3 12L10 10Z"/>';

export function iconeDaFeature(titulo) {
  const simples = titulo.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return ICONES.find(([padrao]) => padrao.test(simples))?.[1] ?? PADRAO;
}

const intervalosDe = (sessao, id) => (sessao.features ?? []).filter(([feature]) => feature === id);

export function atividadeNa(sessao, id) {
  return intervalosDe(sessao, id).length > 0 || sessao.agentes.some((agente) => agente.feature === id);
}

// Vazio = não há o que filtrar: o filtro só aparece com mais de uma.
export function paraFiltrar(features, iniciadas, sessoes) {
  const prontas = features
    .filter((f) => f.estado === 'pronta' && sessoes.some((sessao) => atividadeNa(sessao, f.id)))
    .sort((a, b) => b.atualizada - a.atualizada).slice(0, MAXIMO_PRONTAS);
  const opcoes = [...iniciadas, ...prontas];
  return opcoes.length > 1 ? opcoes : [];
}

// O trecho aberto de quem está na feature agora: [situação, desde].
function agoraNa(sessao, id) {
  const doPrincipal = sessao.feature === id ? sessao.trechos.at(-1) : null;
  return [
    ...(DO_TRECHO[doPrincipal?.[0]] ? [[DO_TRECHO[doPrincipal[0]], doPrincipal[1]]] : []),
    ...sessao.agentes.filter((agente) => agente.feature === id && agente.status !== 'concluido')
      .map((agente) => [agente.status, agente.trechos.at(-1)[1]]),
  ];
}

function maisUrgente(abertos) {
  return ['esperando', 'trabalhando', 'segundo_plano'].find((qual) => abertos.some(([situacao]) => situacao === qual));
}

export function situacaoDaFeature(feature, sessoes) {
  if (feature.aguarda) return 'esperando';
  const abertos = sessoes.flatMap((sessao) => agoraNa(sessao, feature.id));
  return maisUrgente(abertos) ?? (feature.estado === 'pronta' ? 'concluido' : 'parada');
}

// A sessão como se só existisse esta feature: os agentes dela e o tempo em que o principal tratou dela.
export function recortar(sessao, id) {
  const agentes = sessao.agentes.filter((agente) => agente.feature === id);
  const trechos = intervalosDe(sessao, id).flatMap(([, inicio, fim]) => sessao.trechos
    .map(([k, de, ate, ...resto]) => [k, Math.max(de, inicio), Math.min(ate, fim), ...resto])
    .filter(([, de, ate]) => ate > de));
  const abertos = agoraNa(sessao, id);
  const status = maisUrgente(abertos) ?? 'concluido';
  const esperando = [
    ...(sessao.feature === id && sessao.trechos.at(-1)[0] === 'v' ? [sessao.permissao] : []),
    ...agentes.filter((agente) => agente.status === 'esperando').map((agente) => agente.permissao),
  ];
  const desde = status === 'concluido'
    ? Math.max(...trechos.map(([, , ate]) => ate), ...agentes.map((agente) => agente.fim ?? 0), 0) || sessao.desde
    : Math.min(...abertos.filter(([situacao]) => situacao === status).map(([, t]) => t));
  return {
    ...sessao,
    status,
    desde,
    permissao: esperando.length > 0 && esperando.every(Boolean),
    fazendo: sessao.feature === id ? sessao.fazendo : null,
    trechos,
    esperou: trechos.reduce((soma, [k, de, ate]) => (k === 'v' ? soma + ate - de : soma), 0),
    agentes,
  };
}

// `situacoes`: id -> situação. `escolhida`: null = todas.
export function desenharFiltro({ opcoes, situacoes, escolhida }) {
  if (!opcoes.length) return '';
  const bolha = ({ id, nome, situacao, icone }) => {
    const texto = SITUACAO[situacao];
    return `<button class="bolha ${situacao}" data-chave="filtro:${escapar(id)}" data-acao="filtrar" data-id="${escapar(id)}" `
      + `aria-pressed="${(escolhida ?? '') === id}" title="${escapar(texto ? `${nome}: ${texto}` : nome)}">`
      + '<svg viewBox="0 0 48 48" aria-hidden="true"><circle class="trilho" cx="24" cy="24" r="21"/>'
      + `<circle class="anel" cx="24" cy="24" r="21" pathLength="100"/><g transform="translate(12 12)">${icone}</g></svg>`
      + `<span>${escapar(nome)}</span>${texto ? `<small class="so-leitor">${texto}</small>` : ''}</button>`;
  };
  return bolha({ id: '', nome: 'Todas', situacao: 'todas', icone: TODAS })
    + opcoes.map((f) => bolha({ id: f.id, nome: f.titulo, situacao: situacoes.get(f.id), icone: iconeDaFeature(f.titulo) })).join('');
}
