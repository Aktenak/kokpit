const { app, BrowserWindow, Notification, dialog, ipcMain, nativeTheme, shell } = require('electron')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const pty = require('node-pty')
const { fromClaude, fromOpencode, fromKagan, fromInput, agentEnded } = require('./state')
const { toDisk, fromDisk } = require('./layout')
const { git, diff } = require('./git')
const { isNewer } = require('./version')
const { killPty } = require('./kill')

const TOKEN = crypto.randomBytes(24).toString('hex')
const HOOK_EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SessionEnd']
const NOTICE = { waiting: 'Seni bekliyor', done: 'Bitti', error: 'Hata verdi' }

const panes = new Map() // id -> { agent, cwd, pty, status, resumeId, exited, running }
const ocSessions = new Map() // opencode oturum kimliği -> { paneId, isChild }
let win, settingsPath, kaganUrl, opencode
let layout, saveTimer // layout: renderer'ın son bildirdiği düzen
let quitting = false

const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args) }
const isDir = (p) => typeof p === 'string' && path.isAbsolute(p) && !!fs.statSync(p, { throwIfNoEntry: false })?.isDirectory()
// running: kabukta kullanıcının başlattığı bir komut sürüyor. Ajanın işi ise durumundan belli.
const isBusy = (p) => !p.exited && (p.agent === 'shell' ? p.running : p.status.state === 'working' || p.status.state === 'waiting')

function baseEnv() {
  const env = { ...process.env, COLORTERM: 'truecolor' }
  // Kokpit bir Claude Code oturumundan açıldıysa içerideki claude kendini alt oturum sanmasın.
  if (env.CLAUDECODE) for (const k of Object.keys(env)) if (/^CLAUDE(CODE$|_CODE_)/.test(k)) delete env[k]
  return env
}

// Düzen diske yazılır; kokpit yeniden açılınca oturumlar kaldıkları yerden devam eder.
const sessionsFile = () => path.join(app.getPath('userData'), 'sessions.json')

function writeSessions() {
  clearTimeout(saveTimer)
  // Çıkış başladıktan sonra yazılmaz: ölen pty'ler ajanları silmesin.
  if (quitting || !layout) return
  try {
    const data = toDisk(layout, (id) => {
      const p = panes.get(id)
      return p && !p.exited ? { agent: p.agent, cwd: p.cwd, resumeId: p.resumeId } : null
    })
    const tmp = sessionsFile() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(data))
    fs.renameSync(tmp, sessionsFile())
  } catch (e) { console.error('oturum düzeni yazılamadı:', e.message) }
}

function saveSoon() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(writeSessions, 300)
}

function readSessions() {
  try { return fromDisk(JSON.parse(fs.readFileSync(sessionsFile(), 'utf8'))) }
  catch (e) {
    if (e.code === 'ENOENT') return null
    console.error('oturum düzeni okunamadı:', e.message)
    try { fs.renameSync(sessionsFile(), path.join(app.getPath('userData'), 'sessions.bozuk.json')) } catch (e2) { console.error(e2.message) }
    return null
  }
}

function emit(id) {
  const p = panes.get(id)
  if (p) send('pane', id, { agent: p.agent, cwd: p.cwd, status: p.status, exited: p.exited })
}

function setStatus(id, next) {
  const pane = panes.get(id)
  if (!pane || !next || pane.exited) return
  const prev = pane.status
  const changed = prev.state !== next.state
  // Boşa dönünce yalnız son söz kalır; iptal edilen soru ya da iş kalmaz.
  const keep = !changed || (next.state === 'idle' && prev.state === 'done')
  const detail = next.detail ?? (keep ? prev.detail : '')
  pane.status = { ...next, detail }
  if (!changed && prev.detail === detail && prev.reason === next.reason) return
  emit(id)
  if (!changed) return
  // Küçültülmüş pencere bazen hâlâ odakta görünür.
  if (NOTICE[next.state] && (win.isMinimized() || !win.isFocused())) {
    win.flashFrame(true)
    const n = new Notification({ title: path.basename(pane.cwd) || pane.cwd, body: [NOTICE[next.state], detail].filter(Boolean).join('\n') })
    n.on('click', () => { win.show(); win.focus(); send('focus-pane', id) })
    pane.notice = n // tutulmazsa çöp toplayıcı siler, geç tıklama boşa gider
    n.show()
  }
}

