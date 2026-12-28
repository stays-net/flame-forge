import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarEstado, aplicar, encerrarParados, retrato } from '../src/estado.mjs';

const MIN = 60_000;

const ev = (t, tipo, extra = {}) => ({ t, tipo, sessao: 's1', agente: null, agenteTipo: null, tool: null,
  arquivo: null, alvo: null, pergunta: false, segundoPlano: false, ...extra });
const comeca = (t, id, tipo) => ev(t, 'SubagentStart', { agente: id, agenteTipo: tipo });
const para = (t, id, tipo) => ev(t, 'SubagentStop', { agente: id, agenteTipo: tipo });
const chama = (t, por, tipo, desc) => ev(t, 'PreToolUse', { agente: por, tool: 'Agent', alvo: { tipo, desc, id: null } });
const lancou = (t, por, tipo, desc, id) => ev(t, 'PostToolUse', { agente: por, tool: 'Agent', alvo: { tipo, desc, id } });
const usa = (t, id, tool, arquivo = null) => ev(t, 'PreToolUse', { agente: id, agenteTipo: id && 'dados', tool, arquivo });

function montar(...eventos) {
  const estado = criarEstado();
  for (const evento of eventos) aplicar(estado, evento);
  return estado;
}
const sessao = (estado, agora) => retrato(estado, agora).sessoes[0];
const agente = (estado, id, agora) => sessao(estado, agora).agentes.find((a) => a.id === id);

test('pai pela chamada', () => {
  const estado = montar(
    ev(0, 'UserPromptSubmit'),
    chama(1, null, 'arquiteto', 'Desenhar'),
    comeca(2, 'a', 'arquiteto'),
    chama(3, 'a', 'dados', 'Modelar base'),
    comeca(4, 'd', 'dados'),
  );
  assert.equal(agente(estado, 'a', 5).pai, null);
  assert.equal(agente(estado, 'd', 5).pai, 'a');
  assert.equal(agente(estado, 'd', 5).desc, 'Modelar base');
  assert.equal(agente(estado, 'd', 5).tipo, 'dados');
});

test('dois do mesmo tipo em paralelo: PostToolUse corrige o par', () => {
  const estado = montar(
    chama(1, null, 'arquiteto', 'Chefe'),
    comeca(2, 'a', 'arquiteto'),
    chama(3, null, 'dados', 'X'),
    chama(4, 'a', 'dados', 'Y'),
    comeca(5, 'd1', 'dados'), // na verdade é o Y
    comeca(6, 'd2', 'dados'),
    lancou(7, 'a', 'dados', 'Y', 'd1'),
    lancou(8, null, 'dados', 'X', 'd2'),
  );
  assert.deepEqual([agente(estado, 'd1', 9).pai, agente(estado, 'd1', 9).desc], ['a', 'Y']);
  assert.deepEqual([agente(estado, 'd2', 9).pai, agente(estado, 'd2', 9).desc], [null, 'X']);
});

test('PostToolUse antes do SubagentStart reserva a chamada', () => {
  const estado = montar(
    chama(1, null, 'dados', 'X'),
    chama(2, null, 'dados', 'Y'),
    lancou(3, null, 'dados', 'Y', 'd2'),
    comeca(4, 'd1', 'dados'),
    comeca(5, 'd2', 'dados'),
  );
  assert.equal(agente(estado, 'd1', 6).desc, 'X');
  assert.equal(agente(estado, 'd2', 6).desc, 'Y');
});

test('reabre e espera', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'Base'),
    comeca(10, 'd', 'dados'),
    para(10, 'a', 'arquiteto'),
    para(20, 'd', 'dados'),
    comeca(20, 'a', 'arquiteto'),
  );
  const a = agente(estado, 'a', 30);
  assert.deepEqual(a.trechos, [['w', 0, 10], ['e', 10, 20], ['w', 20, 30]]);
  assert.equal(a.status, 'trabalhando');
  assert.equal(a.inicio, 0);
  assert.equal(a.fim, null);
});

test('parado: reabre sem filho ativo', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    para(10, 'a', 'arquiteto'),
    comeca(20, 'a', 'arquiteto'),
  );
  assert.deepEqual(agente(estado, 'a', 30).trechos, [['w', 0, 10], ['p', 10, 20], ['w', 20, 30]]);
});

test('permissão', () => {
  const estado = montar(
    comeca(0, 'a', 'dados'),
    ev(5, 'PermissionRequest', { agente: 'a', tool: 'Bash' }),
  );
  assert.equal(agente(estado, 'a', 7).status, 'esperando');
  aplicar(estado, ev(9, 'PostToolUse', { agente: 'a', tool: 'Bash' }));
  assert.deepEqual(agente(estado, 'a', 12).trechos, [['w', 0, 5], ['v', 5, 9], ['w', 9, 12]]);
  assert.equal(agente(estado, 'a', 12).status, 'trabalhando');
});

