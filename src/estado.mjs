// Reduz os eventos a sessões e agentes. Sumido e ocioso dependem da hora: saem no retrato.
const SUMIU = 10 * 60_000;
const OCIOSO = 30 * 60_000;
// Quem espera uma resposta ou uma tarefa em segundo plano pode ficar quieto por horas, não para sempre.
const ESQUECIDO = 12 * 60 * 60_000;
const DE_TOOL = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest']);
// Fim de turno do agente principal.
const FIM_DE_TURNO = new Set(['Stop', 'StopFailure', 'Interrupt']);
const DE_CHAMADA = new Set(['Agent', 'Task']);
const VERBOS = { Edit: 'Editando', Write: 'Editando', NotebookEdit: 'Editando', Read: 'Lendo' };
const FRASES = {
  Bash: 'Rodando comando', PowerShell: 'Rodando comando',
  Grep: 'Pesquisando', Glob: 'Pesquisando', WebSearch: 'Pesquisando', WebFetch: 'Lendo página',
  Agent: 'Chamando agente', Task: 'Chamando agente', AskUserQuestion: 'Perguntando',
};

export function criarEstado() {
  return { sessoes: new Map() };
}

export function aplicar(estado, evento) {
  const conhecida = estado.sessoes.get(evento.sessao);
  retomarSessao(conhecida, evento.t);
  if (conhecida && !evento.agente) pararCalado(conhecida, evento);
  // Parar e encerrar só valem para o que já é conhecido.
  if (evento.tipo === 'SubagentStop' || evento.tipo === 'SessionEnd') {
    if (!conhecida) return;
    if (evento.tipo === 'SubagentStop') pararAgente(conhecida, evento);
    else encerrarSessao(conhecida, evento);
    atualizarTrechoPrincipal(conhecida, evento.t);
    return;
  }
  const sessao = obterSessao(estado, evento);
  sessao.ultimo = evento.t;
  if (evento.feature && !evento.agente) marcarFeature(sessao, evento);
  if (evento.alvo) registrarChamada(sessao, evento);
  if (evento.agente) atualizarAgente(sessao, evento);
  else atualizarPrincipal(sessao, evento);
  atualizarTrechoPrincipal(sessao, evento.t);
}

// Ao reler o histórico: quem não dá sinal há 10 min pode ter acabado com o painel fechado, então
// termina no último evento. Um evento novo reabre a sessão e o agente.
export function encerrarParados(estado, agora) {
  for (const sessao of estado.sessoes.values()) {
    const calada = agora - sessao.ultimo >= SUMIU;
    const abertos = [...sessao.agentes.values()].filter((agente) => agente.fim === null);
    const recente = (agente) => agente.fim === null && agora - agente.ultimo < SUMIU;
    const parados = abertos.filter((agente) => calada
      || ![agente, ...descendentes(sessao, agente.id)].some(recente));
    // Calcula os fins antes de fechar: fechar um agente muda quem está ativo.
    for (const [agente, fim] of parados.map((parado) => [parado, fimSumido(sessao, parado)])) {
      fecharAgente(agente, fim);
      agente.reabre = true;
    }
    if (calada && sessao.status !== 'concluido') {
      sessao.antes = { status: sessao.status, desde: sessao.desde, fazendo: sessao.fazendo };
      Object.assign(sessao, { status: 'concluido', desde: sessao.ultimo, fazendo: null });
    }
  }
}

function retomarSessao(sessao, t) {
  if (!sessao?.antes) return;
  const { status, desde } = sessao.antes;
  // Com o painel fechado não se sabe se ele trabalhou; já a pergunta seguia aberta.
  if (status === 'trabalhando') mudarTrecho(sessao, 'p', sessao.ultimo);
  Object.assign(sessao, sessao.antes, { antes: null, desde: status === 'trabalhando' ? t : desde });
}

export function retrato(estado, agora) {
  return { sessoes: [...estado.sessoes.values()].map((sessao) => retratoSessao(sessao, agora)) };
}

function obterSessao(estado, { sessao: id, t }) {
  if (!estado.sessoes.has(id)) {
    estado.sessoes.set(id, { id, status: 'trabalhando', desde: t, ultimo: t, fazendo: null,
      segundoPlano: false, permissao: false, agentes: new Map(), chamadas: [], antes: null,
      trechos: [['w', t, null]], chamando: 0, // do agente principal, como nos subagentes
      marcos: [] }); // [desde quando, feature] em que o principal trabalha
  }
  return estado.sessoes.get(id);
}

