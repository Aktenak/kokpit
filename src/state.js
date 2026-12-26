// Oturum durumu: idle | working | waiting | done | error | exited
// reason: waiting iken 'izin' ya da 'soru'. detail: ajanın o an yaptığı iş, sorusu ya da son sözü.

const ASKING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])

const firstLine = (s) => String(s ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 200)

function describe({ tool_name, tool_input: i = {} }) {
  if (i.questions?.length) return firstLine(i.questions[0].question)
  const file = i.file_path ?? i.notebook_path
  const target = file ? file.split(/[\\/]/).pop() : i.description ?? i.command ?? i.pattern ?? i.url ?? i.query
  return firstLine(target ? `${tool_name}: ${target}` : tool_name)
}

function fromClaude(hook) {
  const asking = ASKING_TOOLS.has(hook.tool_name)
  switch (hook.hook_event_name) {
    case 'PermissionRequest':
      return { state: 'waiting', reason: asking ? 'soru' : 'izin', detail: describe(hook) }
    case 'Notification':
      if (hook.notification_type === 'permission_prompt') return { state: 'waiting', reason: 'izin' }
      if (hook.notification_type === 'elicitation_dialog') return { state: 'waiting', reason: 'soru' }
      return null
  }
  // Alt ajanın araçları ana oturumun durumunu değiştirmez; yalnız izin isteği (yukarıda) değiştirir.
  if (hook.agent_id) return null
  switch (hook.hook_event_name) {
    // shortcut: paralel araçlar izin beklerken durumu kısa süre "çalışıyor" yapabilir; permission_prompt ~6 sn'de düzeltir.
    case 'PreToolUse':
      return asking ? { state: 'waiting', reason: 'soru', detail: describe(hook) } : { state: 'working', detail: describe(hook) }
    case 'UserPromptSubmit':
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return { state: 'working' }
    case 'Stop':
      return { state: 'done', detail: firstLine(hook.last_assistant_message) }
    case 'StopFailure':
      return { state: 'error', detail: firstLine(hook.error_details ?? hook.error) }
    case 'SessionEnd':
      return { state: 'idle' }
  }
  return null
}

// /clear ve /resume claude'u kapatmaz; diğer SessionEnd'lerde panel kabuğa döner.
const agentEnded = (hook) => hook.hook_event_name === 'SessionEnd' && hook.reason !== 'clear' && hook.reason !== 'resume'

const OPENCODE = {
  'session.execution.started': { state: 'working' },
  'session.execution.succeeded': { state: 'done' },
  'session.execution.failed': { state: 'error' },
  'session.execution.interrupted': { state: 'idle' },
  'permission.asked': { state: 'waiting', reason: 'izin' },
  'permission.replied': { state: 'working' },
  'form.created': { state: 'waiting', reason: 'soru' },
  'form.replied': { state: 'working' },
  'form.cancelled': { state: 'working' },
}

// isChild: olay alt oturumdan geldi; onun başlaması ya da bitmesi ana oturumu bitirmez.
function fromOpencode(type, isChild) {
  if (isChild && type.startsWith('session.')) return null
  return OPENCODE[type] ?? null
}

// Kağan durumunu kendisi bildirir; gelen değer yine de denetlenir.
const KAGAN_STATES = new Set(['working', 'waiting', 'done', 'error', 'idle'])

function fromKagan({ state, reason, detail }) {
  if (!KAGAN_STATES.has(state)) return null
  return { state, reason: state === 'waiting' && reason === 'izin' ? 'izin' : undefined, detail: firstLine(detail) }
}

// Claude Code izin verildiğini ya da Esc'yi bildirmiyor, bunu tuşlardan anlıyoruz.
function fromInput(agent, current, data) {
  if (current.state === 'done' || current.state === 'error') return { state: 'idle' }
  if (agent !== 'claude') return null
  if ((data === '\x1b' || data === '\x03') && (current.state === 'working' || current.state === 'waiting')) return { state: 'idle' }
  if (current.state === 'waiting' && current.reason === 'izin' && /^(\r|[1-9])$/.test(data)) return { state: 'working' }
  return null
}

module.exports = { fromClaude, fromOpencode, fromKagan, fromInput, agentEnded }