test('AskUserQuestion deixa esperando e não some', () => {
  const estado = montar(comeca(0, 'a', 'dados'), usa(1, 'a', 'AskUserQuestion'));
  assert.equal(agente(estado, 'a', 60 * MIN).status, 'esperando');
});

test('permissão do agente principal', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), ev(5, 'PermissionRequest', { tool: 'Bash' }));
  assert.equal(sessao(estado, 7).status, 'esperando');
  aplicar(estado, ev(9, 'PostToolUse', { tool: 'Bash' }));
  assert.equal(sessao(estado, 10).status, 'trabalhando');
});

test('trabalhado soma só w', () => {
  const estado = montar(
    comeca(0, 'a', 'dados'),
    ev(5, 'PermissionRequest', { agente: 'a', tool: 'Bash' }),
    ev(9, 'PostToolUse', { agente: 'a', tool: 'Bash' }),
    para(12, 'a', 'dados'),
    comeca(20, 'a', 'dados'),
    para(22, 'a', 'dados'),
  );
  assert.equal(agente(estado, 'a', 100).trabalhado, 5 + 3 + 2);
});

test('agente sumido', () => {
  const estado = montar(comeca(0, 'a', 'dados'));
  const a = agente(estado, 'a', 10 * MIN + 1);
  assert.equal(a.status, 'concluido');
  assert.equal(a.fim, 0);
  assert.deepEqual(a.trechos, [['w', 0, 0]]);
});

test('R4: agente com descendente ativo não é dado como sumido', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'Base'),
    comeca(2, 'd', 'dados'),
    chama(3, 'd', 'teste', 'Testar'),
    comeca(4, 't', 'teste'),
    usa(15 * MIN, 't', 'Bash'),
  );
  assert.equal(agente(estado, 'a', 16 * MIN).status, 'trabalhando');
  assert.equal(agente(estado, 'd', 16 * MIN).status, 'trabalhando');
  assert.equal(agente(estado, 'a', 30 * MIN).status, 'concluido');
});

test('sessão: Stop com e sem pergunta, e ociosa 30 min depois', () => {
  const perguntou = montar(ev(0, 'UserPromptSubmit'), ev(1, 'Stop', { pergunta: true, segundoPlano: true }));
  assert.equal(sessao(perguntou, 60 * MIN).status, 'esperando');

  const acabou = montar(ev(0, 'UserPromptSubmit'));
  assert.equal(sessao(acabou, 1).status, 'trabalhando');
  aplicar(acabou, ev(5, 'Stop'));
  assert.equal(sessao(acabou, 6).status, 'concluido');
  assert.equal(sessao(acabou, 6).desde, 5);
  assert.equal(sessao(acabou, 5 + 30 * MIN).status, 'ocioso');
});

test('sessão: Stop com subagente ativo fica em segundo plano', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), comeca(1, 'a', 'dados'), ev(2, 'Stop'));
  assert.equal(sessao(estado, 3).status, 'segundo_plano');
});

test('sessão em segundo plano cujo subagente sumiu é concluída', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), comeca(1, 'a', 'dados'), ev(2, 'Stop'));
  assert.equal(sessao(estado, 11 * MIN).status, 'concluido');
});

test('R5: Stop com tarefa em segundo plano', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), ev(2, 'Stop', { segundoPlano: true }));
  assert.equal(sessao(estado, 60 * MIN).status, 'segundo_plano');
});

const H = 60 * MIN;

test('com o painel aberto, espera e segundo plano duram no máximo 12 h', () => {
  const perguntou = { pergunta: true };
  for (const [evento, status] of [[ev(5, 'Stop', perguntou), 'esperando'], [ev(5, 'PermissionRequest', { tool: 'Bash' }), 'esperando'],
    [ev(5, 'Stop', { segundoPlano: true }), 'segundo_plano'],
    [ev(5, 'PermissionRequest', { tool: 'Bash', agente: 'a', agenteTipo: 'dev' }), 'esperando']]) {
    const estado = montar(ev(0, 'UserPromptSubmit'), evento);
    assert.equal(sessao(estado, 5 + 12 * H - 1).status, status);
    const s = sessao(estado, 5 + 12 * H);
    assert.deepEqual([s.status, s.permissao], ['ocioso', false]);
    assert.ok(s.agentes.every((a) => a.status === 'concluido' && a.fim === 5));
  }
});

