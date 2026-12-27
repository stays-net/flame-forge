// Texto que chega pela entrada padrão. Assim o shell não executa o que ele traz entre crases ou em $(...).
import { MAXIMO } from './decisoes.mjs';

// Sobra para espaços nas pontas, que não contam. Um caractere ocupa até 4 bytes.
const TETO = 4 * MAXIMO + 1024;

export async function lerEntrada(entrada) {
  if (entrada.isTTY) {
    throw erro('Com - no lugar do texto, ele vem da entrada, e ela é o terminal. '
      + "Envie o texto com <<'FIM', como mostra o README, ou escreva-o no lugar do -.");
  }
  const decodificador = new TextDecoder('utf-8', { fatal: true });
  let texto = '';
  let bytes = 0;
  for await (const pedaco of entrada) {
    texto += decodificar(decodificador, pedaco, { stream: true });
    bytes += pedaco.length;
    // Sair daqui fecha a entrada: o resto não é lido.
    if (bytes > TETO || [...texto.trim()].length > MAXIMO) throw erro('O texto pode ter até 4.000 caracteres.');
  }
  return texto + decodificar(decodificador);
}

function decodificar(decodificador, ...args) {
  try {
    return decodificador.decode(...args);
  } catch {
    throw erro('O texto da entrada precisa estar em UTF-8.');
  }
}

function erro(mensagem) {
  return Object.assign(new Error(mensagem), { code: 'VALOR_INVALIDO' });
}
