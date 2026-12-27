// Mapa dos agentes: a sessão no centro e os subagentes em volta, sempre em círculo.
// Puro: recebe dados e devolve SVG. Nada de style embutido, que o CSP bloqueia.

const CORES = { azul: '#1d9fbf', verde: '#1fa641', rosa: '#ce1e5a', linha: '#34555b', fundo: '#1c383d' };
const COR_DO_STATUS = { trabalhando: CORES.azul, esperando: CORES.rosa, concluido: CORES.verde };
const SITUACAO = { trabalhando: 'Trabalhando', esperando: 'Esperando você', concluido: 'Concluído' };
export const PERMISSAO = 'Pediu permissão';
const SIMBOLO = { trabalhando: 'M-5-6L7 0L-5 6Z', esperando: 'M0-7V2M0 6V7', concluido: 'M-6 0L-2 5L7-5' };
const NO_CENTRO = { trabalhando: 'Ativo', segundo_plano: 'Ativo', esperando: 'Responder' };

const ESTREITO = 560;
// Acima disto os concluídos mais antigos saem do mapa e da linha do tempo.
const MAXIMO = 18;
const RAIO_RAIZ = 24;
const RAIO_FILHO = 17;
const RAIO_CENTRO = 64;
// Do centro ao primeiro anel, para a ligação aparecer.
const FOLGA = 40;
// Espaço para os nomes, dos lados e em cima e embaixo do círculo.
const MARGEM_LADO = 205;
const MARGEM_ALTURA = 130;
const RAIO_MINIMO = 150;
const LETRA = 6.9;
const VOLTA = Math.PI * 2;

