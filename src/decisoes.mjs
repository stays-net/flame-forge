// O texto de forge/decisoes.md: o que o gestor decidiu e o relato do Revisor. O arquivo vai ao Git
// e o cliente pode editá-lo; o painel só acrescenta no fim.
export const MAXIMO = 4000;
const RESPOSTAS = { aprovar: 'aprovado', ajustar: 'ajuste pedido' };
const DADOS = { consulta: 'só consulta', altera: 'altera dados' };
// Pela linha de comando quem registra é o agente, com o que o gestor disse na conversa.
const ORIGENS = { gestor: 'painel', agente: 'chat' };
// Com este recuo, dentro de um item, o Markdown não lê título, item nem traço.
const RECUO = ' '.repeat(6);
const QUEBRA = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const CONTROLES = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g;

export function decisao(feature, { autor, tipo, etapa, comentario }, quando = new Date()) {
  return item(quando, feature, [`${etapa}: ${RESPOSTAS[tipo]}`,
    DADOS[feature.dados] ?? 'dados não declarados', `pelo ${ORIGENS[autor]}`], comentario);
}

export function relato(feature, texto, quando = new Date()) {
  return item(quando, feature, ['relato do Revisor'], texto);
}

export function validarComentario(comentario) {
  return validar(comentario ?? '', 0, 'O comentário pode ter até 4.000 caracteres.');
}

export function validarRelato(texto) {
  return validar(texto, 1, 'O relato precisa ter de 1 a 4.000 caracteres.');
}

function validar(texto, minimo, mensagem) {
  const limpo = typeof texto === 'string' ? texto.trim() : '';
  const tamanho = [...limpo].length;
  if (tamanho < minimo || tamanho > MAXIMO) {
    throw Object.assign(new Error(mensagem), { code: 'VALOR_INVALIDO' });
  }
  return limpo;
}

function item(quando, { id, titulo }, partes, texto) {
  // A fila pode ter sido editada à mão: o título também não abre outra linha.
  const linhas = [`- ${[dataEHora(quando), `${emLinhas(titulo).join(' ')} (${id})`, ...partes].join(' · ')}`];
  if (texto) linhas.push(...emLinhas(texto).map((linha) => (linha.trim() ? RECUO + linha : '')));
  return linhas.map((linha) => `${linha}\n`).join('');
}

function emLinhas(texto) {
  return texto.split(QUEBRA).map((linha) => semTags(linha.replace(CONTROLES, '')));
}

// O recuo não segura HTML: <h1> viraria título. A barra faz o sinal valer como texto; se já
// houver uma, outra a anularia.
function semTags(linha) {
  return linha.replace(/(\\*)<(?=[a-z/!?])/gi, (achado, barras) => (barras.length % 2 ? achado : `${barras}\\<`));
}

// No fuso da máquina: AAAA-MM-DD HH:mm.
function dataEHora(quando) {
  const dois = (numero) => String(numero).padStart(2, '0');
  return `${quando.getFullYear()}-${dois(quando.getMonth() + 1)}-${dois(quando.getDate())} `
    + `${dois(quando.getHours())}:${dois(quando.getMinutes())}`;
}
