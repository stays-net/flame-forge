// Tela do painel: recebe os quadros do servidor, desenha e envia o que o gestor decide.
// As funções exportadas são puras; o navegador só entra a partir de iniciar().
import { atividadeNa, desenharFiltro, paraFiltrar, recortar, situacaoDaFeature } from './filtro.js';
import { igualar } from './igualar.js';
import { desenharLinha, duracao } from './linha.js';
import { comAcima, desenharMapa, escapar, etapasConcluidas, PERMISSAO, rotulo } from './mapa.js';

const SITUACAO = { esperando: 'Esperando você', trabalhando: 'Trabalhando', segundo_plano: 'Em segundo plano',
  concluido: 'Concluído', ocioso: 'Ocioso' };
// Quem mais precisa de atenção primeiro.
const ORDEM = ['esperando', 'trabalhando', 'segundo_plano', 'concluido'];
const ATIVAS = new Set(['esperando', 'trabalhando', 'segundo_plano']);
const DADOS = { consulta: 'Só consulta', altera: 'Altera dados' };
const AGUARDA = { plano: 'Plano para aprovar', entrega: 'Entrega para aprovar' };
const MAXIMO_CONCLUIDOS = 6;
const RECONEXAO = 3000;
// O Claude que está ouvindo a fila lê um pedido em até 2 s: antes disso o aviso só piscaria.
const LEITURA = 2500;
// O servidor espera a fila por alguns segundos; além disto ele travou.
const PRAZO_DO_PEDIDO = 10_000;
// Quanto Aprovar e Ajustar ficam sem efeito depois de aparecer, mudar de lugar ou responder.
const BLOQUEIO = 800;
// Diferença de posição, em px, que conta como mudar de lugar.
const DESLOCOU = 4;
const DANIFICADA = 'O arquivo da fila está danificado. Nada foi alterado. Desfaça a última mudança em '
  + 'forge/fila.json ou renomeie o arquivo para começar uma fila nova.';
const ERROS_DA_FILA = new Map([
  ['FILA_INVALIDA', DANIFICADA],
  ['LINK_RECUSADO', 'Há um link na pasta forge, e o painel não usa links ali. Troque-o por um arquivo de verdade.'],
  ['PASTA_DO_GIT', 'A pasta forge tem o formato interno do Git, e o painel não a usa. Confira de onde veio o projeto.'],
]);
const FALHA_AO_DESENHAR = 'Não deu para mostrar o painel. Recarregue a página. Se continuar, feche o painel no '
  + 'terminal e abra de novo.';
const DEMONSTRACAO = 'Demonstração: estes dados são de mentira';
const FONTE = 'https://fonts.googleapis.com/css2?family=Geist:wght@300;400;500&display=swap';

const SINO = '<path d="M3 11.5H13L11.8 9.8V6.8A3.8 3.8 0 0 0 4.2 6.8V9.8ZM6.8 13.8H9.2"/>';
const GIRO = '<path d="M8 1.5A6.5 6.5 0 1 1 1.5 8"/>';
const ICONES = {
  esperando: SINO,
  trabalhando: GIRO,
  segundo_plano: '<path d="M4 1.5H12M4 14.5H12M5 1.5V4.5L11 11.5V14.5M11 1.5V4.5L5 11.5V14.5"/>',
  concluido: '<path d="M3 8.5L6.5 12L13 4.5"/>',
  ocioso: '<path d="M13 9.5A5.5 5.5 0 1 1 6.5 3A4.5 4.5 0 0 0 13 9.5Z"/>',
};
const icone = (nome) => `<svg class="situacao" viewBox="0 0 16 16" aria-hidden="true">${ICONES[nome]}</svg>`;
const pequeno = (desenho) => `<svg class="pequeno" viewBox="0 0 12 12" aria-hidden="true">${desenho}</svg>`;
const RELOGIO = pequeno('<circle cx="6" cy="6" r="5"/><path d="M6 3V6L8 7.5"/>');
const FECHAR = pequeno('<path d="M2 2L10 10M10 2L2 10"/>');
const SUBIR = pequeno('<path d="M2 8L6 4L10 8"/>');
const DESCER = pequeno('<path d="M2 4L6 8L10 4"/>');