// O principal trata de uma feature até citar outra.
function marcarFeature(sessao, { feature, t }) {
  if (sessao.marcos.at(-1)?.[1] !== feature) sessao.marcos.push([t, feature]);
}

function featureEm(sessao, t) {
  return sessao.marcos.findLast(([desde]) => desde <= t)?.[1] ?? null;
}

// Vale o que a chamada diz; depois, o que o próprio agente citou, a feature de quem o chamou e, por
// fim, a que o principal tratava na hora.
function featureDoAgente(sessao, agente) {
  const vistos = new Set();
  let atual = agente;
  while (atual && !vistos.has(atual)) {
    vistos.add(atual);
    const chamada = chamadaDe(sessao, atual.id);
    const dita = chamada?.feature ?? atual.feature;
    if (dita) return dita;
    const pai = sessao.agentes.get(chamada?.por);
    if (!pai) return featureEm(sessao, chamada?.t ?? atual.inicio);
    atual = pai;
  }
  return null;
}

function mudarStatus(sessao, status, t) {
  if (sessao.status !== status) {
    sessao.status = status;
    sessao.desde = t;
  }
}

// O que a tela já mostrava como parado continua parado. Mas a ação que termina, ou o próximo passo
// de quem trabalhava, mostra que ele não tinha parado.
function pararCalado(sessao, { tipo, t }) {
  const continuou = tipo.startsWith('PostToolUse')
    || (sessao.status === 'trabalhando' && tipo !== 'UserPromptSubmit' && tipo !== 'SessionEnd');
  if (!continuou && estaParada(statusSessao(sessao, t))) mudarTrecho(sessao, 'p', sessao.ultimo);
}

// A permissão pedida por um subagente fica na linha dele: o principal espera por ele (e), não pela
// pessoa. Contar nos dois somaria a mesma espera duas vezes.
function trechoPrincipal(sessao) {
  if (sessao.status === 'esperando') return 'v';
  if (sessao.status === 'segundo_plano') return 'e';
  if (sessao.status === 'concluido') return 'p';
  const espera = sessao.chamando && descendentes(sessao, null).some((filho) => filho.fim === null);
  return espera ? 'e' : 'w';
}

function atualizarTrechoPrincipal(sessao, t) {
  const k = trechoPrincipal(sessao);
  mudarTrecho(sessao, k, t);
  // Quarto item: a espera é por uma permissão, e não por uma pergunta.
  if (k === 'v' && sessao.permissao) sessao.trechos.at(-1)[3] = true;
}

function atualizarPrincipal(sessao, evento) {
  contarChamadas(sessao, evento);
  if (evento.tipo === 'UserPromptSubmit' || FIM_DE_TURNO.has(evento.tipo)) {
    descartarChamadas(sessao, null);
  }
  if (evento.motivo === 'permission_denied') negarPedidos(sessao, evento.t);
  if (evento.tipo === 'UserPromptSubmit') {
    mudarStatus(sessao, 'trabalhando', evento.t);
    sessao.fazendo = null;
  } else if (FIM_DE_TURNO.has(evento.tipo)) {
    encerrarTurno(sessao, evento);
  } else if (DE_TOOL.has(evento.tipo)) {
    mudarStatus(sessao, pedeResposta(evento) ? 'esperando' : 'trabalhando', evento.t);
    sessao.permissao = pedePermissao(evento);
    sessao.fazendo = descrever(evento) ?? sessao.fazendo;
  }
}

function encerrarTurno(sessao, { t, pergunta, segundoPlano }) {
  let status = 'concluido';
  if (pergunta) status = 'esperando';
  else if (segundoPlano || temAgenteAtivo(sessao, t)) status = 'segundo_plano';
  sessao.status = status;
  sessao.desde = t;
  sessao.segundoPlano = segundoPlano;
  sessao.permissao = false;
  sessao.fazendo = null;
}

// Negar a permissão encerra quem a esperava; um evento novo dele o reabre.
function negarPedidos(sessao, t) {
  const pedindo = [...sessao.agentes.values()]
    .filter((agente) => agente.fim === null && agente.trechos.at(-1)[0] === 'v');
  for (const agente of pedindo) {
    fecharAgente(agente, t);
    descartarChamadas(sessao, agente.id);
    Object.assign(agente, { ultimo: t, reabre: true });
  }
  atualizarEsperas(sessao, { tipo: 'Interrupt', agente: null, t });
}

function pedeResposta({ tipo, tool }) {
  return tipo === 'PermissionRequest' || (tipo === 'PreToolUse' && tool === 'AskUserQuestion');
}

