// Payload de hook -> evento só com metadados. Nenhum conteúdo sai daqui.
import path from 'node:path';

const CONHECIDOS = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
  'PermissionRequest', 'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'Interrupt',
  'SessionEnd']);
const CHAMADAS = new Set(['Agent', 'Task']);
const MOTIVOS = new Set(['stop', 'permission_denied', 'rewind', 'other']);

export function normalizar(payload, agora) {
  if (!payload?.session_id || !CONHECIDOS.has(payload.hook_event_name)) return null;
  const { hook_event_name: tipo, tool_name: tool = null, tool_input: entrada } = payload;
  const caminho = entrada?.file_path ?? entrada?.notebook_path;
  return {
    t: agora,
    tipo,
    sessao: payload.session_id,
    agente: payload.agent_id ?? null,
    agenteTipo: payload.agent_type ?? null,
    tool,
    // win32 entende os dois separadores, em qualquer sistema
    arquivo: typeof caminho === 'string' ? path.win32.basename(caminho) : null,
    alvo: CHAMADAS.has(tool) ? alvo(payload) : null,
    pergunta: tipo === 'Stop' && terminaPerguntando(payload.last_assistant_message),
    segundoPlano: tipo === 'Stop' && temSegundoPlano(payload.background_tasks),
    motivo: tipo === 'Interrupt' && MOTIVOS.has(payload.reason) ? payload.reason : null,
  };
}

function alvo({ tool_input: entrada, tool_response: resposta }) {
  return {
    tipo: entrada?.subagent_type ?? 'general-purpose',
    desc: entrada?.description ?? null,
    id: resposta?.agentId ?? null,
  };
}

function terminaPerguntando(texto) {
  if (typeof texto !== 'string') return false;
  return texto.trim().split(/\n\s*\n/).at(-1).includes('?');
}

function temSegundoPlano(tarefas) {
  return Array.isArray(tarefas) && tarefas.some((tarefa) => tarefa?.type !== 'monitor');
}
