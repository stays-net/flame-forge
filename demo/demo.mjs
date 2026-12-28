// Painel com dados de mentira, para olhar a tela: node demo/demo.mjs [cenario] [porta]
// Cenários: completo (padrão), vazio, muitos, longo, parado. Ctrl+C encerra e apaga a pasta.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { normalizar } from '../src/eventos.mjs';
import { criar, definirDados, etapa, pedirAprovacao, responder } from '../src/fila.mjs';
import { iniciar } from '../src/servidor.mjs';

const MIN = 60_000;
const CODIGO = 'demo';
const CODIGO_HOOK = 'demo-hook';
const LONGO = 'Permitir que o proprietário aprove pelo celular cada manutenção acima do valor combinado no contrato';

const ev = (sessao, hook_event_name, extras = {}) => ({ session_id: sessao, hook_event_name, ...extras });
const de = (agente, tipo) => ({ agent_id: agente, agent_type: tipo });
const chamar = (sessao, tipo, desc, por, feature = '') => ev(sessao, 'PreToolUse', { ...por, tool_name: 'Agent',
  tool_input: { subagent_type: tipo, description: desc, prompt: `Feature ${feature}` } });
const comando = (sessao, texto) => ev(sessao, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: `node forge.mjs ${texto}` } });
const comecar = (sessao, id, tipo) => ev(sessao, 'SubagentStart', de(id, tipo));
const parar = (sessao, id, tipo) => ev(sessao, 'SubagentStop', de(id, tipo));
const usar = (sessao, tool, arquivo, por) => ev(sessao, 'PreToolUse', { ...por, tool_name: tool,
  tool_input: { file_path: `/projeto/${arquivo}` } });

// [minutos atrás, payload do hook]
// `ids`: das features em andamento, para os agentes aparecerem em cada uma.
function historico(cenario, ids) {
  if (cenario === 'vazio') return [];
  if (cenario === 'muitos' || cenario === 'longo') return varios(cenario);
  // No completo, a pergunta ficou horas sem resposta: a linha do tempo a encurta.
  const antes = cenario === 'parado' ? 0 : 150;
  const lista = [
    [95, ev('s0', 'UserPromptSubmit')], [94, ev('s0', 'Stop')],
    [42 + antes, ev('s1', 'UserPromptSubmit')],
    [42 + antes, comando('s1', `dados ${ids.painel} consulta`)],
    [41 + antes, chamar('s1', 'arquiteto', 'Desenhar a solução')], [41 + antes, comecar('s1', 'a1', 'arquiteto')],
    [35 + antes, parar('s1', 'a1', 'arquiteto')],
    [34 + antes, chamar('s1', 'dados', 'Modelar a base')], [34 + antes, comecar('s1', 'a2', 'dados')],
    [27 + antes, parar('s1', 'a2', 'dados')],
    [26 + antes, ev('s1', 'Stop', { last_assistant_message: 'Posso construir a tela?' })],
    [20, ev('s1', 'UserPromptSubmit')],
    [19.5, comando('s1', `dados ${ids.limpeza} consulta`)],
    [19, chamar('s1', 'lider-plano', 'Planejar o aviso', {}, ids.limpeza)], [19, comecar('s1', 'b1', 'lider-plano')],
    [18, chamar('s1', 'dados', 'Achar as limpezas do dia', de('b1', 'lider-plano'))], [18, comecar('s1', 'b2', 'dados')],
    [14, parar('s1', 'b2', 'dados')], [13, parar('s1', 'b1', 'lider-plano')],
    [12.5, comando('s1', `etapa ${ids.painel} construcao andamento`)],
    [17, ev('s1', 'PermissionRequest', { tool_name: 'Bash' })], [15, ev('s1', 'PostToolUse', { tool_name: 'Bash' })],
    [12, chamar('s1', 'dev', 'Construir a tela')], [12, comecar('s1', 'a3', 'dev')],
    [9, chamar('s1', 'dev', 'Listar reservas', de('a3', 'dev'))], [9, comecar('s1', 'a4', 'dev')],
    [7, chamar('s1', 'dev', 'Filtrar por data', de('a3', 'dev'))], [7, comecar('s1', 'a5', 'dev')],
    [6, chamar('s1', 'teste', 'Testar o filtro')], [6, comecar('s1', 'a6', 'teste')],
    [3, parar('s1', 'a4', 'dev')],
    [2, ev('s1', 'PermissionRequest', { ...de('a6', 'teste'), tool_name: 'Bash' })],
  ];
  if (cenario === 'parado') return [...lista.slice(0, 8), [26, ev('s1', 'Stop')]];
  return [...lista, [5, ev('s2', 'UserPromptSubmit')], [5, comando('s2', `etapa ${ids.relatorio} construcao andamento`)],
    [4, chamar('s2', 'dev', 'Somar a receita por imóvel', {}, ids.relatorio)], [4, comecar('s2', 'c1', 'dev')],
    [2, usar('s2', 'Edit', 'receita.ts', de('c1', 'dev'))]].sort((a, b) => b[0] - a[0]);
}