export const escapar = (texto) => String(texto ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt()};`);

export const rotulo = ({ desc, tipo }) => desc || tipo || 'Agente';

export const etapasConcluidas = ({ etapas }) =>
  Object.values(etapas).filter((valor) => valor === 'concluida').length;

// Pai que não existe, ou que fecha um ciclo, vira raiz.
export function montarArvore(agentes) {
  const porId = new Map(agentes.map((agente) => [agente.id, agente]));
  const pais = new Map();
  for (const { id, pai } of agentes) {
    let acima = porId.has(pai) ? pai : null;
    while (acima && acima !== id) acima = pais.get(acima) ?? null;
    pais.set(id, acima === id || !porId.has(pai) ? null : pai);
  }
  return {
    pai: (agente) => porId.get(pais.get(agente.id)) ?? null,
    filhos: (agente) => agentes.filter((outro) => pais.get(outro.id) === (agente?.id ?? null)),
  };
}

// Os escolhidos e quem está acima deles, na ordem original.
export function comAcima(agentes, escolhidos) {
  const { pai } = montarArvore(agentes);
  const ficam = new Set();
  for (const escolhido of escolhidos) {
    for (let agente = escolhido; agente; agente = pai(agente)) ficam.add(agente);
  }
  return agentes.filter((agente) => ficam.has(agente));
}

export function desenharMapa({ sessao, feature, largura, altura }) {
  const agentes = limitar(sessao?.agentes ?? []);
  const arvore = montarArvore(agentes);
  const plano = largura < ESTREITO ? emLista(agentes, arvore) : emCirculo(agentes, arvore, largura, altura);
  const nomes = posicionarNomes(agentes, arvore, plano, largura);
  const descricao = agentes.map((a) => `${rotulo(a)}, ${situacao(a).toLowerCase()}`).join('; ');
  const [x, y] = plano.centro;
  return `<svg height="${plano.altura}" role="img" aria-label="${escapar(`Agentes: ${descricao || 'nenhum'}`)}">`
    + `<g fill="none" stroke="${CORES.fundo}">${plano.aneis.map((r) => `<circle cx="${x}" cy="${n(y)}" r="${n(r)}"/>`).join('')}</g>`
    + agentes.map((agente) => desenharLigacao(agente, arvore, plano)).join('')
    + desenharCentro(sessao, feature, plano)
    + agentes.map((agente) => desenharNo(agente, plano, nomes.get(agente.id))).join('')
    + '</svg>';
}

export function limitar(agentes) {
  if (agentes.length <= MAXIMO) return agentes;
  const ativos = agentes.filter((a) => a.status !== 'concluido');
  const recentes = agentes.filter((a) => a.status === 'concluido').sort((a, b) => b.fim - a.fim)
    .slice(0, Math.max(0, MAXIMO - ativos.length));
  return comAcima(agentes, [...ativos, ...recentes]);
}

// ---------- posições

// Tela estreita: um abaixo do outro, com recuo para os filhos.
function emLista(agentes, arvore) {
  const pos = new Map();
  const descer = (lista, nivel) => lista.forEach((agente) => {
    pos.set(agente.id, [60 + Math.min(nivel, 3) * 46, 160 + pos.size * 62]);
    descer(arvore.filhos(agente), nivel + 1);
  });
  descer(arvore.filhos(null), 0);
  return { estreito: true, centro: [84, 62], raioCentro: 46, altura: agentes.length * 62 + 140, aneis: [],
    pos, raios: raiosDosNos(agentes, arvore, 1) };
}

function emCirculo(agentes, arvore, largura, altura) {
  const raio = Math.max(RAIO_MINIMO, Math.min(largura / 2 - MARGEM_LADO, (altura - MARGEM_ALTURA) / 2));
  const total = raio * 2 + MARGEM_ALTURA;
  const meio = total / 2 - 10;
  const raizes = arvore.filhos(null);
  const niveis = profundidade(raizes, arvore);
  const pos = new Map();
  // Uma raiz só, com filhos: ela vira o meio do círculo e a sessão fica ao lado.
  const comEixo = raizes.length === 1 && agentes.length > 1;
  const eixo = [comEixo ? largura / 2 + 20 : largura / 2, meio];
  const leque = { arvore, pos, eixo, raio };
  const primeiroAnel = Math.max(0.52, (RAIO_CENTRO + RAIO_RAIZ + FOLGA) / raio);
  let folhas;
  if (comEixo) {
    pos.set(raizes[0].id, eixo);
    const filhos = arvore.filhos(raizes[0]);
    distribuir({ ...leque, niveis: niveis - 1, menor: 0.62 }, filhos, Math.PI + 0.7, Math.PI * 3 - 0.7);
    folhas = pesoDe(filhos, arvore) * VOLTA / (VOLTA - 1.4);
  } else {
    distribuir({ ...leque, niveis, menor: primeiroAnel }, raizes, -Math.PI * 0.8, Math.PI * 1.2);
    folhas = pesoDe(raizes, arvore);
  }
  const centro = comEixo ? [Math.max(74, eixo[0] - raio - 110), meio] : eixo;
  return { estreito: false, centro, raioCentro: RAIO_CENTRO, altura: total, eixo, raio, pos,
    noEixo: comEixo ? raizes[0].id : null,
    aneis: comEixo ? [RAIO_CENTRO * 1.3] : [primeiroAnel, (primeiroAnel + 1) / 2, 1].map((f) => raio * f),
    // Só um nó por vez cabe com o nome em cima ou embaixo.
    faixaDoMeio: Math.min(0.3, Math.sin(Math.PI / Math.max(folhas, 2))),
    raios: raiosDosNos(agentes, arvore, encolher([...pos.values()])) };
}

// Cada agente ocupa uma fatia proporcional ao que tem abaixo dele.
function distribuir(leque, lista, de, ate, nivel = 1) {
  const { arvore, pos, eixo, raio, niveis, menor } = leque;
  const total = pesoDe(lista, arvore);
  const fator = niveis < 2 ? 1 : menor + (1 - menor) * (nivel - 1) / (niveis - 1);
  let inicio = de;
  for (const agente of lista) {
    const fatia = (ate - de) * peso(agente, arvore) / total;
    const angulo = inicio + fatia / 2;
    pos.set(agente.id, [eixo[0] + Math.cos(angulo) * raio * fator, eixo[1] + Math.sin(angulo) * raio * fator]);
    // No máximo meia volta, para a ligação não atravessar o centro.
    const abertura = Math.min(fatia, Math.PI) / 2;
    distribuir(leque, arvore.filhos(agente), angulo - abertura, angulo + abertura, nivel + 1);
    inicio += fatia;
  }
}

const peso = (agente, arvore) => Math.max(1, pesoDe(arvore.filhos(agente), arvore));

const pesoDe = (lista, arvore) => lista.reduce((soma, agente) => soma + peso(agente, arvore), 0);

function profundidade(lista, arvore) {
  return lista.length ? 1 + Math.max(...lista.map((a) => profundidade(arvore.filhos(a), arvore))) : 0;
}

// Quanto reduzir os nós para que os dois mais próximos não se toquem.
function encolher(pontos) {
  let menor = Infinity;
  pontos.forEach(([x, y], i) => pontos.slice(i + 1).forEach(([a, b]) => {
    menor = Math.min(menor, Math.hypot(a - x, b - y));
  }));
  return Math.min(1, menor * 0.42 / RAIO_RAIZ);
}

const raiosDosNos = (agentes, arvore, escala) => new Map(agentes.map(
  (agente) => [agente.id, (arvore.pai(agente) ? RAIO_FILHO : RAIO_RAIZ) * escala],
));

// ---------- nomes

// O nome fica do lado de fora do círculo; no alto e embaixo, centralizado. Se ali cobrir
// alguma coisa, vai para o lugar que cobre menos.
function posicionarNomes(agentes, arvore, plano, largura) {
  const { estreito, centro, raioCentro, pos, raios } = plano;
  const nos = agentes.map(({ id }) => ({ ponto: pos.get(id), raio: raios.get(id) }));
  const circulos = [...nos, { ponto: centro, raio: raioCentro }];
  const linhas = agentes.map((agente) => [pos.get(agente.id), pos.get(arvore.pai(agente)?.id) ?? centro]);
  const caixas = [];
  const custo = ({ caixa }, preferencia, i) => preferencia
    + 10 * circulos.filter((c, j) => j !== i && tocaCirculo(caixa, c)).length
    + 10 * caixas.filter((outra) => seTocam(caixa, outra)).length
    + 10 * Number(caixa[0] < 0 || caixa[2] > largura)
    + 2 * linhas.filter((linha) => cruza(caixa, linha)).length;
  return new Map(agentes.map((agente, i) => {
    const lugares = estreito ? [[1, 0]] : lugaresDoNome(agente, plano);
    const opcoes = lugares.map((lugar) => medirNome(agente, nos[i], lugar, largura));
    const custos = opcoes.map((opcao, preferencia) => custo(opcao, preferencia, i));
    const melhor = opcoes[custos.indexOf(Math.min(...custos))];
    caixas.push(melhor.caixa);
    return [agente.id, melhor];
  }));
}

// [lado, altura], do preferido ao último. Lado: -1 esquerda, 1 direita, 0 em cima ou embaixo.
function lugaresDoNome({ id }, { pos, eixo, raio, faixaDoMeio, noEixo }) {
  const [x, y] = pos.get(id);
  const fora = x < eixo[0] ? [-1, 0] : [1, 0];
  const dentro = [-fora[0], 0];
  const vertical = y < eixo[1] ? [[0, -1], [0, 1]] : [[0, 1], [0, -1]];
  // No meio do círculo só o lado da sessão está livre, acima da ligação com ela.
  if (id === noEixo) return [[-1, -1], [0, -1], [0, 1]];
  return Math.abs(x - eixo[0]) < raio * faixaDoMeio
    ? [vertical[0], fora, dentro, vertical[1]] : [fora, ...vertical, dentro];
}

function medirNome(agente, { ponto: [x, y], raio }, [lado, altura], largura) {
  const espaco = [x - raio - 12, 210, largura - x - raio - 12][lado + 1];
  const letras = Math.max(8, Math.min(42, Math.floor(espaco / LETRA)));
  const nome = encurtar(rotulo(agente), letras);
  const fazendo = encurtar(fazendoAgora(agente), letras);
  const segunda = fazendo ? 16 : 0;
  let y1 = fazendo ? -3 : 4;
  if (lado && altura) y1 = -10 - segunda;
  else if (altura) y1 = altura < 0 ? -raio - 10 - segunda : raio + 18;
  const tx = lado * (raio + 11);
  const w = Math.max(nome.length, fazendo.length) * LETRA;
  const esquerda = x + tx - w * (1 - lado) / 2;
  return { lado, x: tx, y1, y2: y1 + 17, nome, fazendo,
    caixa: [esquerda, y + y1 - 12, esquerda + w, y + y1 + segunda + 4] };
}

const seTocam = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

const tocaCirculo = ([x1, y1, x2, y2], { ponto: [x, y], raio }) =>
  Math.hypot(x - Math.min(Math.max(x, x1), x2), y - Math.min(Math.max(y, y1), y2)) < raio;

function cruza([x1, y1, x2, y2], [[ax, ay], [bx, by]]) {
  return Array.from({ length: 21 }, (_, i) => i / 20).some((t) => {
    const [x, y] = [ax + (bx - ax) * t, ay + (by - ay) * t];
    return x > x1 && x < x2 && y > y1 && y < y2;
  });
}

// ---------- desenho

const n = (valor) => Math.round(valor * 10) / 10;

function neon(forma, atributos, cor, aceso) {
  if (!aceso) return `<${forma} ${atributos} fill="none" stroke="${cor}" opacity=".75"/>`;
  return `<g fill="none" stroke="${cor}" stroke-linecap="round">`
    + `<${forma} ${atributos} stroke-width="11" opacity=".1"/><${forma} ${atributos} stroke-width="5" opacity=".28"/>`
    + `<${forma} ${atributos} stroke-width="1.4"/></g>`;
}

function desenharLigacao(agente, arvore, { estreito, centro, raioCentro, pos, raios }) {
  const pai = arvore.pai(agente);
  const [x, y] = pos.get(agente.id);
  const [px, py] = pai ? pos.get(pai.id) : centro;
  const raio = raios.get(agente.id);
  const saida = pai ? raios.get(pai.id) + 2 : raioCentro + 8;
  const cor = COR_DO_STATUS[agente.status];
  const ativo = agente.status !== 'concluido';
  let caminho;
  let traco;
  if (estreito) {
    caminho = `M${pai ? px : 18} ${pai ? py + saida : py}V${y}H${n(x - raio)}`;
    // O tronco é de todos: só o ramo acende, senão os brilhos se somam.
    traco = neon('path', `d="${caminho}"`, cor, false)
      + (ativo ? neon('path', `d="M${pai ? px : 18} ${y}H${n(x - raio)}"`, cor, true) : '');
  } else {
    const distancia = Math.hypot(x - px, y - py) || 1;
    const [ux, uy] = [(x - px) / distancia, (y - py) / distancia];
    const [ax, ay] = [px + ux * saida, py + uy * saida];
    const [bx, by] = [x - ux * raio, y - uy * raio];
    const curva = Math.min(16, Math.hypot(bx - ax, by - ay) * 0.2);
    caminho = `M${n(ax)} ${n(ay)}Q${n((ax + bx) / 2 - uy * curva)} ${n((ay + by) / 2 + ux * curva)} ${n(bx)} ${n(by)}`;
    traco = neon('path', `d="${caminho}"`, cor, ativo);
  }
  const pulso = agente.status === 'trabalhando' ? '<circle class="fx" r="2.6" fill="#fff">'
    + `<animateMotion dur="1.4s" repeatCount="indefinite" path="${caminho}"/></circle>` : '';
  return `<g data-chave="l:${escapar(agente.id)}">${traco}${pulso}</g>`;
}

function desenharNo(agente, plano, nome) {
  const { id, tipo, status } = agente;
  const [x, y] = plano.pos.get(id);
  const raio = n(plano.raios.get(id));
  const cor = COR_DO_STATUS[status];
  const giro = status === 'trabalhando' ? `<circle class="fx gira" r="${n(raio + 7)}" fill="none" stroke="${cor}" `
    + `stroke-dasharray="${n(raio * 1.4)} ${n(raio * 9)}"/>` : '';
  return `<g class="no ${status}" data-chave="n:${escapar(id)}" transform="translate(${n(x)} ${n(y)})">`
    + `<title>${escapar(tipo ? `${tipo}: ${rotulo(agente)}` : rotulo(agente))}</title>`
    + `<circle class="fundo" r="${raio}" fill="#000"/>${neon('circle', `r="${raio}"`, cor, status !== 'concluido')}${giro}`
    + `<path d="${SIMBOLO[status]}" transform="scale(${Math.min(1, n(raio / 14))})" fill="none" stroke="#fff" stroke-width="1.4"/>`
    + `${desenharNome(nome)}</g>`;
}

function desenharNome({ lado, x, y1, y2, nome, fazendo }) {
  const classe = ['fim', 'meio', 'ini'][lado + 1];
  return `<text class="${classe}" x="${n(x)}" y="${n(y1)}">${escapar(nome)}</text>`
    + (fazendo ? `<text class="q ${classe}" x="${n(x)}" y="${n(y2)}">${escapar(fazendo)}</text>` : '');
}

function fazendoAgora({ status, fazendo, permissao }) {
  if (status === 'concluido') return '';
  return status === 'esperando' ? situacao({ status, permissao }) : fazendo || SITUACAO.trabalhando;
}

function situacao({ status, permissao }) {
  return status === 'esperando' && permissao ? PERMISSAO : SITUACAO[status];
}

function encurtar(texto, letras) {
  const partes = [...texto];
  return partes.length > letras ? `${partes.slice(0, letras - 1).join('')}…` : texto;
}

function desenharCentro(sessao, feature, { centro, raioCentro: raio, estreito }) {
  const status = sessao?.status;
  let arco = '';
  if (status === 'esperando' || feature?.aguarda) {
    arco = neon('circle', `r="${raio}"`, CORES.rosa, true);
  } else if (feature) {
    const feitas = etapasConcluidas(feature);
    if (feitas) arco = neon('circle', `r="${raio}" pathLength="5" stroke-dasharray="${feitas} 5"`, CORES.verde, true);
  } else if (NO_CENTRO[status]) {
    arco = `<g class="gira lento">${neon('circle', `r="${raio}" pathLength="100" stroke-dasharray="28 72"`, CORES.azul, true)}</g>`;
  }
  const texto = feature ? `${etapasConcluidas(feature)} de 5` : NO_CENTRO[status] ?? 'Ocioso';
  const [x, y] = centro;
  const tronco = estreito && sessao?.agentes.length
    ? `<path d="M18 ${y}H${x}" stroke="${CORES.linha}" fill="none"/>` : '';
  return `${tronco}<g class="centro${estreito ? ' menor' : ''}" transform="translate(${x} ${n(y)})">`
    + `<circle r="${raio}" fill="#000" stroke="${CORES.linha}"/><g transform="rotate(-90)">${arco}</g>`
    + `<text class="grande" y="-1">${texto}</text><text class="q" y="${estreito ? 16 : 20}">${feature ? 'etapas' : 'Claude'}</text></g>`;
}