test('ao reler o histórico, quem está calado há 10 min termina no último evento', () => {
  const eventos = {
    pergunta: [ev(5, 'Stop', { pergunta: true })],
    permissao: [ev(5, 'PermissionRequest', { tool: 'Bash' })],
    segundoPlano: [ev(5, 'Stop', { segundoPlano: true })],
    subagente: [comeca(3, 'a', 'dev'), ev(5, 'PermissionRequest', { tool: 'Bash', agente: 'a', agenteTipo: 'dev' })],
  };
  for (const [nome, lista] of Object.entries(eventos)) {
    const estado = montar(ev(0, 'UserPromptSubmit'), ...lista);
    encerrarParados(estado, 5 + 10 * MIN - 1);
    assert.notEqual(sessao(estado, 6).status, 'concluido', nome);
    encerrarParados(estado, 5 + 10 * MIN);
    const s = sessao(estado, 5 + 10 * MIN);
    assert.deepEqual([s.status, s.desde, s.fazendo, s.permissao], ['concluido', 5, null, false], nome);
    assert.ok(s.agentes.every((a) => a.status === 'concluido' && a.fim === 5), nome);
  }
});

test('encerrado ao reler o histórico: um evento novo reabre a sessão e o agente', () => {
  const t = 60 * MIN;
  const base = () => {
    const estado = montar(ev(0, 'UserPromptSubmit'), comeca(1, 'a', 'dev'),
      ev(5, 'PermissionRequest', { tool: 'Bash', agente: 'a', agenteTipo: 'dev' }));
    encerrarParados(estado, t);
    return estado;
  };
  const doAgente = base();
  aplicar(doAgente, usa(t + 1, 'a', 'Bash'));
  assert.equal(agente(doAgente, 'a', t + 2).status, 'trabalhando');
  assert.deepEqual([sessao(doAgente, t + 2).status, sessao(doAgente, t + 2).desde], ['trabalhando', t + 1]);

  const doPrincipal = base();
  aplicar(doPrincipal, usa(t + 1, null, 'Read'));
  assert.equal(sessao(doPrincipal, t + 2).status, 'trabalhando');
  assert.equal(agente(doPrincipal, 'a', t + 2).status, 'concluido');
});

test('ao reler o histórico, a sessão com agente recente só perde o agente parado', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), comeca(1, 'velho', 'dev'), comeca(2, 'novo', 'dev'),
    usa(20 * MIN, 'novo', 'Bash'));
  encerrarParados(estado, 21 * MIN);
  assert.equal(sessao(estado, 21 * MIN).status, 'trabalhando');
  assert.deepEqual([agente(estado, 'velho', 21 * MIN).fim, agente(estado, 'novo', 21 * MIN).fim], [1, null]);
});

test('só o pedido de permissão leva a marca de permissão', () => {
  const casos = [[ev(1, 'PermissionRequest', { tool: 'Bash' }), true], [ev(1, 'Stop', { pergunta: true }), false],
    [ev(1, 'PreToolUse', { tool: 'AskUserQuestion' }), false], [ev(1, 'PermissionRequest', { tool: 'AskUserQuestion' }), false]];
  for (const [evento, esperado] of casos) {
    const s = sessao(montar(ev(0, 'UserPromptSubmit'), evento), 2);
    assert.deepEqual([s.status, s.permissao], ['esperando', esperado]);
  }
  const doAgente = (tool) => sessao(montar(ev(0, 'UserPromptSubmit'), comeca(1, 'a', 'dev'),
    ev(2, 'PermissionRequest', { tool, agente: 'a', agenteTipo: 'dev' })), 3);
  for (const [tool, esperado] of [['Bash', true], ['AskUserQuestion', false]]) {
    const s = doAgente(tool);
    assert.deepEqual([s.status, s.permissao, s.agentes[0].permissao], ['esperando', esperado, esperado]);
  }
  const respondida = montar(ev(0, 'UserPromptSubmit'), ev(1, 'PermissionRequest', { tool: 'Bash' }), ev(2, 'Stop', { pergunta: true }));
  assert.equal(sessao(respondida, 3).permissao, false);
});

test('R6: tool do principal depois do Stop volta a trabalhando', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), ev(2, 'Stop'), usa(8, null, 'Read', 'a.js'));
  assert.equal(sessao(estado, 9).status, 'trabalhando');
  assert.equal(sessao(estado, 9).desde, 8);
});

test('tool de subagente depois do Stop não muda a sessão', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), comeca(1, 'a', 'dados'), ev(2, 'Stop'), usa(3, 'a', 'Bash'));
  assert.equal(sessao(estado, 4).status, 'segundo_plano');
});

test('R7: sessão sem eventos por 10 min é concluída', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), usa(100, null, 'Bash'));
  assert.equal(sessao(estado, 100 + 10 * MIN - 1).status, 'trabalhando');
  const s = sessao(estado, 100 + 10 * MIN);
  assert.equal(s.status, 'concluido');
  assert.equal(s.desde, 100);
  assert.equal(s.fazendo, null);
});