// Perguntar com opções também passa pelo pedido de permissão, mas é uma pergunta.
function pedePermissao({ tipo, tool }) {
  return tipo === 'PermissionRequest' && tool !== 'AskUserQuestion';
}

function encerrarSessao(sessao, { t }) {
  // Calcula os fins antes de fechar: fechar um agente muda quem está ativo.
  const abertos = [...sessao.agentes.values()]
    .filter((agente) => agente.fim === null)
    .map((agente) => [agente, estaAtivo(sessao, agente, t) ? t : fimSumido(sessao, agente)]);
  for (const [agente, fim] of abertos) fecharAgente(agente, fim);
  Object.assign(sessao, { status: 'concluido', desde: t, ultimo: t, fazendo: null, segundoPlano: false,
    chamando: 0 });
}

// Só o começo de uma ação muda o texto; o PostToolUse mantém o que estava.
function descrever({ tipo, tool, arquivo }) {
  if (!tool || tipo.startsWith('PostToolUse')) return null;
  if (VERBOS[tool]) return `${VERBOS[tool]} ${arquivo ?? 'arquivo'}`;
  return FRASES[tool] ?? tool;
}

function novoAgente(id, t) {
  return { id, tipo: null, inicio: t, fim: null, ultimo: t, fazendo: null, trechos: [['w', t, null]],
    permissao: false,
    feature: null, // a primeira que ele mesmo citou
    reabre: false, // encerrado por suposição: qualquer evento novo dele o reabre
    chamando: 0 }; // chamadas de agente sem resposta
}

function atualizarAgente(sessao, evento) {
  const { agente: id, t, tipo } = evento;
  if (!sessao.agentes.has(id)) sessao.agentes.set(id, novoAgente(id, t));
  const agente = sessao.agentes.get(id);
  agente.tipo ||= evento.agenteTipo;
  // A chamada que ele faz pode ser sobre outra feature: não diz qual é a dele.
  if (!evento.alvo) agente.feature ??= evento.feature ?? null;

  if (agente.fim !== null && (tipo === 'SubagentStart' || agente.reabre)) reabrir(sessao, agente, t);
  if (tipo === 'SubagentStart') parear(sessao, agente);
  // Evento atrasado de um agente já encerrado não o reabre.
  if (agente.fim !== null) return;

  agente.ultimo = t;
  contarChamadas(agente, evento);
  mudarTrecho(agente, pedeResposta(evento) ? 'v' : 'w', t);
  agente.permissao = pedePermissao(evento);
  agente.fazendo = descrever(evento) ?? agente.fazendo;
  atualizarEsperas(sessao, evento);
  if (tipo === 'SubagentStart') aprovarChamada(sessao, evento);
}

// O subagente começar mostra que a permissão para o principal chamá-lo foi dada.
function aprovarChamada(sessao, { agente: id, t }) {
  if (!sessao.permissao || !sessao.chamando || chamadaDe(sessao, id)?.por !== null) return;
  mudarStatus(sessao, 'trabalhando', t);
  sessao.permissao = false;
}

// Qualquer outro evento do próprio agente mostra que ele não está bloqueado.
function contarChamadas(agente, { tipo, tool }) {
  if (!DE_CHAMADA.has(tool)) agente.chamando = 0;
  else if (tipo === 'PreToolUse') agente.chamando += 1;
  else if (tipo.startsWith('PostToolUse')) agente.chamando = Math.max(0, agente.chamando - 1);
}

// Quem chamou um agente e não teve resposta espera (e) enquanto houver descendente aberto.
function atualizarEsperas(sessao, { tipo, agente: origem, t }) {
  for (const agente of sessao.agentes.values()) {
    if (agente.fim !== null || !agente.chamando) continue;
    // O filho começar mostra que a permissão para chamá-lo foi dada.
    const aprovado = tipo === 'SubagentStart' && chamadaDe(sessao, origem)?.por === agente.id;
    if (agente.trechos.at(-1)[0] === 'v' && !aprovado) continue;
    const espera = descendentes(sessao, agente.id).some((filho) => filho.fim === null);
    if (mudarTrecho(agente, espera ? 'e' : 'w', t)) agente.ultimo = t;
  }
}

function pararAgente(sessao, { agente: id, agenteTipo, t }) {
  const agente = sessao?.agentes.get(id);
  // Sem tipo é agente interno do Claude Code.
  if (!agenteTipo || !agente) return;
  agente.reabre = false;
  descartarChamadas(sessao, id);
  if (agente.fim !== null) return;
  fecharAgente(agente, t);
  agente.ultimo = t;
  sessao.ultimo = t;
  atualizarEsperas(sessao, { tipo: 'SubagentStop', agente: id, t });
}