// ---------- sessões

// O nome de cada agente principal: a feature mais recente dele, com "+1" se tratou de outras. Todas
// ficam na dica. Com o filtro, a feature escolhida. Nome repetido ganha número.
export function nomearSessoes(sessoes, features, filtrada = null) {
  const titulos = new Map(features.map((f) => [f.id, f.titulo]));
  const tratadas = (sessao) => {
    if (filtrada) return [filtrada.titulo];
    const ids = (sessao.features ?? []).map(([id]) => id).reverse();
    return [...new Set(ids)].filter((id) => titulos.has(id)).map((id) => titulos.get(id));
  };
  const comNome = sessoes.map((sessao) => {
    const [ultima = 'Agente principal', ...outras] = tratadas(sessao);
    return { ...sessao, nome: outras.length ? `${ultima} +${outras.length}` : ultima,
      dica: ['Agente principal', ...(ultima === 'Agente principal' ? [] : [ultima]), ...outras].join('\n') };
  });
  return comNome.map((sessao, i) => {
    const iguais = comNome.filter((outra) => outra.nome === sessao.nome);
    return iguais.length > 1 ? { ...sessao, nome: `${sessao.nome} (${iguais.indexOf(comNome[i]) + 1})` } : sessao;
  });
}

// A que o gestor escolheu fica. Sem escolha, troca só quando a atual para.
export function escolherSessao(sessoes, { escolhida, atual }) {
  const daEscolha = sessoes.find((s) => s.id === escolhida);
  if (daEscolha) return daEscolha;
  const daVez = sessoes.find((s) => s.id === atual);
  if (daVez && ATIVAS.has(daVez.status)) return daVez;
  return sessoes.filter((s) => s.status !== 'ocioso')
    .sort((a, b) => ORDEM.indexOf(a.status) - ORDEM.indexOf(b.status) || b.desde - a.desde)[0] ?? null;
}

export function desenharSessoes({ sessoes, atual, mostrarOciosos }) {
  const ociosas = sessoes.filter((s) => s.status === 'ocioso').length;
  const botao = ociosas ? `<button class="link" data-chave="ociosos" data-acao="ociosos" aria-pressed="${mostrarOciosos}">`
    + `${mostrarOciosos ? 'Ocultar ociosos' : `Ociosos ${ociosas}`}</button>` : '';
  const visiveisAgora = sessoes.filter((s) => mostrarOciosos || s.status !== 'ocioso' || s.id === atual);
  const cartoes = visiveisAgora.map((s) => {
    const situacao = situacaoDa(s);
    return `<button class="cartao sessao ${s.status}${s.id === atual ? ' atual' : ''}" data-chave="s:${escapar(s.id)}" `
      + `data-acao="sessao" data-id="${escapar(s.id)}" aria-pressed="${s.id === atual}" title="${escapar([situacao, s.dica].filter(Boolean).join('\n'))}">`
      + `<span class="nome">${escapar(s.nome)}</span><small>${escapar(resumoDaSessao(s))}</small>${icone(s.status)}</button>`;
  }).join('');
  return `<h2>Agentes<span>${botao}</span></h2>${cartoes || '<p class="vazio">Nenhum agente trabalhando</p>'}`;
}

function resumoDaSessao(sessao) {
  return (sessao.status === 'trabalhando' && sessao.fazendo) || situacaoDa(sessao);
}

function situacaoDa({ status, permissao }) {
  return status === 'esperando' && permissao ? PERMISSAO : SITUACAO[status];
}

// O turno acabou, mas um subagente continua: para o gestor, ainda está trabalhando.
export function contarTrabalhando(sessoes) {
  return sessoes.filter(({ status, agentes }) => status === 'trabalhando'
    || (status === 'segundo_plano' && agentes.some((a) => a.status !== 'concluido'))).length;
}

// ---------- fila

const comecou = (f) => f.estado === 'andamento' || Boolean(f.aguarda)
  || Object.values(f.etapas).some((valor) => valor !== 'pendente');

const porPrioridade = (a, b) => a.prioridade - b.prioridade;

export function separarFila(features) {
  const abertas = features.filter((f) => f.estado !== 'pronta').sort(porPrioridade);
  return { iniciadas: abertas.filter(comecou), paradas: abertas.filter((f) => !comecou(f)) };
}