test('R7: evento de agente mantém a sessão trabalhando', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), comeca(9 * MIN, 'a', 'dados'));
  assert.equal(sessao(estado, 15 * MIN).status, 'trabalhando');
});

test('fazendo descreve a tool sem conteúdo', () => {
  const casos = [['Edit', 'tela.js', 'Editando tela.js'], ['Read', 'tela.js', 'Lendo tela.js'],
    ['Bash', null, 'Rodando comando'], ['Grep', null, 'Pesquisando'], ['mcp__x__y', null, 'mcp__x__y']];
  for (const [tool, arquivo, texto] of casos) {
    const estado = montar(comeca(0, 'a', 'dados'), usa(1, 'a', tool, arquivo), usa(1, null, tool, arquivo));
    assert.equal(agente(estado, 'a', 2).fazendo, texto);
    assert.equal(sessao(estado, 2).fazendo, texto);
  }
});

test('SubagentStop sem tipo não altera nada', () => {
  const estado = montar(comeca(0, 'a', 'dados'));
  const antes = retrato(estado, 50);
  aplicar(estado, para(10, 'a', ''));
  aplicar(estado, para(11, 'a', null));
  assert.deepEqual(retrato(estado, 50), antes);
});

test('SubagentStop de agente desconhecido não cria nada', () => {
  const estado = montar(para(1, 'x', 'dados'));
  assert.deepEqual(retrato(estado, 2), { sessoes: [] });
});

test('evento de agente sem SubagentStart cria o agente', () => {
  const estado = montar(usa(5, 'z', 'Bash'));
  assert.equal(agente(estado, 'z', 6).inicio, 5);
  assert.equal(agente(estado, 'z', 6).tipo, 'dados');
});

test('R8: PostToolUseFailure encerra a espera e mantém o texto', () => {
  const estado = montar(comeca(0, 'a', 'dados'), usa(1, 'a', 'Bash'),
    ev(2, 'PermissionRequest', { agente: 'a', tool: 'Bash' }),
    ev(5, 'PostToolUseFailure', { agente: 'a', tool: 'Bash' }));
  assert.equal(agente(estado, 'a', 6).status, 'trabalhando');
  assert.equal(agente(estado, 'a', 6).fazendo, 'Rodando comando');
});

test('R8: PostToolUseFailure do principal volta a trabalhando', () => {
  const estado = montar(ev(1, 'PermissionRequest', { tool: 'Bash' }), ev(2, 'PostToolUseFailure', { tool: 'Bash' }));
  assert.equal(sessao(estado, 3).status, 'trabalhando');
});

for (const tipo of ['Interrupt', 'StopFailure']) {
  test(`R8: ${tipo} conclui a sessão, mesmo esperando`, () => {
    const estado = montar(ev(0, 'UserPromptSubmit'), ev(1, 'PermissionRequest', { tool: 'Bash' }), ev(4, tipo));
    const s = sessao(estado, 5);
    assert.deepEqual([s.status, s.desde, s.fazendo], ['concluido', 4, null]);
  });

  test(`R8: ${tipo} com subagente ativo fica em segundo plano`, () => {
    const estado = montar(ev(0, 'UserPromptSubmit'), comeca(1, 'a', 'dados'), ev(4, tipo));
    assert.equal(sessao(estado, 5).status, 'segundo_plano');
    assert.equal(agente(estado, 'a', 5).status, 'trabalhando');
  });
}

test('R8: SessionEnd encerra os agentes ativos e a sessão', () => {
  const estado = montar(
    comeca(0, 'velho', 'dados'),
    comeca(11 * MIN, 'a', 'dados'),
    ev(11 * MIN, 'PermissionRequest', { agente: 'a', tool: 'Bash' }),
    ev(12 * MIN, 'SessionEnd'),
  );
  const s = sessao(estado, 13 * MIN);
  assert.deepEqual([s.status, s.desde], ['concluido', 12 * MIN]);
  const a = agente(estado, 'a', 13 * MIN);
  assert.deepEqual([a.status, a.fim], ['concluido', 12 * MIN]);
  assert.deepEqual(a.trechos, [['v', 11 * MIN, 12 * MIN]]);
  assert.equal(agente(estado, 'velho', 13 * MIN).fim, 0); // já tinha sumido
});

test('R8: SessionEnd de sessão desconhecida não cria nada', () => {
  assert.deepEqual(retrato(montar(ev(1, 'SessionEnd')), 2), { sessoes: [] });
});

test('R9: agente esperando permissão põe a sessão em esperando e depois volta', () => {
  const estado = montar(ev(0, 'UserPromptSubmit'), comeca(1, 'a', 'dados'), ev(2, 'Stop'),
    ev(5, 'PermissionRequest', { agente: 'a', tool: 'Bash' }));
  assert.deepEqual([sessao(estado, 60 * MIN).status, sessao(estado, 60 * MIN).desde], ['esperando', 5]);
  aplicar(estado, ev(9, 'PostToolUse', { agente: 'a', tool: 'Bash' }));
  assert.deepEqual([sessao(estado, 10).status, sessao(estado, 10).desde], ['segundo_plano', 2]);
});