function fecharAgente(agente, fim) {
  fecharTrecho(agente, fim);
  const [, de, ate] = agente.trechos.at(-1);
  if (de === ate && agente.trechos.length > 1) agente.trechos.pop();
  agente.fim = fim;
  agente.fazendo = null;
  agente.chamando = 0;
}

function fecharTrecho(agente, t) {
  agente.trechos.at(-1)[2] = t;
}

// Devolve se o tipo do trecho aberto mudou.
function mudarTrecho(agente, k, t) {
  const [atual, de] = agente.trechos.at(-1);
  if (atual === k) return false;
  // Trecho sem duração é substituído. O relógio da máquina pode voltar: o trecho não termina antes de começar.
  if (t <= de) agente.trechos.pop();
  else fecharTrecho(agente, t);
  const anterior = agente.trechos.at(-1);
  if (anterior?.[0] === k) anterior[2] = null;
  else agente.trechos.push([k, Math.max(t, de), null]);
  return true;
}

function reabrir(sessao, agente, t) {
  const { fim } = agente;
  const esperou = descendentes(sessao, agente.id).some((filho) => filho.trechos.some(
    ([k, de, ate]) => (k === 'w' || k === 'v') && de < t && (ate ?? t) > fim,
  ));
  if (t > fim) agente.trechos.push([esperou ? 'e' : 'p', fim, t]);
  agente.trechos.push(['w', t, null]);
  agente.fim = null;
  agente.reabre = false;
}

// Uma chamada é { por, tipo, desc, agente, feature, t }; agente null = ainda sem par.
function chamadaDe(sessao, agenteId) {
  return sessao.chamadas.find((chamada) => chamada.agente === agenteId);
}

function chamadaLivre(sessao, tipo) {
  return sessao.chamadas.find((chamada) => chamada.agente === null && chamada.tipo === tipo);
}

// Sem par no fim do turno de quem chamou: a chamada foi negada ou falhou.
function descartarChamadas(sessao, por) {
  sessao.chamadas = sessao.chamadas.filter((c) => c.por !== por || c.agente !== null);
}

function descartarFalha(sessao, { por, tipo, desc }) {
  const i = sessao.chamadas.findIndex(
    (c) => c.agente === null && c.por === por && c.tipo === tipo && c.desc === desc,
  );
  if (i >= 0) sessao.chamadas.splice(i, 1);
}

function parear(sessao, agente) {
  if (chamadaDe(sessao, agente.id)) return;
  const chamada = chamadaLivre(sessao, agente.tipo);
  if (chamada) chamada.agente = agente.id;
}

function registrarChamada(sessao, { tipo: evento, agente: por, alvo, feature = null, t }) {
  const { tipo, desc, id } = alvo;
  if (evento === 'PreToolUse') sessao.chamadas.push({ por, tipo, desc, agente: null, feature, t });
  if (evento === 'PostToolUseFailure') descartarFalha(sessao, { por, tipo, desc });
  if (evento === 'PostToolUse' && id) confirmarPar(sessao, { por, tipo, desc, agente: id, feature, t });
}

// O PostToolUse diz qual agente nasceu de qual chamada: troca o par se o palpite errou.
function confirmarPar(sessao, certa) {
  const iguais = sessao.chamadas.filter(
    (c) => c.por === certa.por && c.tipo === certa.tipo && c.desc === certa.desc,
  );
  if (iguais.some((c) => c.agente === certa.agente)) return;
  const chamada = iguais.find((c) => c.agente === null) ?? iguais[0];
  const anterior = chamadaDe(sessao, certa.agente);
  if (!chamada) {
    if (anterior) anterior.agente = null;
    sessao.chamadas.push(certa);
    return;
  }
  const dono = chamada.agente;
  chamada.agente = certa.agente;
  if (anterior) {
    anterior.agente = dono;
  } else if (dono) {
    const sobra = chamadaLivre(sessao, certa.tipo);
    if (sobra) sobra.agente = dono;
  }
}

function descendentes(sessao, id) {
  const achados = new Set();
  const fila = [id];
  for (const pai of fila) {
    for (const chamada of sessao.chamadas) {
      const filho = sessao.agentes.get(chamada.agente);
      if (chamada.por === pai && filho && filho.id !== id && !achados.has(filho)) {
        achados.add(filho);
        fila.push(filho.id);
      }
    }
  }
  return [...achados];
}