// Posição, na fila do servidor, de quem está logo acima (-1) ou abaixo (1) na tela. null = não há.
export function vizinha(features, id, passo) {
  const { paradas } = separarFila(features);
  const alvo = paradas[paradas.findIndex((f) => f.id === id) + passo];
  if (!alvo) return null;
  return features.filter((f) => f.estado === 'fila').sort(porPrioridade).indexOf(alvo);
}

export function featureAtual(features) {
  const { iniciadas } = separarFila(features);
  return iniciadas.find((f) => f.estado === 'andamento') ?? iniciadas[0] ?? null;
}

// De qual feature a tela fala sem filtro: a que a sessão mostrada trata, se ainda estiver aberta.
export function featureDaVez(features, sessao) {
  return separarFila(features).iniciadas.find((f) => f.id === sessao?.feature) ?? featureAtual(features);
}

// Trabalho que não se sabe de qual feature é.
const trabalhaSemFeature = (sessoes) => sessoes.some((s) => s.status === 'trabalhando' && !s.feature);

const alguemTrabalha = (sessoes) => sessoes.some((s) => s.status === 'trabalhando');

// Desde quando há pedido que nenhum Claude leu. null = não há. Sem saber, fica como estava.
export function naoLidosDesde(desde, naoLidos, agora) {
  if (typeof naoLidos !== 'number') return desde;
  return naoLidos > 0 ? desde ?? agora : null;
}

// Quem está trabalhando ainda pode ler; parado, só lê quando o gestor mandar uma mensagem.
export function faltaAvisar(desde, agora, sessoes) {
  return desde !== null && agora - desde >= LEITURA && !alguemTrabalha(sessoes);
}

// `avisar`: falta mandar mensagem no Claude. `ativas`: ids das que têm agente trabalhando.
// `trabalhando`: há sessão trabalhando sem dizer em qual feature.
export function desenharFila({ features, erroFila, erro, avisar, trabalhando, ativas = new Set() }) {
  if (erroFila) {
    return avisoDaFila(ERROS_DA_FILA.get(erroFila) ?? 'Não deu para ler a fila agora.');
  }
  const { iniciadas, paradas } = separarFila(features);
  const erroDe = (alvo) => (erro?.alvo === alvo
    ? `<p class="aviso" data-chave="aviso:erro" role="alert">${escapar(erro.texto)}</p>` : '');
  // Sem a sessão dizer, só dá para saber em qual o agente trabalha quando há uma em andamento.
  const emCurso = iniciadas.filter((f) => f.estado === 'andamento' || !f.aguarda);
  const daVez = trabalhando && emCurso.length === 1 ? emCurso[0] : null;
  const cartoes = [
    ...iniciadas.map((f) => cartaoIniciado(f, f === daVez || ativas.has(f.id), erroDe(f.id))),
    ...paradas.map((f, i) => cartaoParado(f, i, paradas.length, erroDe(f.id))),
  ].join('');
  const vazio = features.length ? 'Fila vazia' : 'Crie a primeira feature';
  return erroDe('criar')
    + (avisar ? '<p class="aviso" data-chave="aviso:mensagem" role="status">Mande uma mensagem no Claude para continuar</p>' : '')
    + (cartoes || `<p class="vazio">${vazio}</p>`);
}

const avisoDaFila = (texto) => `<p class="aviso" data-chave="aviso:fila" role="alert">${texto}</p>`;

function detalhes(f) {
  const partes = [`${etapasConcluidas(f)} de 5 etapas`, DADOS[f.dados]].filter(Boolean);
  return `<small>${partes.map((parte) => `<span>${parte}</span>`).join('')}</small>`;
}

