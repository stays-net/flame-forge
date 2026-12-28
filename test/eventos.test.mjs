import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizar } from '../src/eventos.mjs';

const base = (extra) => ({ hook_event_name: 'PreToolUse', session_id: 's1', ...extra });

test('guarda só metadados', () => {
  const e = normalizar(base({ agent_id: 'a1', agent_type: 'construtor', tool_name: 'Edit',
    tool_input: { file_path: '/home/ana/Meu Projeto/src/tela.js', new_string: 'SEGREDO' } }), 1000);
  assert.deepEqual(e, { t: 1000, tipo: 'PreToolUse', sessao: 's1', agente: 'a1', agenteTipo: 'construtor',
    tool: 'Edit', arquivo: 'tela.js', alvo: null, feature: null, pergunta: false, segundoPlano: false, motivo: null });
});

test('comando do Bash não é guardado', () => {
  const e = normalizar(base({ tool_name: 'Bash', tool_input: { command: 'curl -u user:senha' } }), 1);
  assert.equal(JSON.stringify(e).includes('senha'), false);
});

test('prompt e resultado de tool não são guardados', () => {
  const prompt = normalizar({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'SEGREDO', cwd: '/home/ana' }, 1);
  const post = normalizar(base({ hook_event_name: 'PostToolUse', tool_name: 'Agent',
    tool_input: { subagent_type: 'dados', description: 'Ler base', prompt: 'SEGREDO' },
    tool_response: { agentId: 'a9', content: 'SEGREDO', prompt: 'SEGREDO' } }), 1);
  assert.equal(JSON.stringify([prompt, post]).includes('SEGREDO'), false);
  assert.equal(JSON.stringify([prompt, post]).includes('/home/ana'), false);
  assert.deepEqual(post.alvo, { tipo: 'dados', desc: 'Ler base', id: 'a9' });
});

test('chamada de subagente sem tipo usa general-purpose', () => {
  const e = normalizar(base({ tool_name: 'Task', tool_input: { description: 'Procurar' } }), 1);
  assert.deepEqual(e.alvo, { tipo: 'general-purpose', desc: 'Procurar', id: null });
});

test('pergunta sem guardar o texto', () => {
  const e = normalizar({ hook_event_name: 'Stop', session_id: 's1', last_assistant_message: 'Pronto.\n\nPosso chamar o time?' }, 1);
  assert.equal(e.pergunta, true);
  assert.equal(JSON.stringify(e).includes('Posso'), false);
});

test('só o último parágrafo conta como pergunta', () => {
  const e = normalizar({ hook_event_name: 'Stop', session_id: 's1', last_assistant_message: 'Por quê?\n\nJá resolvi.\n' }, 1);
  assert.equal(e.pergunta, false);
});

test('segundo plano: tarefa que não é monitor', () => {
  const stop = (background_tasks) => normalizar({ hook_event_name: 'Stop', session_id: 's1', background_tasks }, 1).segundoPlano;
  assert.equal(stop([{ type: 'shell', command: 'x' }]), true);
  assert.equal(stop([{ type: 'monitor' }]), false);
  assert.equal(stop([]), false);
  assert.equal(stop(undefined), false);
});

test('caminho do Windows vira nome base', () => {
  assert.equal(normalizar(base({ tool_name: 'Read', tool_input: { file_path: 'C:\\Users\\ana\\a.js' } }), 1).arquivo, 'a.js');
});

test('payload inválido', () => {
  assert.equal(normalizar({}, 1), null);
  assert.equal(normalizar(null, 1), null);
  assert.equal(normalizar({ hook_event_name: 'PreToolUse' }, 1), null);
  assert.equal(normalizar({ hook_event_name: 'Outro', session_id: 's1' }, 1), null);
});

test('R8: eventos novos são aceitos sem guardar texto de erro', () => {
  const payloads = [
    { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'SEGREDO' }, error: 'SEGREDO' },
    { hook_event_name: 'Interrupt', source: 'user', reason: 'stop' },
    { hook_event_name: 'StopFailure', error: 'SEGREDO', error_details: 'SEGREDO', last_assistant_message: 'SEGREDO?' },
    { hook_event_name: 'SessionEnd', reason: 'other' },
  ];
  for (const payload of payloads) {
    const e = normalizar({ session_id: 's1', ...payload }, 1);
    assert.equal(e.tipo, payload.hook_event_name);
    assert.equal(e.pergunta, false);
    assert.equal(JSON.stringify(e).includes('SEGREDO'), false);
  }
});

test('R12: motivo do Interrupt só com os valores documentados', () => {
  const motivo = (hook_event_name, reason) => normalizar({ hook_event_name, session_id: 's1', reason }, 1).motivo;
  for (const valor of ['stop', 'permission_denied', 'rewind', 'other']) {
    assert.equal(motivo('Interrupt', valor), valor);
  }
  assert.equal(motivo('Interrupt', 'SEGREDO'), null);
  assert.equal(motivo('Interrupt', undefined), null);
  assert.equal(motivo('SessionEnd', 'other'), null);
});

test('feature: guarda só o id citado, de um lugar conhecido', () => {
  const feature = (tool_name, tool_input) => {
    const e = normalizar(base({ tool_name, tool_input }), 1);
    assert.equal(JSON.stringify(e).includes('SEGREDO'), false);
    return e.feature;
  };
  assert.equal(feature('Agent', { description: 'Planejar', prompt: 'SEGREDO da feature f-1a2b3c4d, veja' }), 'f-1a2b3c4d');
  assert.equal(feature('Agent', { prompt: 'f-1a2b3c4d e de novo f-1a2b3c4d' }), 'f-1a2b3c4d');
  assert.equal(feature('Agent', { prompt: 'f-1a2b3c4d e f-99999999' }), null);
  assert.equal(feature('Agent', { prompt: 'pdf-1a2b3c4d f-1a2b3c4d5 f-xyz' }), null);
  assert.equal(feature('Agent', { prompt: { a: 1 } }), null);
  assert.equal(feature('Bash', { command: 'node "/a b/bin/forge.mjs" etapa f-1a2b3c4d plano andamento # SEGREDO' }), 'f-1a2b3c4d');
  assert.equal(feature('PowerShell', { command: "node forge.mjs relato f-1a2b3c4d - 'fala da f-99999999'" }), 'f-1a2b3c4d');
  assert.equal(feature('Bash', { command: 'echo f-1a2b3c4d SEGREDO' }), null);
  assert.equal(feature('Write', { file_path: 'C:\\p\\forge\\planos\\f-1a2b3c4d.md', content: 'SEGREDO f-99999999' }), 'f-1a2b3c4d');
  assert.equal(feature('Read', { file_path: '/p/src/tela.js' }), null);
});