// Aberto e recente; quem espera resposta tem um prazo maior.
function deuSinal(agente, agora) {
  const prazo = agente.trechos.at(-1)[0] === 'v' ? ESQUECIDO : SUMIU;
  return agente.fim === null && agora - agente.ultimo < prazo;
}

function estaAtivo(sessao, agente, agora) {
  if (agente.fim !== null) return false;
  return deuSinal(agente, agora)
    || descendentes(sessao, agente.id).some((filho) => deuSinal(filho, agora));
}

function temAgenteAtivo(sessao, agora) {
  return [...sessao.agentes.values()].some((agente) => deuSinal(agente, agora));
}

// Quem esperava um filho (e) durou até o último sinal dele.
function fimSumido(sessao, agente) {
  if (agente.trechos.at(-1)[0] !== 'e') return agente.ultimo;
  return Math.max(agente.ultimo, ...descendentes(sessao, agente.id).map((filho) => filho.ultimo));
}

function statusSessao(sessao, agora) {
  const pedidos = [...sessao.agentes.values()]
    .filter((agente) => agente.trechos.at(-1)[0] === 'v' && deuSinal(agente, agora));
  if (pedidos.length && sessao.status !== 'esperando') {
    return { status: 'esperando', desde: Math.min(...pedidos.map((agente) => agente.trechos.at(-1)[1])),
      permissao: pedidos.every((agente) => agente.permissao) };
  }
  let { status, desde } = sessao;
  const calada = agora - sessao.ultimo >= SUMIU;
  const orfa = status === 'segundo_plano' && !sessao.segundoPlano && !temAgenteAtivo(sessao, agora);
  const esquecida = ['esperando', 'segundo_plano'].includes(status) && agora - sessao.ultimo >= ESQUECIDO;
  if (esquecida || (calada && (status === 'trabalhando' || orfa))) {
    status = 'concluido';
    desde = sessao.ultimo;
  }
  if (status === 'concluido' && agora - desde >= OCIOSO) status = 'ocioso';
  return { status, desde, permissao: status === 'esperando' && sessao.permissao };
}

const estaParada = ({ status }) => status === 'concluido' || status === 'ocioso';

function retratoSessao(sessao, agora) {
  const { status, desde, permissao } = statusSessao(sessao, agora);
  const parada = estaParada({ status });
  const trechos = retratoTrechos(sessao, parada ? desde : null, agora);
  return {
    id: sessao.id,
    status,
    desde,
    permissao, // esperando por um pedido de permissão, e não por uma pergunta
    fazendo: parada ? null : sessao.fazendo,
    trechos,
    esperou: somar(trechos, 'v'), // tempo do principal esperando a pessoa
    feature: sessao.marcos.at(-1)?.[1] ?? null,
    // [feature, de, até]: quando o principal tratou de cada uma.
    features: sessao.marcos.map(([de, feature], i) => [feature, de, sessao.marcos[i + 1]?.[0] ?? Math.max(de, agora)]),
    agentes: [...sessao.agentes.values()].map((agente) => retratoAgente(sessao, agente, agora)),
  };
}

// Numa cópia: dada como parada pela hora, a sessão ainda pode voltar.
function retratoTrechos(sessao, parou, agora) {
  const copia = { trechos: sessao.trechos.map((trecho) => [...trecho]) };
  if (parou !== null) mudarTrecho(copia, 'p', parou);
  const aberto = copia.trechos.at(-1);
  aberto[2] = Math.max(aberto[1], agora);
  return copia.trechos;
}

const somar = (trechos, tipo) => trechos.reduce((soma, [k, de, ate]) => (k === tipo ? soma + ate - de : soma), 0);

function retratoAgente(sessao, agente, agora) {
  const ativo = estaAtivo(sessao, agente, agora);
  // Encerrado ou sumido: o último trecho termina no fim.
  const fim = ativo ? null : agente.fim ?? fimSumido(sessao, agente);
  const trechos = agente.trechos.map(([k, de, ate]) => [k, de, ate ?? fim ?? agora]);
  const chamada = chamadaDe(sessao, agente.id);
  let status = 'concluido';
  if (ativo) status = trechos.at(-1)[0] === 'v' ? 'esperando' : 'trabalhando';
  return {
    id: agente.id,
    pai: chamada?.por ?? null,
    tipo: agente.tipo,
    desc: chamada?.desc ?? null,
    feature: featureDoAgente(sessao, agente),
    status,
    permissao: status === 'esperando' && agente.permissao,
    inicio: agente.inicio,
    fim,
    trabalhado: somar(trechos, 'w'),
    fazendo: ativo ? agente.fazendo : null,
    trechos,
  };
}