function varios(cenario) {
  const lista = [[60, ev('s1', 'UserPromptSubmit')]];
  for (let i = 0; i < 14; i += 1) {
    const desc = cenario === 'longo' ? `${LONGO} (${i + 1})` : `Tarefa ${i + 1}: revisar tela`;
    lista.push([55 - i * 3, chamar('s1', 'revisor', desc)], [55 - i * 3, comecar('s1', `a${i}`, 'revisor')]);
    if (i < 9) lista.push([50 - i * 3, parar('s1', `a${i}`, 'revisor')]);
    else lista.push([1, usar('s1', 'Edit', cenario === 'longo' ? `${'componente-'.repeat(6)}.tsx` : 'tela.tsx', de(`a${i}`, 'revisor'))]);
  }
  return lista.sort((a, b) => b[0] - a[0]);
}

async function montarFila(dir, cenario) {
  if (cenario === 'vazio') return {};
  const ids = {};
  const nova = (titulo) => criar(dir, titulo, 'agente');
  const pronta = await nova('Login com Google');
  await definirDados(dir, pronta.id, 'consulta');
  for (const qual of ['plano', 'entrega']) {
    await pedirAprovacao(dir, pronta.id, qual);
    await responder(dir, pronta.id, 'aprovar', 'agente');
  }
  const atual = await nova(cenario === 'longo' ? LONGO : 'Painel de reservas do dia');
  ids.painel = atual.id;
  await definirDados(dir, atual.id, 'consulta');
  await pedirAprovacao(dir, atual.id, 'plano');
  if (cenario !== 'parado') {
    await responder(dir, atual.id, 'aprovar', 'agente');
    await etapa(dir, atual.id, 'construcao', cenario === 'muitos' ? 'concluida' : 'andamento');
    const espera = await nova(cenario === 'longo' ? `${LONGO} e registre` : 'Aviso de limpeza atrasada');
    ids.limpeza = espera.id;
    if (cenario !== 'muitos') await pedirAprovacao(dir, espera.id, 'plano'); // sem dados: aprovar volta erro
  }
  await nova(cenario === 'longo' ? 'Umapalavramuitocompridasemespaconenhumparaquebrarnocartao' : 'Exportar para planilha');
  const relatorio = await nova('Relatório por imóvel');
  ids.relatorio = relatorio.id;
  if (cenario === 'completo') await etapa(dir, relatorio.id, 'construcao', 'andamento');
  await nova('Lembrete de check-in');
  return ids;
}

async function principal([cenario = 'completo', porta = '0']) {
  const dir = await mkdtemp(path.join(tmpdir(), 'forge-demo-'));
  const apagar = () => rm(dir, { recursive: true, force: true });
  let servidor;
  try {
    await mkdir(path.join(dir, 'forge'));
    const agora = Date.now();
    const ids = await montarFila(dir, cenario);
    const linhas = historico(cenario, ids).map(([atras, payload]) => `${JSON.stringify(normalizar(payload, agora - atras * MIN))}\n`);
    await writeFile(path.join(dir, 'forge', 'eventos.jsonl'), linhas.join(''));
    servidor = await iniciar({ dir, porta: Number(porta), codigo: CODIGO, codigoHook: CODIGO_HOOK, demo: true });
  } catch (falha) {
    await apagar();
    throw falha;
  }

  // Um evento por segundo, pelo mesmo caminho dos hooks de verdade.
  const arquivos = ['reservas.tsx', 'filtro.tsx', 'datas.ts'];
  let volta = 0;
  const vivo = cenario === 'completo' && setInterval(() => {
    volta += 1;
    const payload = usar('s1', volta % 2 ? 'Edit' : 'Read', arquivos[volta % 3], volta % 3 ? de('a5', 'dev') : {});
    fetch(`${servidor.url}/hook`, { method: 'POST', headers: { 'x-forge': CODIGO_HOOK },
      body: JSON.stringify(payload) }).catch(() => {});
  }, 1000);

  let saindo = false;
  const encerrar = async () => {
    if (saindo) return;
    saindo = true;
    clearInterval(vivo);
    await servidor.fechar();
    await apagar();
  };
  for (const sinal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sinal, encerrar);
  console.log(`${servidor.url}/?c=${CODIGO}`);
  console.log(`Projeto: ${dir}`);
}

await principal(process.argv.slice(2));