function cartaoIniciado(f, trabalhando, erro) {
  const id = escapar(f.id);
  const nome = escapar(f.titulo);
  let situacao = '';
  if (f.aguarda) situacao = 'esperando';
  else if (trabalhando) situacao = 'trabalhando';
  const responder = (acao, texto, classe) => `<button class="${classe}" data-chave="${acao}:${id}:${escapar(f.pedido)}" data-acao="${acao}" `
    + `data-id="${id}" data-pedido="${escapar(f.pedido)}" aria-label="${texto}: ${nome}">${texto}</button>`;
  const estado = f.aguarda
    ? `<strong>${AGUARDA[f.aguarda]}</strong><div class="botoes">${responder('aprovar', 'Aprovar', 'forte')}${responder('ajustar', 'Ajustar', '')}</div>`
    : `<p class="so-leitor">${trabalhando ? 'Trabalhando' : 'Em andamento'}</p>`;
  return `<article class="cartao ${situacao}" data-chave="${id}"><p class="nome" title="${nome}">${nome}</p>`
    + `${detalhes(f)}${estado}${erro}${situacao && icone(situacao)}</article>`;
}

function cartaoParado(f, i, total, erro) {
  const id = escapar(f.id);
  const nome = escapar(f.titulo);
  // aria-disabled, e não disabled, para o foco do teclado não se perder ao chegar na ponta.
  const mover = (acao, texto, desenho, naPonta) => `<button data-chave="${acao}:${id}" data-acao="${acao}" data-id="${id}" `
    + `aria-label="${texto}: ${nome}" title="${texto}" aria-disabled="${naPonta}">${desenho}</button>`;
  return `<article class="cartao parado" data-chave="${id}"><p class="nome" title="${nome}">${nome}</p>${detalhes(f)}`
    + `<div class="mover">${mover('subir', 'Subir', SUBIR, i === 0)}${mover('descer', 'Descer', DESCER, i === total - 1)}</div>`
    + `${erro}</article>`;
}

// Frase abaixo do título. O fim do turno do Claude não é o fim da feature.
export function resumir(sessao, feature) {
  if (!sessao) return feature ? resumoDaFeature(feature) : 'Abra o Claude neste projeto para começar';
  const parada = sessao.status === 'concluido' || sessao.status === 'ocioso';
  const ativos = sessao.agentes.filter((a) => a.status !== 'concluido').length;
  const subagentes = ativos ? ` · ${ativos} ${ativos === 1 ? 'subagente ativo' : 'subagentes ativos'}` : '';
  return (feature && parada ? resumoDaFeature(feature) : resumoDaSessao(sessao)) + subagentes;
}

const resumoDaFeature = ({ aguarda, estado }) => AGUARDA[aguarda]
  ?? (estado === 'pronta' ? 'Feature pronta' : 'Nenhum agente trabalhando');

// ---------- concluídos

// A chave muda quando há novidade, e aí o item dispensado volta.
const chaveDoAgente = ({ id, fim }) => `a:${id}:${fim}`;

export function concluidos(features, agentes) {
  return [
    ...features.filter((f) => f.estado === 'pronta').sort((a, b) => b.atualizada - a.atualizada)
      .map((f) => ({ chave: `f:${f.id}:${f.atualizada}`, titulo: f.titulo, dica: f.titulo, feature: true })),
    ...agentes.filter((a) => a.status === 'concluido').sort((a, b) => b.fim - a.fim)
      .map((a) => ({ chave: chaveDoAgente(a), titulo: rotulo(a), dica: a.desc ? `${a.tipo ?? 'Agente'}: ${a.desc}` : rotulo(a),
        tempo: a.trabalhado })),
  ];
}

export function desenharConcluidos(itens, dispensados) {
  const naTela = itens.filter((item) => !dispensados.has(item.chave));
  const ocultos = itens.length - naTela.length;
  const mostrados = [
    ...naTela.filter((item) => item.feature).slice(0, MAXIMO_CONCLUIDOS),
    ...naTela.filter((item) => !item.feature).slice(0, MAXIMO_CONCLUIDOS),
  ];
  const resto = naTela.length - mostrados.length;
  const botoes = (ocultos ? `<button class="link" data-chave="mostrar" data-acao="mostrar">Mostrar ${ocultos}</button>` : '')
    + (naTela.length > 1 ? '<button class="link" data-chave="limpar" data-acao="limpar">Limpar</button>' : '');
  const cartoes = mostrados.map(({ chave, titulo, dica, feature, tempo }) =>
    `<article class="cartao pronto${feature ? ' feature' : ''}" data-chave="${escapar(chave)}" title="${escapar(dica)}">`
    + `<p class="nome">${escapar(titulo)}</p><small>${feature ? 'Feature pronta'
      : `${RELOGIO}<span class="so-leitor">Duração</span>${duracao(tempo)}`}</small>`
    + `<button class="x" data-chave="dispensar:${escapar(chave)}" data-acao="dispensar" data-id="${escapar(chave)}" aria-label="Dispensar ${escapar(titulo)}">${FECHAR}</button>`
    + '</article>').join('');
  return `<h2>Concluídos<span>${botoes}</span></h2>${cartoes || '<p class="vazio">Nada por aqui</p>'}`
    + (resto ? `<p class="vazio">Mais ${resto}</p>` : '');
}