test('pai bloqueado em Agent de primeiro plano espera o filho', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'Base'),
    comeca(2, 'd', 'dados'),
    usa(5, 'd', 'Bash'),
  );
  assert.deepEqual(agente(estado, 'a', 6).trechos, [['w', 0, 2], ['e', 2, 6]]);
  aplicar(estado, para(8, 'd', 'dados'));
  aplicar(estado, lancou(9, 'a', 'dados', 'Base', 'd'));
  assert.deepEqual(agente(estado, 'a', 12).trechos, [['w', 0, 2], ['e', 2, 8], ['w', 8, 12]]);
  assert.equal(agente(estado, 'a', 12).trabalhado, 6);
});

test('pai com filho em segundo plano continua trabalhando', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'Base'),
    comeca(2, 'd', 'dados'),
    lancou(3, 'a', 'dados', 'Base', 'd'),
    usa(4, 'a', 'Bash'),
    usa(5, 'd', 'Bash'),
  );
  assert.deepEqual(agente(estado, 'a', 9).trechos, [['w', 0, 2], ['e', 2, 3], ['w', 3, 9]]);
});

test('evento do próprio pai encerra a espera', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'Base'),
    comeca(2, 'd', 'dados'),
    usa(4, 'a', 'Read'),
    usa(5, 'd', 'Bash'),
  );
  assert.deepEqual(agente(estado, 'a', 6).trechos, [['w', 0, 2], ['e', 2, 4], ['w', 4, 6]]);
});

test('duas chamadas em paralelo: espera até a última', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'X'),
    chama(1, 'a', 'dados', 'Y'),
    comeca(2, 'd1', 'dados'),
    comeca(2, 'd2', 'dados'),
    para(5, 'd1', 'dados'),
    lancou(5, 'a', 'dados', 'X', 'd1'),
    para(9, 'd2', 'dados'),
    lancou(9, 'a', 'dados', 'Y', 'd2'),
  );
  assert.deepEqual(agente(estado, 'a', 11).trechos, [['w', 0, 2], ['e', 2, 9], ['w', 9, 11]]);
});

test('permissão para chamar o agente termina quando o filho começa', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'X'),
    ev(2, 'PermissionRequest', { agente: 'a', tool: 'Agent' }),
    comeca(4, 'd', 'dados'),
  );
  assert.deepEqual(agente(estado, 'a', 6).trechos, [['w', 0, 2], ['v', 2, 4], ['e', 4, 6]]);
  assert.equal(sessao(estado, 6).status, 'trabalhando');
});

test('pai que esperava um filho sumido termina junto com ele', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'Base'),
    comeca(2, 'd', 'dados'),
    usa(5, 'd', 'Bash'),
  );
  const a = agente(estado, 'a', 20 * MIN);
  assert.deepEqual([a.status, a.fim], ['concluido', 5]);
  assert.deepEqual(a.trechos, [['w', 0, 2], ['e', 2, 5]]);
});

const falhou = (t, por, tipo, desc) => ev(t, 'PostToolUseFailure', { agente: por, tool: 'Agent', alvo: { tipo, desc, id: null } });
const interrompe = (t, motivo) => ev(t, 'Interrupt', { motivo });

test('R13: chamada que falhou não pareia com o próximo subagente', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, null, 'dados', 'NEGADA'),
    falhou(2, null, 'dados', 'NEGADA'),
    chama(3, 'a', 'dados', 'REAL'),
    comeca(4, 'd', 'dados'),
  );
  assert.deepEqual([agente(estado, 'd', 5).desc, agente(estado, 'd', 5).pai], ['REAL', 'a']);
  assert.equal(agente(estado, 'a', 5).trechos.at(-1)[0], 'e');
});

test('R13: a falha descarta só uma chamada igual, a mais antiga', () => {
  const estado = montar(
    chama(1, null, 'dados', 'X'),
    chama(2, null, 'dados', 'X'),
    falhou(3, null, 'dados', 'X'),
    comeca(4, 'd1', 'dados'),
    comeca(5, 'd2', 'dados'),
  );
  assert.equal(agente(estado, 'd1', 6).desc, 'X');
  assert.equal(agente(estado, 'd2', 6).desc, null);
});

for (const [nome, fim] of [['Stop', ev(2, 'Stop')], ['StopFailure', ev(2, 'StopFailure')],
  ['Interrupt', interrompe(2, 'stop')], ['UserPromptSubmit', ev(2, 'UserPromptSubmit')]]) {
  test(`R13: ${nome} descarta as chamadas sem par do principal`, () => {
    const estado = montar(chama(1, null, 'dados', 'NEGADA'), fim, comeca(3, 'd', 'dados'));
    assert.equal(agente(estado, 'd', 4).desc, null);
  });
}