const forgetOpencode = (id) => { for (const [sid, o] of ocSessions) if (o.paneId === id) ocSessions.delete(sid) }

// Ajan kapandı, kabuk kaldı.
function endAgent(id) {
  const pane = panes.get(id)
  forgetOpencode(id)
  pane.agent = 'shell'
  pane.resumeId = undefined
  pane.status = { state: 'idle', detail: '' }
  emit(id)
  saveSoon()
}

function onHook(id, hook) {
  const pane = panes.get(id)
  if (!pane || pane.exited) return
  if (agentEnded(hook)) return endAgent(id)
  const resumeId = hook.hook_event_name === 'UserPromptSubmit' ? hook.session_id : pane.resumeId
  if (pane.agent !== 'claude' || pane.resumeId !== resumeId) {
    pane.agent = 'claude'
    pane.resumeId = resumeId
    emit(id)
    saveSoon()
  }
  setStatus(id, fromClaude(hook))
}

function onKagan(id, msg) {
  const pane = panes.get(id)
  if (!pane || pane.exited) return
  if (msg.state === 'exited') return pane.agent === 'kagan' ? endAgent(id) : undefined
  const next = fromKagan(msg)
  if (!next) return
  if (pane.agent !== 'kagan') {
    pane.agent = 'kagan'
    pane.resumeId = undefined
    emit(id)
    saveSoon()
  }
  setStatus(id, next)
}