// Concluído dispensado sai do mapa e da linha, a menos que tenha alguém visível abaixo.
export function visiveis(agentes, dispensados) {
  return comAcima(agentes, agentes.filter((a) => a.status !== 'concluido' || !dispensados.has(chaveDoAgente(a))));
}

// O que está guardado no navegador pode ter sido mexido.
export const soLista = (valor) => (Array.isArray(valor) ? valor : []);

// O erro mostrado na feature vale até ela mudar. Depois de um pedido recusado por ter mudado,
// o quadro novo ainda vai chegar: o aviso espera por ele e sai quando o pedido mudar de novo.
export function atualizarErro(erro, features) {
  const feature = features.find((f) => f.id === erro?.alvo);
  if (erro?.recusado === undefined) return erro && feature?.atualizada !== erro.versao ? null : erro;
  const pedido = feature?.pedido ?? null;
  if (pedido === (erro.novo ?? erro.recusado)) return erro;
  return erro.novo || !pedido ? null : { ...erro, novo: pedido };
}

// ---------- respostas do gestor

// Responder não tem volta: decide se um clique em Aprovar ou Ajustar vale. Cada botão é
// identificado pela ação e pelo pedido que está na tela.
export function criarGuarda(agora) {
  let lugares = new Map();
  const livreEm = new Map();
  let todosLivresEm = -Infinity;
  let comeco = null;

  const bloqueado = (botao) => agora() < Math.max(todosLivresEm, livreEm.get(botao) ?? -Infinity);

  return {
    bloqueado,
    // `atuais`: botão -> [x, y] na página. Quem apareceu ou mudou de lugar fica bloqueado.
    observar(atuais) {
      for (const [botao, [x, y]] of atuais) {
        const antes = lugares.get(botao);
        if (!antes || Math.abs(x - antes[0]) > DESLOCOU || Math.abs(y - antes[1]) > DESLOCOU) {
          livreEm.set(botao, agora() + BLOQUEIO);
        }
      }
      for (const botao of livreEm.keys()) if (!atuais.has(botao)) livreEm.delete(botao);
      lugares = atuais;
    },
    // Botão null: começou fora de Aprovar e Ajustar.
    comecar(botao, meio) {
      comeco = { botao, meio, valia: botao !== null && !bloqueado(botao) };
    },
    // `detalhe` é o event.detail: 0 = teclado ou leitor de tela, 2 = segundo clique seguido.
    aceitar(botao, { detalhe }) {
      const inicio = comeco;
      comeco = null;
      if (bloqueado(botao) || detalhe > 1) return false;
      // O leitor de tela aciona o botão sem tecla nem ponteiro.
      if (detalhe === 0 && inicio?.meio !== 'tecla') return true;
      return inicio !== null && inicio.valia && inicio.botao === botao;
    },
    // A tecla subiu: se dela não saiu um clique, o próximo sem começo é do leitor de tela.
    soltarTecla() { if (comeco?.meio === 'tecla') comeco = null; },
    enviar() { todosLivresEm = Infinity; },
    enviado() { todosLivresEm = agora() + BLOQUEIO; },
  };
}

// ---------- navegador