test('R13: SubagentStop descarta só as chamadas sem par daquele agente', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'NEGADA'),
    chama(2, null, 'dados', 'REAL'),
    para(3, 'a', 'arquiteto'),
    comeca(4, 'd', 'dados'),
  );
  assert.equal(agente(estado, 'd', 5).desc, 'REAL');
});

test('R13: chamada reservada pelo PostToolUse sobrevive ao fim do turno', () => {
  const estado = montar(
    chama(1, null, 'dados', 'X'),
    lancou(2, null, 'dados', 'X', 'd'),
    ev(3, 'Stop'),
    comeca(4, 'd', 'dados'),
  );
  assert.equal(agente(estado, 'd', 5).desc, 'X');
});

test('R12: permissão negada encerra quem esperava e a sessão sai de esperando', () => {
  const estado = montar(
    ev(0, 'UserPromptSubmit'),
    comeca(1, 'a', 'dados'),
    ev(5, 'PermissionRequest', { agente: 'a', tool: 'Bash' }),
    interrompe(8, 'permission_denied'),
  );
  assert.deepEqual([sessao(estado, 9).status, sessao(estado, 9).desde], ['concluido', 8]);
  const a = agente(estado, 'a', 9);
  assert.deepEqual([a.status, a.fim], ['concluido', 8]);
  assert.deepEqual(a.trechos, [['w', 1, 5], ['v', 5, 8]]);
  for (const evento of [ev(10, 'UserPromptSubmit'), usa(11, null, 'Bash'), ev(12, 'Stop')]) {
    aplicar(estado, evento);
  }
  assert.equal(sessao(estado, 60 * MIN).status, 'ocioso');
});

test('R12: evento novo do agente negado o reabre', () => {
  const estado = montar(
    comeca(0, 'a', 'dados'),
    ev(5, 'PermissionRequest', { agente: 'a', tool: 'Bash' }),
    interrompe(8, 'permission_denied'),
    usa(10, 'a', 'Read'),
  );
  const a = agente(estado, 'a', 12);
  assert.deepEqual([a.status, a.fim], ['trabalhando', null]);
  assert.deepEqual(a.trechos, [['w', 0, 5], ['v', 5, 8], ['p', 8, 10], ['w', 10, 12]]);
});

test('R12: agente negado que para de vez não reabre com evento atrasado', () => {
  const estado = montar(
    comeca(0, 'a', 'dados'),
    ev(5, 'PermissionRequest', { agente: 'a', tool: 'Bash' }),
    interrompe(8, 'permission_denied'),
    para(9, 'a', 'dados'),
    usa(10, 'a', 'Read'),
  );
  assert.equal(agente(estado, 'a', 12).fim, 8);
});

test('R12: outros motivos não mexem em quem espera', () => {
  for (const motivo of ['stop', 'rewind', 'other', null]) {
    const estado = montar(comeca(0, 'a', 'dados'),
      ev(5, 'PermissionRequest', { agente: 'a', tool: 'Bash' }), interrompe(8, motivo));
    assert.equal(agente(estado, 'a', 9).status, 'esperando');
    assert.equal(sessao(estado, 9).status, 'esperando');
  }
});

test('R13: agente encerrado pela permissão negada descarta a chamada negada', () => {
  const estado = montar(
    comeca(0, 'a', 'arquiteto'),
    chama(1, 'a', 'dados', 'NEGADA'),
    ev(2, 'PermissionRequest', { agente: 'a', tool: 'Agent' }),
    interrompe(3, 'permission_denied'),
    chama(4, null, 'dados', 'REAL'),
    comeca(5, 'd', 'dados'),
  );
  assert.equal(agente(estado, 'd', 6).desc, 'REAL');
});

// ---------- trechos do agente principal

const principal = (estado, agora) => sessao(estado, agora).trechos;
const PROMPT = ev(0, 'UserPromptSubmit');
const pedePermissao = (t, extra = {}) => ev(t, 'PermissionRequest', { tool: 'Bash', ...extra });
const terminou = (t, tool, extra = {}) => ev(t, 'PostToolUse', { tool, ...extra });

test('principal: pergunta no fim do turno é espera, turno sem pergunta é parado', () => {
  const estado = montar(PROMPT, ev(5, 'Stop', { pergunta: true }), ev(20, 'UserPromptSubmit'), ev(30, 'Stop'),
    ev(50, 'UserPromptSubmit'));
  assert.deepEqual(principal(estado, 60), [['w', 0, 5], ['v', 5, 20], ['w', 20, 30], ['p', 30, 50], ['w', 50, 60]]);
  assert.equal(sessao(estado, 60).esperou, 15);
});

