// Deixa `velho` com o conteúdo de `novo`, aproveitando os elementos que já estão na página:
// foco, clique em andamento e animações continuam.
// Quem tem data-chave só é aproveitado pela mesma chave; os demais, pela posição e pela tag.
const TEXTO = 3;

export function igualar(velho, novo) {
  const chaves = new Set([...novo.childNodes].map(chaveDe).filter(Boolean));
  const porChave = new Map();
  for (const elemento of [...velho.children]) {
    const chave = chaveDe(elemento);
    // Sai antes da comparação, para os que ficam não precisarem mudar de lugar.
    if (chave && !chaves.has(chave)) elemento.remove();
    else if (chave) porChave.set(chave, elemento);
  }
  let atual = velho.firstChild;
  for (const no of [...novo.childNodes]) {
    const chave = chaveDe(no);
    const par = chave ? porChave.get(chave) : atual;
    if (!par || par.nodeName !== no.nodeName || chaveDe(par) !== chave) {
      velho.insertBefore(no, atual);
    } else {
      if (par === atual) atual = atual.nextSibling;
      else velho.insertBefore(par, atual);
      igualarNo(par, no);
    }
  }
  while (atual) {
    const proximo = atual.nextSibling;
    atual.remove();
    atual = proximo;
  }
}

// Texto não tem dataset; chave vazia conta como sem chave.
const chaveDe = (no) => no.dataset?.chave || null;

function igualarNo(velho, novo) {
  if (velho.nodeType === TEXTO) {
    if (velho.data !== novo.data) velho.data = novo.data;
    return;
  }
  for (const { name } of [...velho.attributes]) {
    if (!novo.hasAttribute(name)) velho.removeAttribute(name);
  }
  for (const { name, value } of [...novo.attributes]) {
    if (velho.getAttribute(name) !== value) velho.setAttribute(name, value);
  }
  igualar(velho, novo);
}
