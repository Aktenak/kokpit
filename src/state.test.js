const test = require('node:test')
const assert = require('node:assert/strict')
const { fromClaude, fromOpencode, fromKagan, fromInput, agentEnded } = require('./state')

const hook = (hook_event_name, extra) => fromClaude({ hook_event_name, ...extra })?.state

test('claude: bir turun akışı', () => {
  assert.equal(hook('UserPromptSubmit'), 'working')
  assert.equal(hook('PreToolUse', { tool_name: 'Bash' }), 'working')
  assert.equal(hook('PermissionRequest', { tool_name: 'Bash' }), 'waiting')
  assert.equal(hook('PreToolUse', { tool_name: 'AskUserQuestion' }), 'waiting')
  assert.equal(hook('Stop'), 'done')
  assert.equal(hook('StopFailure'), 'error')
  assert.equal(hook('Notification', { notification_type: 'idle_prompt' }), undefined)
})

test('claude: ayrıntı satırı', () => {
  const detail = (e, x) => fromClaude({ hook_event_name: e, ...x }).detail
  assert.equal(detail('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'C:\\a\\b.js' } }), 'Edit: b.js')
  assert.equal(detail('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test\nls' } }), 'Bash: npm test')
  assert.equal(detail('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Çay mı?' }] } }), 'Çay mı?')
  assert.equal(detail('Stop', { last_assistant_message: '\n\nTamam.\nBitti' }), 'Tamam.')
  assert.equal(detail('Stop', {}), undefined)
})

test('claude: alt ajan yalnız izin isterken durumu değiştirir', () => {
  assert.equal(hook('PostToolUse', { agent_id: 'a' }), undefined)
  assert.equal(hook('PermissionRequest', { agent_id: 'a', tool_name: 'Bash' }), 'waiting')
})

test('opencode: alt oturum bitince ana oturum bitmiş sayılmaz', () => {
  assert.equal(fromOpencode('session.execution.succeeded', false).state, 'done')
  assert.equal(fromOpencode('session.execution.succeeded', true), null)
  assert.equal(fromOpencode('permission.asked', true).state, 'waiting')
  assert.equal(fromOpencode('bilinmeyen', false), null)
})

test('kagan: yalnız bilinen durumlar geçer', () => {
  assert.deepEqual(fromKagan({ state: 'waiting', reason: 'izin', detail: "Web'de arasın mı?" }), { state: 'waiting', reason: 'izin', detail: "Web'de arasın mı?" })
  assert.equal(fromKagan({ state: 'done', reason: 'izin' }).reason, undefined)
  assert.equal(fromKagan({ state: 'exited' }), null)
  assert.equal(fromKagan({}), null)
})

test('tuşlar: izin onayı, Esc ve görüldü', () => {
  const izin = { state: 'waiting', reason: 'izin' }
  assert.equal(fromInput('claude', izin, '\r').state, 'working')
  assert.equal(fromInput('claude', izin, '\x1b[A'), null)
  assert.equal(fromInput('claude', { state: 'waiting', reason: 'soru' }, '1'), null)
  assert.equal(fromInput('claude', { state: 'working' }, '\x1b').state, 'idle')
  assert.equal(fromInput('opencode', { state: 'done' }, 'a').state, 'idle')
})

test('claude: kabuğa dönüş yalnız gerçek çıkışta', () => {
  const end = (reason) => agentEnded({ hook_event_name: 'SessionEnd', reason })
  assert.ok(end('prompt_input_exit'))
  assert.ok(!end('clear'))
  assert.ok(!end('resume'))
  assert.ok(!agentEnded({ hook_event_name: 'Stop' }))
})