test('principal: a espera aberta cresce com a hora e dura até 12 h', () => {
  const estado = montar(PROMPT, ev(5, 'Stop', { pergunta: true }));
  assert.deepEqual(principal(estado, 3 * H), [['w', 0, 5], ['v', 5, 3 * H]]);
  assert.equal(sessao(estado, 3 * H).esperou, 3 * H - 5);
  assert.equal(principal(estado, 5 + 12 * H - 1).at(-1)[0], 'v');
  assert.deepEqual(principal(estado, 13 * H), [['w', 0, 5], ['p', 5, 13 * H]]);
  // O que a tela já mostrava como parado continua parado.
  aplicar(estado, ev(13 * H, 'UserPromptSubmit'));
  assert.deepEqual(principal(estado, 13 * H + 9), [['w', 0, 5], ['p', 5, 13 * H], ['w', 13 * H, 13 * H + 9]]);
});

test('principal: só a permissão leva a marca, a pergunta com opções não', () => {
  const estado = montar(PROMPT, pedePermissao(5), terminou(9, 'Bash'), usa(12, null, 'AskUserQuestion'),
    pedePermissao(13, { tool: 'AskUserQuestion' }), terminou(20, 'AskUserQuestion'));
  assert.deepEqual(principal(estado, 25),
    [['w', 0, 5], ['v', 5, 9, true], ['w', 9, 12], ['v', 12, 20], ['w', 20, 25]]);
});

test('principal: espera o subagente em primeiro plano, não o que ficou em segundo', () => {
  const estado = montar(PROMPT, chama(1, null, 'dados', 'Base'), comeca(2, 'd', 'dados'), usa(5, 'd', 'Bash'),
    para(8, 'd', 'dados'), lancou(9, null, 'dados', 'Base', 'd'));
  assert.deepEqual(principal(estado, 12), [['w', 0, 2], ['e', 2, 8], ['w', 8, 12]]);

  const solto = montar(PROMPT, chama(1, null, 'dados', 'Base'), comeca(2, 'd', 'dados'),
    lancou(2, null, 'dados', 'Base', 'd'), usa(5, 'd', 'Bash'));
  assert.deepEqual(principal(solto, 9), [['w', 0, 9]]);
});

test('principal: a permissão do subagente fica na linha dele', () => {
  const estado = montar(PROMPT, chama(1, null, 'dados', 'Base'), comeca(2, 'd', 'dados'), pedePermissao(5, { agente: 'd' }));
  assert.equal(sessao(estado, 9).status, 'esperando');
  assert.deepEqual(principal(estado, 9), [['w', 0, 2], ['e', 2, 9]]);
  assert.equal(sessao(estado, 9).esperou, 0);
  assert.equal(agente(estado, 'd', 9).trechos.at(-1)[0], 'v');
});

test('principal: a permissão para chamar o subagente termina quando ele começa', () => {
  const estado = montar(PROMPT, chama(1, null, 'dados', 'Base'), pedePermissao(2, { tool: 'Agent' }), comeca(6, 'd', 'dados'));
  assert.deepEqual(principal(estado, 9), [['w', 0, 2], ['v', 2, 6, true], ['e', 6, 9]]);
  assert.deepEqual([sessao(estado, 9).status, sessao(estado, 9).desde], ['trabalhando', 6]);
});

test('principal: em segundo plano espera; sem ninguém trabalhando, para no último sinal', () => {
  const estado = montar(PROMPT, comeca(1, 'a', 'dados'), ev(2, 'Stop'), para(8, 'a', 'dados'));
  assert.deepEqual(principal(estado, 9), [['w', 0, 2], ['e', 2, 9]]);
  assert.deepEqual(principal(estado, 20 * MIN), [['w', 0, 2], ['e', 2, 8], ['p', 8, 20 * MIN]]);
  aplicar(estado, ev(30 * MIN, 'UserPromptSubmit'));
  assert.deepEqual(principal(estado, 31 * MIN), [['w', 0, 2], ['e', 2, 8], ['p', 8, 30 * MIN], ['w', 30 * MIN, 31 * MIN]]);
  assert.equal(principal(montar(PROMPT, ev(2, 'Stop', { segundoPlano: true })), H).at(-1)[0], 'e');
});

test('principal calado: parou no último sinal, a menos que a mesma ação termine depois', () => {
  const base = () => montar(PROMPT, usa(5, null, 'Bash'));
  assert.deepEqual(principal(base(), 40 * MIN), [['w', 0, 5], ['p', 5, 40 * MIN]]);
  const demorou = base();
  aplicar(demorou, terminou(40 * MIN, 'Bash'));
  assert.deepEqual(principal(demorou, 41 * MIN), [['w', 0, 41 * MIN]]);
  const retomada = base();
  aplicar(retomada, ev(40 * MIN, 'UserPromptSubmit'));
  assert.deepEqual(principal(retomada, 41 * MIN), [['w', 0, 5], ['p', 5, 40 * MIN], ['w', 40 * MIN, 41 * MIN]]);
});