function iniciar() {
  const el = (id) => document.getElementById(id);
  const dispensados = new Set(soLista(ler('dispensados', [])));
  const tela = { quadro: null, conectado: false, diferenca: 0, atual: null, escolhida: null,
    filtro: null, desde: null, concluidos: [],
    mostrarOciosos: false, erro: null, naoLidosDesde: null, falhou: false };
  const enviando = new Map(); // alvo -> 'indo' | 'feito' (falta chegar o quadro novo)
  const desenhado = new Map();
  const guarda = criarGuarda(() => performance.now());
  let fimDoBloqueio = null;
  let horaDoAviso = null;
  const tituloDaAba = document.title;

  carregarFonte();
  conectar();
  setInterval(mostrarRelogio, 500);
  addEventListener('resize', desenhar);
  document.addEventListener('click', aoClicar);
  document.addEventListener('pointerdown', ({ target }) => guarda.comecar(respostaEm(target), 'ponteiro'));
  document.addEventListener('keydown', aoTeclar);
  // O clique da barra de espaço sai logo depois do keyup.
  document.addEventListener('keyup', () => setTimeout(guarda.soltarTecla));
  addEventListener('blur', guarda.soltarTecla);
  el('nova').addEventListener('submit', aoCriar);

  function conectar() {
    const fluxo = new EventSource('/ao-vivo');
    fluxo.onmessage = ({ data }) => {
      tela.quadro = JSON.parse(data);
      tela.diferenca = tela.quadro.agora - Date.now();
      tela.conectado = true;
      // Antes de desenhar: o aviso vale mesmo que o resto da tela falhe.
      avisarDemonstracao(tela.quadro.demo === true);
      enviando.forEach((fase, alvo) => { if (fase === 'feito') enviando.delete(alvo); });
      tela.naoLidosDesde = naoLidosDesde(tela.naoLidosDesde, tela.quadro.naoLidos, performance.now());
      tela.erro = atualizarErro(tela.erro, tela.quadro.fila?.features ?? []);
      desenhar();
    };
    fluxo.onerror = () => {
      tela.conectado = false;
      mostrarConexao();
      // O navegador tenta de novo sozinho, menos quando o servidor recusa.
      if (fluxo.readyState === EventSource.CLOSED) setTimeout(conectar, RECONEXAO);
    };
  }

  function avisarDemonstracao(demo) {
    escrever(el('demonstracao'), demo ? DEMONSTRACAO : '');
    const titulo = demo ? `Demonstração · ${tituloDaAba}` : tituloDaAba;
    if (document.title !== titulo) document.title = titulo;
  }

  // Uma tela pela metade não pode passar por atual.
  function desenhar() {
    try {
      if (tela.quadro) desenharQuadro();
      tela.falhou = false;
    } catch {
      tela.falhou = true;
      trocar('fila', avisoDaFila(FALHA_AO_DESENHAR));
    }
    mostrarConexao();
  }

  function desenharQuadro() {
    const { agora, retrato: { sessoes: todas }, fila, erroFila = null } = tela.quadro;
    const features = fila?.features ?? [];
    const opcoes = paraFiltrar(features, separarFila(features).iniciadas, todas);
    const filtrada = opcoes.find((f) => f.id === tela.filtro) ?? null;
    tela.filtro = filtrada?.id ?? null;
    const mostradas = filtrada
      ? todas.filter((s) => atividadeNa(s, filtrada.id)).map((s) => recortar(s, filtrada.id)) : todas;
    const sessoes = nomearSessoes(mostradas, features, filtrada);
    const sessao = escolherSessao(sessoes, tela);
    tela.atual = sessao?.id ?? null;
    tela.desde = sessao?.desde ?? null;
    tela.concluidos = concluidos(filtrada ? [filtrada] : features, sessao?.agentes ?? []);

    const feature = filtrada ?? featureDaVez(features, sessao);
    const situacoes = new Map(features.map((f) => [f.id, situacaoDaFeature(f, todas)]));
    const agentes = visiveis(sessao?.agentes ?? [], dispensados);
    el('titulo').textContent = feature?.titulo ?? sessao?.nome ?? 'Nenhum agente trabalhando';
    el('resumo').textContent = resumir(sessao, feature);
    document.body.classList.toggle('responder', features.some((f) => f.aguarda));
    mostrarRelogio();

    trocar('filtro', desenharFiltro({ opcoes, situacoes, escolhida: tela.filtro }));
    trocar('fila', desenharFila({ features, erroFila, erro: tela.erro,
      avisar: faltaAvisar(tela.naoLidosDesde, performance.now(), todas), trabalhando: trabalhaSemFeature(todas),
      ativas: new Set([...situacoes].filter(([, situacao]) => situacao === 'trabalhando').map(([id]) => id)) }));
    trocar('sessoes', desenharSessoes({ sessoes, atual: tela.atual, mostrarOciosos: tela.mostrarOciosos }));
    trocar('concluidos', desenharConcluidos(tela.concluidos, dispensados));
    trocar('mapa', desenharMapa({ sessao: sessao && { ...sessao, agentes }, feature,
      largura: el('mapa').clientWidth, altura: Math.min(Math.max(innerHeight - 190, 500), 860) }));
    trocar('linha', desenharLinha({ agentes, agora, umaFeature: filtrada !== null,
      principal: sessao?.trechos.length ? sessao : null }));
    vigiarRespostas();
    esperarLeitura();
  }

  // O aviso depende do tempo, e pode não chegar outro quadro.
  function esperarLeitura() {
    clearTimeout(horaDoAviso);
    const falta = tela.naoLidosDesde + LEITURA - performance.now();
    if (tela.naoLidosDesde !== null && falta > 0) horaDoAviso = setTimeout(desenhar, falta + 20);
  }

  // Depois de cada desenho: o cartão pode ter subido para baixo do ponteiro do gestor.
  function vigiarRespostas() {
    const botoes = [...document.querySelectorAll('[data-pedido]')];
    guarda.observar(new Map(botoes.map((botao) => {
      const { left, top } = botao.getBoundingClientRect();
      return [respostaEm(botao), [left + scrollX, top + scrollY]];
    })));
    mostrarBloqueio();
  }

  function mostrarBloqueio() {
    let falta = false;
    for (const botao of document.querySelectorAll('[data-pedido]')) {
      // Uma leitura só: se o bloqueio acabasse entre duas, o botão ficaria inativo na tela.
      const bloqueado = guarda.bloqueado(respostaEm(botao));
      botao.setAttribute('aria-disabled', bloqueado);
      falta ||= bloqueado;
    }
    clearTimeout(fimDoBloqueio);
    if (falta) fimDoBloqueio = setTimeout(mostrarBloqueio, 100);
  }

  // Aprovar ou Ajustar de um pedido, como a guarda os identifica. null = outro lugar da página.
  function respostaEm(alvo) {
    const botao = alvo.closest('[data-pedido]');
    return botao && `${botao.dataset.acao} ${botao.dataset.pedido}`;
  }

  function aoTeclar(evento) {
    if (evento.key !== 'Enter' && evento.key !== ' ') return;
    const resposta = respostaEm(evento.target);
    // Tecla presa não responde de novo.
    if (evento.repeat && resposta) evento.preventDefault();
    else if (!evento.repeat) guarda.comecar(resposta, 'tecla');
  }

  // Ajusta só o que mudou: foco, clique em andamento e animações continuam.
  function trocar(id, html) {
    if (desenhado.get(id) === html) return;
    desenhado.set(id, html);
    const novo = document.createElement('template');
    novo.innerHTML = html;
    const focado = document.activeElement;
    igualar(el(id), novo.content);
    // Mudar um elemento de lugar tira o foco dele.
    if (focado?.isConnected && focado !== document.activeElement) focado.focus();
  }

  function mostrarConexao() {
    const emDia = tela.conectado && !tela.falhou;
    let texto = tela.conectado ? 'Tela desatualizada' : 'Painel desconectado';
    if (emDia) {
      const { sessoes } = tela.quadro.retrato;
      texto = sessoes.length ? `${contarTrabalhando(sessoes)} de ${sessoes.length} trabalhando` : 'Conectado';
    }
    escrever(el('conexao'), texto);
    document.body.classList.toggle('fora', !emDia);
    document.body.classList.toggle('ligado', emDia);
  }

  function mostrarRelogio() {
    const { desde } = tela;
    // Desconectado, o relógio para: não dá para saber se a situação ainda é a mesma.
    if (desde !== null && (!tela.conectado || tela.falhou)) return;
    escrever(el('relogio'), desde === null ? '' : duracao(Date.now() + tela.diferenca - desde));
  }

  function aoClicar({ target, detail }) {
    const botao = target.closest('[data-acao]');
    const resposta = botao && respostaEm(botao);
    if (resposta && !guarda.aceitar(resposta, { detalhe: detail })) return;
    if (!botao || !tela.quadro || botao.getAttribute('aria-disabled') === 'true') return;
    const { acao, id, pedido } = botao.dataset;
    const acoes = {
      // Clicar na escolhida volta a mostrar todas.
      filtrar: () => { tela.filtro = id && id !== tela.filtro ? id : null; },
      sessao: () => { tela.escolhida = id; },
      ociosos: () => { tela.mostrarOciosos = !tela.mostrarOciosos; },
      dispensar: () => dispensar(() => dispensados.add(id)),
      limpar: () => dispensar(() => tela.concluidos.forEach((item) => dispensados.add(item.chave))),
      mostrar: () => dispensar(() => tela.concluidos.forEach((item) => dispensados.delete(item.chave))),
      subir: () => mover(id, -1),
      descer: () => mover(id, 1),
      aprovar: () => responder(id, 'aprovar', pedido),
      ajustar: () => responder(id, 'ajustar', pedido),
    };
    acoes[acao]();
    desenhar();
  }

  function dispensar(mudar) {
    mudar();
    guardar('dispensados', [...dispensados].slice(-500));
  }

  function mover(id, passo) {
    const posicao = vizinha(tela.quadro.fila?.features ?? [], id, passo);
    if (posicao !== null) enviar(id, { acao: 'mover', id, posicao });
  }

  async function responder(id, resposta, pedido) {
    guarda.enviar();
    mostrarBloqueio();
    await enviar(id, { acao: 'responder', id, resposta, pedido });
    guarda.enviado();
    desenhar();
  }

  async function aoCriar(evento) {
    evento.preventDefault();
    const campo = el('nova-titulo');
    const titulo = campo.value;
    // Só limpa se o gestor não começou a escrever outra coisa enquanto enviava.
    if (await enviar('criar', { acao: 'criar', titulo }) && campo.value === titulo) campo.value = '';
  }

  // Um pedido por vez para cada alvo: clique repetido não vira pedido repetido.
  async function enviar(alvo, pedido) {
    if (enviando.has(alvo)) return false;
    enviando.set(alvo, 'indo');
    tela.erro = null;
    const falha = await pedirAoServidor(pedido);
    if (falha === null) {
      enviando.set(alvo, 'feito');
    } else {
      enviando.delete(alvo);
      const { atualizada } = tela.quadro?.fila?.features.find((f) => f.id === alvo) ?? {};
      tela.erro = { alvo, texto: falha.texto, versao: atualizada,
        recusado: falha.codigo === 'PEDIDO_MUDOU' ? pedido.pedido : undefined };
    }
    desenhar();
    return falha === null;
  }
}