// Claude Code durumunu bu yerel sunucuya hook ile, Kağan /durum adresine bildirir. Ayar yalnız kokpitin açtığı oturumlara verilir.
function startHookServer() {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.headers['x-kokpit-token'] !== TOKEN) return res.writeHead(403).end()
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      res.writeHead(200).end()
      try { (req.url === '/durum' ? onKagan : onHook)(req.headers['x-kokpit-pane'], JSON.parse(Buffer.concat(chunks))) }
      catch (e) { console.error('hook okunamadı:', e.message) }
    })
  })
  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`
      kaganUrl = base + '/durum'
      const hook = {
        type: 'http', url: base + '/hook', timeout: 2,
        headers: { 'X-Kokpit-Token': '$KOKPIT_TOKEN', 'X-Kokpit-Pane': '$KOKPIT_PANE' },
        allowedEnvVars: ['KOKPIT_TOKEN', 'KOKPIT_PANE'],
      }
      settingsPath = path.join(app.getPath('userData'), 'claude-hooks.json')
      fs.writeFileSync(settingsPath, JSON.stringify({ hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, [{ hooks: [hook] }]])) }))
      resolve()
    })
  })
}

// Tek opencode sunucusu bütün opencode oturumlarına yeter; durum onun olay akışından gelir.
function startOpencode() {
  if (opencode) return opencode
  const self = opencode = new Promise((resolve, reject) => {
    // --stdio: kokpit kapanınca (çökse bile) stdin kapanır, sunucu da kendini kapatır.
    const child = spawn('cmd.exe', ['/d', '/c', 'opencode serve --stdio --hostname 127.0.0.1 --port 0'], { env: { ...baseEnv(), OPENCODE_PASSWORD: TOKEN }, windowsHide: true })
    let out = ''
    const fail = (why) => { if (opencode === self) opencode = null; reject(new Error(`opencode sunucusu ${why}. ${out.trim().slice(-300)}`)) }
    // Adres hiç gelmezse açılış ve geri yükleme sonsuza dek beklemesin.
    const timer = setTimeout(() => { fail('20 saniyede yanıt vermedi'); child.stdin.end(); child.kill() }, 20000)
    const onData = (d) => {
      out += d
      const url = out.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (url) { clearTimeout(timer); listenOpencode(url); resolve(url) }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', (d) => { out += d })
    child.on('exit', () => { clearTimeout(timer); fail('açılamadı') })
  })
  return opencode
}

let listening
async function listenOpencode(url) {
  if (listening === url) return
  listening = url
  const headers = { authorization: 'Basic ' + Buffer.from(`opencode:${TOKEN}`).toString('base64') }
  while (opencode && listening === url) {
    try {
      const res = await fetch(url + '/api/event', { headers })
      const decoder = new TextDecoder()
      let buf = ''
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true })
        const parts = buf.split('\n\n')
        buf = parts.pop()
        for (const part of parts) if (part.startsWith('data:')) onOpencodeEvent(JSON.parse(part.slice(5)))
      }
    } catch (e) { console.error('opencode olay akışı koptu:', e.message) }
    await new Promise((r) => setTimeout(r, 1000))
  }
}

function onOpencodeEvent({ type, data }) {
  if (type === 'session.created' && ocSessions.has(data.parentID))
    ocSessions.set(data.sessionID, { paneId: ocSessions.get(data.parentID).paneId, isChild: true })
  // shortcut: opencode içinde /new ile açılan oturum izlenmez, gerekirse yeni panel açılır.
  const owner = ocSessions.get(data?.sessionID)
  if (owner) setStatus(owner.paneId, fromOpencode(type, owner.isChild))
}

// Her panel bir pwsh'tir; bu betik kullanıcının profilinden sonra çalışır.
const initScript = (run) => `
Remove-Item Alias:claude -Force -ErrorAction Ignore
function claude {
  $c = @(Get-Command claude.exe, claude.cmd -CommandType Application -ErrorAction Ignore)[0].Source
  if (-not $c) { Write-Host 'Claude Code bulunamadı. Kurulum: https://claude.com/claude-code' -ForegroundColor Red; return }
  # npm'in claude.cmd'si yerine asıl exe: cmd, istemdeki & ve % gibi karakterleri bozar.
  $exe = Join-Path (Split-Path $c) 'node_modules/@anthropic-ai/claude-code/bin/claude.exe'
  if ($c -like '*.cmd' -and (Test-Path $exe)) { $c = $exe }
  & $c --settings $env:KOKPIT_SETTINGS @args
}
function kagan {
  # Kurulumda PATH kutusu işaretlenmediyse ya da Kokpit kurulumdan önce açıldıysa komut PATH'te olmaz.
  $k = @(Get-Command kagan.exe, "$env:LOCALAPPDATA\\Programs\\Aktenak Kagan\\kagan.exe" -CommandType Application -ErrorAction Ignore)[0].Source
  if (-not $k) { Write-Host 'Kağan bulunamadı. Kurulum: https://aktenak.tech/projeler/kagan/' -ForegroundColor Red; return }
  & $k @args
}
if ($function:PSConsoleHostReadLine) {
  $global:KokpitReadLine = $function:PSConsoleHostReadLine
  function global:PSConsoleHostReadLine {
    $line = & $global:KokpitReadLine
    if ("$line".Trim()) { [Console]::Write("$([char]27)]133;C$([char]7)") }
    $line
  }
}
$global:KokpitPrompt = $function:prompt
function global:prompt {
  $ok = $?
  $code = $global:LASTEXITCODE
  $e = [char]27; $bel = [char]7
  $osc = "$e]133;D;$([int](-not $ok))$bel$e]133;A$bel"
  if ($PWD.Provider.Name -eq 'FileSystem') { $osc += "$e]9;9;$($PWD.ProviderPath)$bel" }
  $global:LASTEXITCODE = $code
  if (-not $ok) { Write-Error 'kokpit' -ErrorAction Ignore }
  $text = & $global:KokpitPrompt
  $global:LASTEXITCODE = $code
  $osc + ($text -join '')
}
${run}
`

// Pencereye ne yazılacağını ve ajana özel ortamı hazırlar.
async function command(agent, id, resumeId) {
  if (!['claude', 'opencode', 'kagan', 'shell'].includes(agent)) throw new Error('Bilinmeyen ajan: ' + agent)
  // resumeId betiğe gömülüyor; yalnız güvenli karakterler.
  if (resumeId && !/^[A-Za-z0-9_-]+$/.test(resumeId)) throw new Error('Geçersiz oturum kimliği')
  if (agent === 'claude') return { resumeId, run: resumeId ? `claude --resume ${resumeId}` : 'claude', env: {} }
  // shortcut: Kağan'ın sohbeti geri gelmez, panel yeni sohbetle açılır; Kağan oturum sürdürmeyi destekleyince ekle.
  if (agent === 'kagan') return { run: 'kagan', env: {} }
  if (agent === 'shell') return { run: '', env: {} }
  const url = await startOpencode()
  const sessionID = resumeId ?? 'ses_' + id.replaceAll('-', '')
  ocSessions.set(sessionID, { paneId: id, isChild: false })
  // Get-Command: cmd'den farklı olarak çalışma klasöründeki bir "opencode.cmd"yi çalıştırmaz.
  const run = `& @(Get-Command opencode.cmd, opencode.exe -CommandType Application -ErrorAction Ignore)[0].Source --server ${url} --session ${sessionID}`
  return { resumeId: sessionID, run, env: { OPENCODE_PASSWORD: TOKEN } }
}

function spawnShell(id, { cwd, cols, rows, run = '', env = {} }) {
  const encoded = Buffer.from(initScript(run), 'utf16le').toString('base64')
  const proc = pty.spawn('pwsh.exe', ['-NoLogo', '-NoExit', '-EncodedCommand', encoded], {
    // Windows'un kendi conhost.exe'si opencode kapanırken çöküp (0xc0000094) kabuğu da götürüyor; node-pty ile gelen OpenConsole çökmüyor.
    useConptyDll: true,
    name: 'xterm-256color', cwd, cols, rows,
    env: { ...baseEnv(), KOKPIT_TOKEN: TOKEN, KOKPIT_PANE: id, KOKPIT_SETTINGS: settingsPath, KOKPIT_DURUM: kaganUrl, ...env },
  })
  proc.onData((d) => send('data', id, d))
  proc.onExit(() => {
    proc.exited = true
    const pane = panes.get(id)
    if (!pane) return
    pane.exited = true
    pane.status = { state: 'idle', detail: '' }
    emit(id)
    saveSoon()
  })
  return proc
}

ipcMain.handle('open', async (_e, { agent, cwd = app.getPath('home'), resumeId, cols, rows }) => {
  if (!isDir(cwd)) throw new Error('Klasör bulunamadı: ' + cwd)
  const id = crypto.randomUUID()
  const cmd = await command(agent, id, resumeId)
  let proc
  try {
    proc = spawnShell(id, { cwd, cols, rows, ...cmd })
  } catch (e) {
    forgetOpencode(id)
    throw new Error('PowerShell 7 (pwsh) başlatılamadı: ' + e.message)
  }
  panes.set(id, { agent, cwd, pty: proc, status: { state: 'idle', detail: '' }, resumeId: cmd.resumeId, exited: false })
  // Yanıttan sonra gitsin ki renderer id'yi tanısın.
  setImmediate(emit, id)
  saveSoon()
  return { id, cwd }
})

ipcMain.on('input', (_e, id, data) => {
  const pane = panes.get(id)
  if (!pane || pane.exited) return
  pane.pty.write(data)
  setStatus(id, fromInput(pane.agent, pane.status, data))
})

ipcMain.on('seen', (_e, id) => {
  const s = panes.get(id)?.status.state
  if (s === 'done' || s === 'error') setStatus(id, { state: 'idle' })
})

ipcMain.on('resize', (_e, id, cols, rows) => {
  const pane = panes.get(id)
  if (pane && !pane.exited && cols > 1 && rows > 1) pane.pty.resize(cols, rows)
})

// Terminal çıktısından gelir, yani güvenilmez: her değer burada denetlenir.
ipcMain.on('osc', (_e, id, kind, value) => {
  const pane = panes.get(id)
  if (!pane || pane.exited) return
  if (kind === 'cwd' && value !== pane.cwd && isDir(value)) {
    pane.cwd = value
    emit(id)
    saveSoon()
  } else if (kind === 'notify' && pane.agent === 'shell') {
    setStatus(id, { state: 'done', detail: String(value).slice(0, 200) })
  } else if (kind === 'run') {
    pane.running = true
  } else if (kind === 'prompt') {
    // İstem geri geldiyse ajan kapanmıştır; çökünce SessionEnd gelmez, bunu yalnız buradan anlarız.
    pane.running = false
    if (pane.agent !== 'shell') endAgent(id)
  }
})

const confirmStop = (message) => dialog.showMessageBoxSync(win, {
  type: 'warning', message, detail: 'Yarım kalan iş durur.', buttons: ['Kapat', 'Vazgeç'], defaultId: 1, cancelId: 1, noLink: true,
}) === 0

function closePanes(ids) {
  const open = ids.filter((id) => panes.has(id))
  const busy = open.map((id) => panes.get(id)).filter(isBusy)
  if (busy.length) {
    const who = busy.length === 1 ? `${path.basename(busy[0].cwd) || busy[0].cwd} hâlâ çalışıyor` : `${busy.length} oturum hâlâ çalışıyor`
    if (!confirmStop(`${who}. Kapatılsın mı?`)) return false
  }
  for (const id of open) {
    const pane = panes.get(id)
    panes.delete(id)
    forgetOpencode(id)
    if (!pane.exited) killPty(pane.pty)
  }
  saveSoon()
  return true
}

ipcMain.handle('close', (_e, id) => closePanes([id]))
ipcMain.handle('close-many', (_e, ids) => closePanes(ids))
ipcMain.handle('saved', readSessions)
ipcMain.on('save-layout', (_e, next) => { layout = next; saveSoon() })
ipcMain.handle('git', (_e, cwd) => isDir(cwd) ? git(cwd) : null)
ipcMain.handle('diff', (_e, cwd) => {
  if (!isDir(cwd)) throw new Error('Klasör bulunamadı: ' + cwd)
  return diff(cwd)
})

// Yeni sürüm varsa numarası. İnternet yoksa sessiz kalır.
ipcMain.handle('update', async () => {
  try {
    const res = await fetch('https://api.github.com/repos/Aktenak/kokpit/releases/latest', { headers: { 'User-Agent': 'Kokpit' }, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error('GitHub ' + res.status)
    const { tag_name: tag } = await res.json()
    return isNewer(tag, app.getVersion()) ? tag.replace('v', '') : null
  } catch (e) {
    console.error('yeni sürüme bakılamadı:', e.message)
    return null
  }
})

ipcMain.on('open-link', (_e, url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url) })

ipcMain.handle('pick-folder', async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory'] })).filePaths[0])

function createWindow() {
  nativeTheme.themeSource = 'dark'
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 760, minHeight: 480, title: 'Kokpit', show: false,
    backgroundColor: '#0c1124',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#eef0fa', height: 42 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), additionalArguments: ['--win-build=' + os.release().split('.')[2]] },
  })
  win.once('ready-to-show', () => win.show())
  win.setMenu(null)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('focus', () => win.flashFrame(false))
  win.on('close', (e) => {
    const busy = [...panes.values()].filter(isBusy).length
    if (busy && !confirmStop(`${busy} oturum hâlâ çalışıyor. Kokpit kapatılsın mı?`)) return e.preventDefault()
    writeSessions()
    quitting = true
  })
  win.loadFile(path.join(__dirname, 'index.html'))
}

// package.json'daki appId ile aynı olmalı, yoksa bildirim çıkmaz. Geliştirmede ayrı kimlik: Electron kendi kısayolunu ekleyip adı ezer.
app.setAppUserModelId(app.isPackaged ? 'tech.aktenak.kokpit' : 'tech.aktenak.kokpit.dev')
// İki pencere aynı sessions.json'u ezer; ikinci açılış var olan pencereyi öne getirir.
if (!app.requestSingleInstanceLock()) app.exit()
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
app.whenReady().then(startHookServer).then(createWindow).catch((e) => { dialog.showErrorBox('Kokpit açılamadı', e.message); app.quit() })
app.on('window-all-closed', async () => {
  // Terminaller bitmeden çıkılırsa node-pty kapanışta çöküyor.
  const kills = [...panes.values()].filter((p) => !p.exited).map((p) => killPty(p.pty))
  await Promise.race([Promise.all(kills), new Promise((done) => setTimeout(done, 10000))])
  app.quit()
})