for (const tipo of ['Interrupt', 'SessionEnd']) {
  test(`principal: ${tipo} termina a espera`, () => {
    const estado = montar(PROMPT, pedePermissao(5), ev(9, tipo));
    assert.deepEqual(principal(estado, 12), [['w', 0, 5], ['v', 5, 9, true], ['p', 9, 12]]);
  });
}

test('principal: SessionEnd de sessão calada não estica o trabalho', () => {
  const estado = montar(PROMPT, usa(5, null, 'Bash'), ev(3 * H, 'SessionEnd'));
  assert.deepEqual(principal(estado, 4 * H), [['w', 0, 5], ['p', 5, 4 * H]]);
});

test('principal relido do histórico: para no último evento e volta com um evento novo', () => {
  const t = 60 * MIN;
  const relido = (...eventos) => {
    const estado = montar(PROMPT, ...eventos);
    encerrarParados(estado, t);
    return estado;
  };
  const trabalhava = relido(usa(5, null, 'Bash'));
  assert.deepEqual(principal(trabalhava, t), [['w', 0, 5], ['p', 5, t]]);
  aplicar(trabalhava, usa(t + 1, null, 'Read'));
  assert.deepEqual(principal(trabalhava, t + 2), [['w', 0, 5], ['p', 5, t + 1], ['w', t + 1, t + 2]]);

  // A resposta chegou: a pergunta seguia aberta com o painel fechado.
  const perguntou = relido(ev(5, 'Stop', { pergunta: true }));
  assert.deepEqual(principal(perguntou, t), [['w', 0, 5], ['p', 5, t]]);
  aplicar(perguntou, ev(t + 1, 'UserPromptSubmit'));
  assert.deepEqual(principal(perguntou, t + 2), [['w', 0, 5], ['v', 5, t + 1], ['w', t + 1, t + 2]]);
});

test('principal: hora que volta não cria trecho negativo', () => {
  const estado = montar(PROMPT, usa(100, null, 'Bash'), pedePermissao(100), terminou(90, 'Bash'), ev(95, 'Stop', { pergunta: true }));
  for (const agora of [80, 200]) {
    const trechos = principal(estado, agora);
    trechos.forEach(([, de, ate], i) => {
      assert.ok(ate >= de, JSON.stringify(trechos));
      if (i) assert.equal(de, trechos[i - 1][2]);
    });
  }
});

test('principal: sessão longa junta os trechos iguais', () => {
  const eventos = Array.from({ length: 3000 }, (_, i) => [usa(i * 2 + 1, null, 'Bash'), terminou(i * 2 + 2, 'Bash')]).flat();
  assert.deepEqual(principal(montar(PROMPT, ...eventos), 6001), [['w', 0, 6001]]);
});

test('feature do agente: a que a chamada diz; senão a de quem chamou; senão a que o principal tratava', () => {
  const estado = montar(
    { ...chama(1, null, 'dados', 'Antes') }, comeca(1, 'x', 'dados'),
    ev(2, 'PreToolUse', { tool: 'Bash', feature: 'f-a' }),
    { ...chama(3, null, 'lider', 'B'), feature: 'f-b' }, comeca(4, 'l', 'lider'),
    chama(5, 'l', 'dados', 'Ler'), comeca(6, 'd', 'dados'),
    ev(7, 'PreToolUse', { tool: 'Bash', feature: 'f-a' }),
    chama(8, null, 'dev', 'Tela'), comeca(9, 'v', 'dev'),
    ev(10, 'PreToolUse', { tool: 'Bash', feature: 'f-b' }),
  );
  const de = (id) => agente(estado, id, 20).feature;
  assert.deepEqual([de('x'), de('l'), de('d'), de('v')], [null, 'f-b', 'f-b', 'f-a']);
  const s = sessao(estado, 20);
  assert.equal(s.feature, 'f-b');
  assert.deepEqual(s.features, [['f-a', 2, 3], ['f-b', 3, 7], ['f-a', 7, 10], ['f-b', 10, 20]]);
});

test('feature: o que um subagente cita vale para ele, não para o principal', () => {
  const estado = montar(chama(1, null, 'dados', 'X'), comeca(2, 'a', 'dados'),
    { ...usa(3, 'a', 'Read'), feature: 'f-a' }, { ...chama(4, 'a', 'dados', 'Y'), feature: 'f-b' });
  assert.equal(agente(estado, 'a', 5).feature, 'f-a');
  assert.deepEqual([sessao(estado, 5).feature, sessao(estado, 5).features], [null, []]);
});