// null = deu certo; senão, { texto, codigo } do erro.
async function pedirAoServidor(pedido) {
  try {
    const resposta = await fetch('/fila', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pedido), signal: AbortSignal.timeout(PRAZO_DO_PEDIDO) });
    if (resposta.ok) return null;
    const corpo = await resposta.json().catch(() => null);
    return { texto: corpo?.mensagem ?? 'Algo deu errado. Tente de novo.', codigo: corpo?.erro };
  } catch (falha) {
    // O pedido pode ter chegado antes de o servidor travar.
    if (falha.name === 'TimeoutError') {
      return { texto: 'O painel não respondeu. Confira se a mudança aparece antes de tentar de novo.' };
    }
    return { texto: 'Não deu para falar com o painel. Tente de novo.' };
  }
}

function escrever(elemento, texto) {
  if (elemento.textContent !== texto) elemento.textContent = texto;
}

// Pelo script a fonte não segura a tela quando não há internet.
function carregarFonte() {
  document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: FONTE }));
}

function ler(nome, padrao) {
  try {
    return JSON.parse(localStorage.getItem(nome)) ?? padrao;
  } catch {
    return padrao;
  }
}

function guardar(nome, valor) {
  try {
    localStorage.setItem(nome, JSON.stringify(valor));
  } catch {
    // Sem armazenamento, vale só até fechar a página.
  }
}

if (typeof document !== 'undefined') iniciar();
