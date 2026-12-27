// Quem pode falar com o servidor. Qualquer página aberta no navegador consegue tentar esta porta:
//  1. Host precisa ser o local, com a porta (barra DNS rebinding);
//  2. a página prova o código pelo cookie; o hook, pelo cabeçalho;
//  3. Origin precisa ser o do painel (outra porta de localhost conta como mesmo site no cookie).
import { createHash, timingSafeEqual } from 'node:crypto';

const hosts = (porta) => [`127.0.0.1:${porta}`, `localhost:${porta}`];
// Cookie não separa portas: o nome separa dois painéis abertos ao mesmo tempo.
const nomeCookie = (porta) => `forge_${porta}`;
const resumo = (texto) => createHash('sha256').update(texto).digest();

export function hostAceito(host, porta) {
  return hosts(porta).includes(host?.toLowerCase());
}

export function origemAceita(origem, porta) {
  return hosts(porta).some((host) => origem === `http://${host}`);
}

// O resumo iguala os tamanhos, então nem o comprimento do código aparece no tempo.
export function mesmoCodigo(recebido, certo) {
  return typeof recebido === 'string' && timingSafeEqual(resumo(recebido), resumo(certo));
}

// Compara o valor ainda codificado: decodificar falharia com um cookie estragado.
export function cookieAceito(cabecalho, porta, codigo) {
  const prefixo = `${nomeCookie(porta)}=`;
  return (cabecalho ?? '').split(';')
    .map((parte) => parte.trim())
    .filter((parte) => parte.startsWith(prefixo))
    .some((parte) => mesmoCodigo(parte.slice(prefixo.length), encodeURIComponent(codigo)));
}

export function cookieDeAcesso(porta, codigo) {
  return `${nomeCookie(porta)}=${encodeURIComponent(codigo)}; HttpOnly; SameSite=Strict; Path=/`;
}
