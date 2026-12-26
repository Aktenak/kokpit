const $ = (id) => document.getElementById(id)
const AGENT = { claude: 'Claude Code', opencode: 'opencode', kagan: 'Kağan', shell: 'Terminal' }
// Zemin saydam: arkadaki buzlu camı .pane çizer.
const theme = {
  background: '#0c112400', foreground: '#e6e9f7', cursor: '#ffb07a', cursorAccent: '#0c1124', selectionBackground: '#5a6bb080',
  black: '#1c2340', red: '#ff8f8f', green: '#96dcb2', yellow: '#ffcb8a', blue: '#93b8ff', magenta: '#d5a8f0', cyan: '#86d6e4', white: '#d5daee',
  brightBlack: '#8a94b8', brightRed: '#ffaeab', brightGreen: '#b6efcb', brightYellow: '#ffdfae', brightBlue: '#b4d0ff', brightMagenta: '#e8c6fb', brightCyan: '#aeeaf3', brightWhite: '#ffffff',
}

const panes = new Map() // id -> { id, el, term, fit, search, webgl, agent, cwd, status, exited, title, marks, row }
const workspaces = [] // { name, custom, root, active, el }
let current = null
let zoomed = false
let restoring = false
let fontSize = Number(localStorage.getItem('fontSize')) || 14

// Panel kurulmadan gelen ilk çıktı ve durum kaybolmasın.
const early = new Map()
const earlyInfo = new Map()
const closed = new Set()

const clone = (template) => $(template).content.firstElementChild.cloneNode(true)
const make = (tag, props) => Object.assign(document.createElement(tag), props)
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text }
const baseName = (p) => p.split(/[\\/]/).filter(Boolean).pop() ?? p
const shortPath = (p) => p.replace(/^[a-z]:\\Users\\[^\\]+(?=\\|$)/i, '~')
const errorText = (e) => e.message.replace(/^.*?Error: /, '')
const activePane = () => panes.get(current?.active)
const wsOf = (id) => workspaces.find((w) => Layout.ids(w.root).includes(id))

// ---- kayıt ----
function save() {
  if (restoring) return
  nameWorkspaces()
  kokpit.saveLayout({
    active: Math.max(0, workspaces.indexOf(current)),
    workspaces: workspaces.map(({ name, custom, active, root }) => ({ name, custom, active, root })),
  })
}

// ---- panel ----
function createPane(id, agent, cwd) {
  const el = clone('pane')
  el.hidden = true
  const term = new Terminal({
    theme, fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize, lineHeight: 1.15, scrollback: 5000, cols: 100, rows: 30,
    allowProposedApi: true, // registerDecoration için
    allowTransparency: true,
    windowsPty: { backend: 'conpty', buildNumber: kokpit.winBuild },
  })
  const fit = new FitAddon.FitAddon()
  const search = new SearchAddon.SearchAddon()
  term.loadAddon(fit)
  term.loadAddon(search)
  term.loadAddon(new WebLinksAddon.WebLinksAddon((e, url) => { if (e.ctrlKey) kokpit.openLink(url) }))
  const p = { id, el, term, fit, search, webgl: null, opened: false, agent, cwd, status: { state: 'idle' }, exited: false, title: '', marks: [], row: null }
  panes.set(id, p)
  $('stage').append(el)

  term.onData((d) => kokpit.input(id, d))
  term.onResize(({ cols, rows }) => kokpit.resize(id, cols, rows))
  term.onTitleChange((t) => {
    // Baştaki dönen simgeler atılır; ConPTY'nin yazdığı exe yolu başlık sayılmaz.
    const title = /\.exe\s*$/i.test(t) ? '' : t.replace(/^[^\p{L}\p{N}]+/u, '').trim()
    if (title === p.title) return
    p.title = title
    paintPane(p)
    updateSide()
  })
  term.attachCustomKeyEventHandler((e) => termKey(e, p))
  registerOsc(p)

  el.addEventListener('mousedown', (e) => {
    if (e.target.closest('.bar button')) e.preventDefault() // odak terminalde kalsın
    if (current?.active !== id) focusPane(id); else seen(p)
  })
  el.addEventListener('keydown', () => seen(p), true)
  el.addEventListener('paste', () => seen(p), true)
  const bar = el.querySelector('.bar')
  bar.onclick = () => term.focus()
  makeDraggable(bar, () => ({ pane: id }))
  el.querySelector('.right').onclick = () => { focusPane(id); splitPane('row') }
  el.querySelector('.down').onclick = () => { focusPane(id); splitPane('col') }
  el.querySelector('.expand').onclick = () => toggleZoom(id)
  el.querySelector('.close').onclick = () => closePane(id)
  sizes.observe(el.querySelector('.screen'))

  paintPane(p)
  early.get(id)?.forEach((d) => term.write(d))
  early.delete(id)
  if (earlyInfo.has(id)) applyInfo(id, earlyInfo.get(id))
  earlyInfo.delete(id)
  return p
}

function destroyPane(id) {
  const p = panes.get(id)
  if (!p) return
  closed.add(id)
  panes.delete(id)
  sizes.unobserve(p.el.querySelector('.screen'))
  p.term.dispose()
  p.el.remove()
  p.row?.remove()
}

function seen(p) {
  if (document.hasFocus() && (p.status.state === 'done' || p.status.state === 'error')) kokpit.seen(p.id)
}

function setIcon(svg, state) {
  svg.dataset.state = state
  svg.firstElementChild.setAttribute('href', '#s-' + state)
}

const agentTitle = (p) => p.title || AGENT[p.agent] || p.agent

function paintPane(p) {
  const title = p.agent === 'shell' ? baseName(p.cwd) : agentTitle(p)
  p.el.dataset.state = p.status.state
  setIcon(p.el.querySelector('.bar .state'), p.status.state)
  setText(p.el.querySelector('.bar .title'), title)
  setText(p.el.querySelector('.sub'), shortPath(p.cwd))
  p.el.querySelector('.bar').title = p.cwd
  p.el.setAttribute('aria-label', title)
}

function applyInfo(id, { agent, cwd, status, exited }) {
  const p = panes.get(id)
  if (!p) { if (!closed.has(id)) earlyInfo.set(id, { agent, cwd, status, exited }); return }
  const moved = cwd && cwd !== p.cwd
  const finished = status?.state === 'done' && p.status.state !== 'done'
  if (agent && agent !== p.agent) { p.agent = agent; p.title = '' }
  if (cwd) p.cwd = cwd
  if (status) p.status = status
  if (exited && !p.exited) p.term.write('\r\n\x1b[2mOturum kapandı. Paneli kapatabilirsin.\x1b[0m\r\n')
  p.exited = !!exited
  paintPane(p)
  updateSide()
  if (moved || finished) refreshGit()
}

// Yalnız görünen paneller GPU bağlamı tutar; bağlam sayısı sınırlı.
function syncWebgl(p) {
  if (p.el.hidden) {
    if (p.webgl) p.webgl.dispose()
    p.webgl = null
  } else if (p.webgl === null) {
    try {
      const webgl = new WebglAddon.WebglAddon()
      webgl.onContextLoss(() => { webgl.dispose(); p.webgl = false }) // tekrar gizlenene kadar DOM çizimi
      p.term.loadAddon(webgl)
      p.webgl = webgl
    } catch (e) {
      p.webgl = false
      console.warn('GPU çizimi yok:', e.message)
    }
  }
}

const toFit = new Set()
function scheduleFit(p) {
  if (!toFit.size) {
    requestAnimationFrame(() => {
      for (const q of toFit) if (panes.has(q.id) && q.opened && !q.el.hidden) q.fit.fit()
      toFit.clear()
    })
  }
  toFit.add(p)
}
const sizes = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const p = [...panes.values()].find((q) => q.el.contains(target))
    if (p) scheduleFit(p)
  }
})

// ---- sahne ----
const place = (el, x, y, w, h) => Object.assign(el.style, { left: x, top: y, width: w, height: h })
const pct = (n) => n * 100 + '%'

function placeDivider(el, d) {
  const at = d.node.ratio
  if (d.dir === 'row') place(el, `calc(${pct(d.x + d.w * at)} - 4px)`, pct(d.y), '9px', pct(d.h))
  else place(el, pct(d.x), `calc(${pct(d.y + d.h * at)} - 4px)`, pct(d.w), '9px')
  el.setAttribute('aria-valuenow', Math.round(at * 100))
}

function renderStage() {
  const rects = current ? Layout.rects(current.root) : { panes: [], dividers: [] }
  const solo = zoomed && current ? current.active : null
  const boxes = new Map(rects.panes.map((r) => [r.id, r]))
  for (const [id, p] of panes) {
    const r = boxes.get(id)
    p.el.hidden = !r || (solo !== null && id !== solo)
    p.el.classList.toggle('active', id === current?.active)
    if (!p.el.hidden) {
      // Camların arasında manzaranın göründüğü boşluk kalır.
      const box = id === solo ? { x: 0, y: 0, w: 1, h: 1 } : r
      place(p.el, `calc(${pct(box.x)} + 4px)`, `calc(${pct(box.y)} + 4px)`, `calc(${pct(box.w)} - 8px)`, `calc(${pct(box.h)} - 8px)`)
      if (!p.opened) { p.term.open(p.el.querySelector('.screen')); p.opened = true }
      scheduleFit(p)
    }
    syncWebgl(p)
  }
  const old = [...$('stage').querySelectorAll('.divider')]
  // Sürüklenen ya da odaktaki ayırıcı yeniden yaratılırsa yakalama/odak düşer.
  const same = !solo && old.length === rects.dividers.length && old.every((el, i) => el.node === rects.dividers[i].node)
  if (same) return old.forEach((el, i) => placeDivider(el, rects.dividers[i]))
  old.forEach((el) => el.remove())
  if (!solo) rects.dividers.forEach((d) => $('stage').append(divider(d)))
}

function divider(d) {
  const el = make('div', { className: 'divider', tabIndex: 0, node: d.node })
  el.dataset.dir = d.dir
  el.setAttribute('role', 'separator')
  el.setAttribute('aria-orientation', d.dir === 'row' ? 'vertical' : 'horizontal')
  el.setAttribute('aria-label', 'Panel boyutu')
  el.setAttribute('aria-valuemin', 10)
  el.setAttribute('aria-valuemax', 90)
  placeDivider(el, d)
  const set = (ratio) => { d.node.ratio = Math.min(.9, Math.max(.1, ratio)); renderStage() }
  el.onpointerdown = (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    el.classList.add('dragging')
  }
  el.onpointermove = (e) => {
    if (!el.hasPointerCapture(e.pointerId)) return
    const s = $('stage').getBoundingClientRect()
    set(d.dir === 'row' ? ((e.clientX - s.left) / s.width - d.x) / d.w : ((e.clientY - s.top) / s.height - d.y) / d.h)
  }
  el.onlostpointercapture = () => { el.classList.remove('dragging'); save() }
  el.ondblclick = () => { set(.5); save() }
  el.onkeydown = (e) => {
    const step = (d.dir === 'row' ? { ArrowLeft: -.02, ArrowRight: .02 } : { ArrowUp: -.02, ArrowDown: .02 })[e.key]
    if (!step) return
    e.preventDefault()
    set(d.node.ratio + step)
    save()
  }
  return el
}

// ---- sürükleyip bölme ----
let drag = null // { ws } bütün sekme ya da { pane } tek panel

function makeDraggable(el, what) {
  el.draggable = true
  el.addEventListener('dragstart', (e) => {
    e.stopPropagation() // içteki panel satırı, dıştaki sekmeyi sürüklemesin
    drag = what()
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', '')
    document.body.classList.add('dragging')
  })
  el.addEventListener('dragend', () => {
    drag = null
    showDrop(null)
    document.body.classList.remove('dragging')
    $('side').classList.remove('drop')
    save()
  })
}

// İmlecin en yakın olduğu kenar; bırakılamıyorsa null.
function dropTarget(e) {
  const el = e.target.closest?.('.pane')
  const id = [...panes.values()].find((p) => p.el === el)?.id
  if (!drag || !id || drag.ws === current || drag.pane === id) return null
  const r = el.getBoundingClientRect()
  const x = (e.clientX - r.left) / r.width
  const y = (e.clientY - r.top) / r.height
  const side = Object.entries({ left: x, right: 1 - x, up: y, down: 1 - y }).sort((a, b) => a[1] - b[1])[0][0]
  return { id, side, el }
}

function showDrop(t) {
  $('drop').hidden = !t
  if (!t) return
  const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = t.el
  const px = (n) => n + 'px'
  const wide = t.side === 'up' || t.side === 'down'
  place($('drop'), px(t.side === 'right' ? x + w / 2 : x), px(t.side === 'down' ? y + h / 2 : y), px(wide ? w : w / 2), px(wide ? h / 2 : h))
}

// Sürükleneni eski yerinden çıkarır, ağacını döndürür.
function detach({ ws, pane }) {
  const from = ws ?? wsOf(pane)
  const node = ws ? ws.root : { pane }
  from.root = ws ? null : Layout.remove(from.root, pane)
  if (!from.root) {
    workspaces.splice(workspaces.indexOf(from), 1)
    from.el?.remove()
  } else if (from.active === pane) from.active = Layout.ids(from.root)[0]
  return node
}

function dropOn({ id, side }) {
  const target = wsOf(id)
  const active = drag.pane ?? drag.ws.active
  const node = detach(drag)
  target.root = Layout.insert(target.root, id, side, node)
  zoomed = false
  focusPane(active)
  save()
}

// Paneli kenar çubuğuna bırakmak onu kendi sekmesine ayırır.
function dropOut() {
  const { pane } = drag
  detach(drag)
  workspaces.push({ name: '', custom: false, root: { pane }, active: pane })
  focusPane(pane)
  save()
}
const canDropOut = () => drag?.pane && Layout.ids(wsOf(drag.pane)?.root).length > 1

$('stage').addEventListener('dragover', (e) => {
  const t = dropTarget(e)
  showDrop(t)
  if (t) e.preventDefault()
})
$('stage').addEventListener('dragleave', (e) => { if (!$('stage').contains(e.relatedTarget)) showDrop(null) })
$('stage').addEventListener('drop', (e) => {
  const t = dropTarget(e)
  showDrop(null)
  if (!t) return
  e.preventDefault()
  dropOn(t)
})
$('side').addEventListener('dragover', (e) => {
  if (!canDropOut()) return
  e.preventDefault()
  $('side').classList.add('drop')
})
$('side').addEventListener('dragleave', (e) => { if (!$('side').contains(e.relatedTarget)) $('side').classList.remove('drop') })
$('side').addEventListener('drop', (e) => {
  if (!canDropOut()) return
  e.preventDefault()
  dropOut()
})

// ---- odak, açma, kapatma ----
function focusPane(id) {
  const p = panes.get(id)
  const ws = p && wsOf(id)
  if (!ws) return
  const changed = ws !== current || ws.active !== id
  if (ws !== current) zoomed = false
  if (changed && !$('find').hidden) showFind(false)
  current = ws
  ws.active = id
  if (!$('launcher').hidden) showLauncher(false)
  renderStage()
  updateSide()
  p.term.focus()
  seen(p)
  if (changed) { save(); refreshGit() }
}

function toggleZoom(id = current?.active) {
  if (!id) return
  zoomed = !(zoomed && current?.active === id)
  focusPane(id)
}

async function openPty(agent, cwd, resumeId) {
  const opened = await kokpit.open({ agent, cwd, resumeId, cols: 100, rows: 30 })
  return createPane(opened.id, agent, opened.cwd)
}

const recents = () => JSON.parse(localStorage.getItem('recents') ?? '[]')
let opening = false

async function openWorkspace(cwd, agent = $('launcher').elements.agent.value) {
  if (opening) return
  opening = true
  const buttons = () => $('launcher').querySelectorAll('button')
  buttons().forEach((b) => { b.disabled = true })
  $('error').textContent = ''
  try {
    const p = await openPty(agent, cwd)
    if (cwd) localStorage.setItem('recents', JSON.stringify([cwd, ...recents().filter((d) => d !== cwd)].slice(0, 6)))
    workspaces.push({ name: '', custom: false, root: { pane: p.id }, active: p.id })
    focusPane(p.id)
    return p.id
  } catch (e) {
    showLauncher(true)
    $('error').textContent = errorText(e)
  } finally {
    opening = false
    buttons().forEach((b) => { b.disabled = false })
  }
}

// Klasör sormaz, kullanıcı klasöründe açılır; projenin içinde terminal için panel bölünür.
const newTerminal = () => openWorkspace(undefined, 'shell')

async function splitPane(dir, agent = 'shell') {
  const ws = current
  const from = activePane()
  if (!from) return
  let p
  try {
    p = await openPty(agent, from.cwd)
  } catch (e) {
    from.term.write(`\r\n\x1b[31m${errorText(e)}\x1b[0m\r\n`)
    return
  }
  if (!workspaces.includes(ws)) { // açılırken alan kapatıldı
    await kokpit.close(p.id)
    destroyPane(p.id)
    return
  }
  const at = panes.has(from.id) ? from.id : Layout.ids(ws.root)[0]
  ws.root = Layout.split(ws.root, at, dir, p.id)
  zoomed = false
  focusPane(p.id)
  return p.id
}

// Ağaçtan düşen paneller için ortak toparlama.
function dropPanes(ids) {
  for (const id of ids) {
    const ws = wsOf(id)
    destroyPane(id)
    if (!ws) continue
    const order = Layout.ids(ws.root)
    ws.root = Layout.remove(ws.root, id)
    if (!ws.root) {
      const i = workspaces.indexOf(ws)
      workspaces.splice(i, 1)
      ws.el?.remove()
      if (current === ws) { current = workspaces[Math.min(i, workspaces.length - 1)] ?? null; zoomed = false }
    } else if (ws.active === id) {
      const rest = Layout.ids(ws.root)
      ws.active = rest[Math.min(order.indexOf(id), rest.length - 1)]
    }
  }
  if (!current) showLauncher(true)
  else if ($('launcher').hidden) focusPane(current.active)
  renderStage()
  updateSide()
  save()
  refreshGit()
}

async function closePane(id = current?.active) {
  if (!panes.has(id) || !(await kokpit.close(id)) || !panes.has(id)) return
  dropPanes([id])
}

async function closeWorkspace(ws = current) {
  if (!ws) return
  const ids = Layout.ids(ws.root)
  if (!(await kokpit.closeMany(ids)) || !workspaces.includes(ws)) return
  dropPanes(ids.filter((id) => panes.has(id)))
}

function equalizePanes() {
  if (!current) return
  current.root = Layout.equalize(current.root)
  renderStage()
  save()
}

// ---- kenar çubuğu ----
function nameWorkspaces() {
  const used = new Set(workspaces.filter((w) => w.custom).map((w) => w.name))
  for (const w of workspaces) {
    if (w.custom) continue
    const cwd = panes.get(Layout.ids(w.root)[0])?.cwd
    const base = cwd ? baseName(cwd) : 'Alan'
    let name = base
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`
    used.add(name)
    w.name = name
  }
}

const gits = new Map() // cwd -> git() sonucu

function workspaceRow(ws) {
  const el = clone('ws')
  const head = el.querySelector('.ws-head')
  head.onclick = () => focusPane(ws.active)
  head.ondblclick = () => renameWorkspace(ws)
  el.querySelector('.ws-close').onclick = () => closeWorkspace(ws)
  makeDraggable(el, () => ({ ws }))
  el.ondragover = (e) => {
    const dragged = drag?.ws
    if (!dragged) return
    e.preventDefault()
    if (dragged === ws) return
    const box = el.getBoundingClientRect()
    const after = e.clientY > box.top + box.height / 2
    const next = workspaces.filter((w) => w !== dragged)
    next.splice(next.indexOf(ws) + after, 0, dragged)
    if (next.every((w, i) => w === workspaces[i])) return
    workspaces.splice(0, workspaces.length, ...next)
    updateSide()
  }
  return el
}

function agentRow(p) {
  const row = clone('agent')
  row.onclick = () => focusPane(p.id)
  makeDraggable(row, () => ({ pane: p.id }))
  return row
}

// Sıra zaten doğruysa dokunma: taşınan öğe odağını yitirir.
function arrange(parent, children) {
  children.forEach((c, i) => { if (parent.children[i] !== c) parent.insertBefore(c, parent.children[i] ?? null) })
  while (parent.children.length > children.length) parent.lastElementChild.remove()
}

function updateSide() {
  nameWorkspaces()
  let waiting = 0
  const rows = workspaces.map((ws) => {
    ws.el ??= workspaceRow(ws)
    const el = ws.el
    el.setAttribute('aria-current', ws === current)
    setText(el.querySelector('.name'), ws.name)

    const git = gits.get(panes.get(ws.active)?.cwd)
    el.querySelector('.git').hidden = !git
    setText(el.querySelector('.branch'), git?.branch ?? '')
    setText(el.querySelector('.git .add'), git?.added ? '+' + git.added : '')
    setText(el.querySelector('.git .del'), git?.removed ? '−' + git.removed : '')

    const mine = Layout.ids(ws.root).map((id) => panes.get(id)).filter(Boolean)
    const states = mine.map((p) => p.status.state)
    waiting += states.filter((s) => s === 'waiting').length
    if (states.includes('waiting')) el.dataset.attention = 'waiting'
    else if (states.includes('done')) el.dataset.attention = 'done'
    else delete el.dataset.attention

    const shown = mine.filter((p) => p.agent !== 'shell' || p.status.state === 'done' || p.status.state === 'error')
    arrange(el.querySelector('.agents-list'), shown.map((p) => {
      p.row ??= agentRow(p)
      const { state, reason, detail } = p.status
      p.row.dataset.state = state
      setIcon(p.row.querySelector('.state'), state)
      setText(p.row.querySelector('.title'), agentTitle(p))
      const why = state === 'waiting' ? (reason === 'izin' ? 'İzin bekliyor' : reason === 'soru' ? 'Soru soruyor' : '') : ''
      setText(p.row.querySelector('.detail'), [why, detail].filter(Boolean).join(': '))
      p.row.title = detail ?? ''
      return p.row
    }))
    return el
  })
  arrange($('workspaces'), rows)
  // Kenar çubuğu gizliyken görünmeyen bir panel beklerse düğmesinde nokta çıkar.
  const unseen = [...panes.values()].some((p) => p.el.hidden && p.status.state === 'waiting')
  $('toggle-side').classList.toggle('waiting', unseen)
  $('toggle-side').setAttribute('aria-label', unseen ? 'Kenar çubuğu, bekleyen var' : 'Kenar çubuğu')
  document.title = waiting ? `${waiting} bekliyor` : 'Kokpit'
}

function renameWorkspace(ws = current) {
  if (!ws?.el || ws.el.querySelector('input')) return
  if (document.body.classList.contains('no-side')) toggleSide()
  const name = ws.el.querySelector('.name')
  const input = make('input', { value: ws.name, spellcheck: false, ariaLabel: 'Çalışma alanı adı' })
  let done = false
  const finish = (keep, refocus) => {
    if (done) return
    done = true
    input.remove()
    name.hidden = false
    ws.el.draggable = true
    if (keep) {
      ws.name = input.value.trim()
      ws.custom = !!ws.name
      updateSide()
      save()
    }
    if (refocus) activePane()?.term.focus()
  }
  input.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); finish(e.key === 'Enter', true) }
  }
  input.onblur = () => finish(true)
  name.hidden = true
  ws.el.draggable = false
  ws.el.prepend(input)
  input.select()
}

// ---- git ve değişiklikler ----
let gitBusy = false
let gitAgain = false
async function refreshGit() {
  if (gitBusy) { gitAgain = true; return }
  gitBusy = true
  do {
    gitAgain = false
    const cwds = new Set(workspaces.map((w) => panes.get(w.active)?.cwd).filter(Boolean))
    await Promise.all([...cwds].map(async (cwd) => {
      const info = await kokpit.git(cwd).catch(() => null)
      if (info !== undefined) gits.set(cwd, info)
    }))
    updateSide()
    if (!$('review').hidden) await refreshReview()
  } while (gitAgain)
  gitBusy = false
}
setInterval(() => { if (document.hasFocus()) refreshGit() }, 5000)

let reviewSig = ''
let reviewRoot = ''
const collapsed = new Set()

function toggleReview(show = $('review').hidden) {
  $('review').hidden = !show
  document.body.classList.toggle('reviewing', show)
  if (show) refreshGit()
  else activePane()?.term.focus()
}

async function refreshReview() {
  const cwd = activePane()?.cwd
  const git = cwd ? gits.get(cwd) : null
  let files = []
  let error = ''
  if (git) {
    try { ({ files } = await kokpit.diff(cwd)) }
    catch (e) { error = errorText(e) }
    if (cwd !== activePane()?.cwd) { gitAgain = true; return } // bu arada başka panele geçildi
  }
  const sig = JSON.stringify([git?.root, !!cwd, error, files])
  if (sig === reviewSig) return
  reviewSig = sig
  if (git?.root !== reviewRoot) { collapsed.clear(); reviewRoot = git?.root }

  const note = !git ? 'Bu klasör bir git deposu değil.' : error || (files.length ? '' : 'Değişiklik yok.')
  const sum = (key) => files.reduce((n, f) => n + (f[key] || 0), 0)
  $('review-sum').replaceChildren()
  if (!note) {
    $('review-sum').append(`${files.length} dosya `, make('span', { className: 'add', textContent: '+' + sum('added') }), ' ', make('span', { className: 'del', textContent: '−' + sum('removed') }))
  }
  const top = $('review-body').scrollTop
  $('review-body').replaceChildren(...(note ? [make('p', { textContent: note })] : files.map(fileBlock)))
  $('review-body').scrollTop = top
}

function fileBlock(file) {
  const details = make('details', { className: 'file', open: !collapsed.has(file.path) })
  details.dataset.status = file.status
  details.ontoggle = () => { if (details.open) collapsed.delete(file.path); else collapsed.add(file.path) }
  const summary = make('summary', {})
  summary.append(
    make('span', { className: 'path', textContent: file.path, title: file.path }),
    make('span', { className: 'add', textContent: '+' + file.added }),
    make('span', { className: 'del', textContent: '−' + file.removed }),
  )
  details.append(summary)
  if (file.binary) details.append(make('div', { className: 'hunk', textContent: 'İkili dosya' }))
  for (const hunk of file.hunks ?? []) {
    details.append(make('div', { className: 'hunk', textContent: hunk.header }))
    for (const line of hunk.lines) {
      const number = line.type === '-' ? line.old : line.new
      const row = make('button', { type: 'button', className: 'line' })
      row.dataset.type = line.type
      row.append(make('i', { textContent: number ?? '' }), make('code', { textContent: line.text }))
      row.onclick = () => {
        const p = activePane()
        if (!p) return
        // Dosya adındaki denetim karakteri terminale komut olarak gitmesin.
        kokpit.input(p.id, `${file.path.replace(/[\x00-\x1f\x7f-\x9f]/g, '')}:${number} `)
        p.term.focus()
      }
      details.append(row)
    }
  }
  if (file.truncated) details.append(make('div', { className: 'hunk', textContent: 'Gerisi gösterilmiyor.' }))
  return details
}

// ---- OSC ve komut işaretleri ----
function registerOsc(p) {
  const { term, id } = p
  term.parser.registerOscHandler(9, (data) => {
    if (data.startsWith('9;')) kokpit.osc(id, 'cwd', data.slice(2).replace(/^"|"$/g, ''))
    else if (!/^4(;|$)/.test(data)) kokpit.osc(id, 'notify', data)
    return true
  })
  term.parser.registerOscHandler(777, (data) => {
    if (data.startsWith('notify;')) kokpit.osc(id, 'notify', data.split(';').slice(1).filter(Boolean).join(': '))
    return true
  })
  term.parser.registerOscHandler(133, (data) => {
    const [kind, code] = data.split(';')
    if (kind === 'C') kokpit.osc(id, 'run', '')
    if (kind === 'A') kokpit.osc(id, 'prompt', '')
    if (term.buffer.active.type === 'alternate') return true
    p.marks = p.marks.filter((m) => !m.marker.isDisposed)
    if (kind === 'A') {
      const marker = term.registerMarker(0)
      // Ekran temizlenince altta kalan eski işaretler geçersiz.
      while (p.marks.length && p.marks.at(-1).marker.line >= marker.line) p.marks.pop().marker.dispose()
      p.marks.push({ marker, done: false })
      while (p.marks.length > 200) p.marks.shift().marker.dispose()
    } else if (kind === 'D') {
      const mark = p.marks.at(-1)
      if (!mark || mark.done) return true
      mark.done = true
      const cls = Number(code) ? 'cmd-fail' : 'cmd-ok'
      term.registerDecoration({ marker: mark.marker })?.onRender((el) => el.classList.add(cls))
    }
    return true
  })
}

const markLines = (p) => p.marks.filter((m) => !m.marker.isDisposed).map((m) => m.marker.line)

function jumpCommand(step) {
  const p = activePane()
  if (!p) return
  const at = p.term.buffer.active.viewportY
  const line = step < 0 ? markLines(p).findLast((l) => l < at) : markLines(p).find((l) => l > at)
  if (line !== undefined) p.term.scrollToLine(line)
  else if (step > 0) p.term.scrollToBottom()
}

function copyLastOutput() {
  const p = activePane()
  if (!p) return
  const [from, to] = markLines(p).slice(-2)
  if (to === undefined) return
  const buffer = p.term.buffer.normal
  let start = from + 1 // ilk satır istem ve komut
  while (start < to && buffer.getLine(start)?.isWrapped) start++
  let text = ''
  for (let i = start; i < to; i++) {
    const line = buffer.getLine(i)
    if (i > start && !line.isWrapped) text += '\n'
    text += line.translateToString(!buffer.getLine(i + 1)?.isWrapped)
  }
  navigator.clipboard.writeText(text.trimEnd())
}

// ---- kısayollar ----
function nextAttention() {
  const ids = workspaces.flatMap((w) => Layout.ids(w.root))
  const from = ids.indexOf(current?.active) + 1
  const order = [...ids.slice(from), ...ids.slice(0, from)]
  const next = ['waiting', 'done'].map((s) => order.find((id) => panes.get(id)?.status.state === s)).find(Boolean)
  if (next) focusPane(next)
}

function cycleWorkspace(step) {
  if (!workspaces.length) return
  const i = (workspaces.indexOf(current) + step + workspaces.length) % workspaces.length
  focusPane(workspaces[i].active)
}

function moveFocus(dir) {
  const next = current && Layout.neighbor(current.root, current.active, dir)
  if (next) focusPane(next)
}

function toggleSide() {
  localStorage.setItem('noSide', document.body.classList.toggle('no-side') ? '1' : '')
}

function setFont(step) {
  fontSize = step ? Math.min(28, Math.max(9, fontSize + step)) : 14
  localStorage.setItem('fontSize', fontSize)
  for (const p of panes.values()) {
    p.term.options.fontSize = fontSize
    if (!p.el.hidden) scheduleFit(p)
  }
}

// [tuş metni, ad, iş, panel ister]
const SHIFT = {
  KeyP: ['Ctrl Shift P', 'Komut paleti', () => ($('palette').open ? $('palette').close() : showPalette())],
  KeyT: ['Ctrl Shift T', 'Yeni çalışma alanı', () => showLauncher(true)],
  KeyN: ['Ctrl Shift N', 'Yeni terminal', newTerminal],
  KeyD: ['Ctrl Shift D', 'Sağa böl', () => splitPane('row'), true],
  KeyE: ['Ctrl Shift E', 'Alta böl', () => splitPane('col'), true],
  KeyW: ['Ctrl Shift W', 'Paneli kapat', () => closePane(), true],
  Space: ['Ctrl Shift Boşluk', 'Sıradaki bekleyene geç', nextAttention],
  Enter: ['Ctrl Shift Enter', 'Paneli büyüt ya da küçült', () => toggleZoom(), true],
  KeyG: ['Ctrl Shift G', 'Değişiklikler', () => toggleReview()],
  KeyB: ['Ctrl Shift B', 'Kenar çubuğu', toggleSide],
  KeyF: ['Ctrl Shift F', 'Terminalde ara', () => showFind(true), true],
  ArrowUp: ['Ctrl Shift ↑', 'Önceki komut', () => jumpCommand(-1), true],
  ArrowDown: ['Ctrl Shift ↓', 'Sonraki komut', () => jumpCommand(1), true],
}
const FONT = { '+': 1, '-': -1, '0': 0 }
const ARROW = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

function shortcut(e) {
  if (e.key === 'F2') return $('side').contains(e.target) && !e.target.matches('input') && (() => renameWorkspace(workspaces.find((w) => w.el.contains(e.target))))
  if (!e.ctrlKey || e.metaKey) return
  const inPane = (run) => () => { if ($('launcher').hidden) run() }
  if (e.altKey) return ARROW[e.code] && !e.shiftKey && inPane(() => moveFocus(ARROW[e.code])) // AltGr = Ctrl+Alt: yalnız oklar
  if (e.key === 'Tab') return () => cycleWorkspace(e.shiftKey ? -1 : 1)
  if (e.key in FONT) return () => setFont(FONT[e.key])
  if (e.shiftKey) {
    const s = SHIFT[e.code]
    return s && (s[3] ? inPane(s[2]) : s[2])
  }
  const digit = /^Digit([1-9])$/.exec(e.code)
  if (digit) return () => { const ws = workspaces[digit[1] - 1]; if (ws) focusPane(ws.active) }
}

addEventListener('keydown', (e) => {
  const run = shortcut(e)
  if (!run) return
  e.preventDefault()
  e.stopPropagation()
  if ($('palette').open && !(e.shiftKey && e.code === 'KeyP')) return
  run()
}, true)

// false: xterm tuşu işlemez
function termKey(e, p) {
  if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && p.agent !== 'shell') {
    e.preventDefault()
    if (e.type === 'keydown') kokpit.input(p.id, '\x1b\r') // ajanlarda yeni satır
    return false
  }
  if (e.ctrlKey && !e.altKey && e.code === 'KeyV') return false // tarayıcının yapıştırması çalışsın
  if (e.ctrlKey && !e.altKey && e.code === 'KeyC' && (e.shiftKey || p.term.hasSelection())) {
    e.preventDefault()
    if (e.type === 'keydown' && p.term.hasSelection()) { navigator.clipboard.writeText(p.term.getSelection()); p.term.clearSelection() }
    return false
  }
  return true
}

// ---- arama ----
const findInput = $('find').querySelector('input')
let found = null // aranan panel
function showFind(show) {
  if (show && !activePane()) return
  $('find').hidden = !show
  if (show) { found = activePane(); findInput.select(); return }
  if (found && panes.has(found.id)) { found.search.clearDecorations(); found.term.focus() }
}
$('find').onsubmit = (e) => e.preventDefault()
findInput.onkeydown = (e) => {
  if (e.key === 'Escape') { e.preventDefault(); showFind(false) }
  if (e.key !== 'Enter') return
  e.preventDefault()
  const search = activePane()?.search
  if (!search) return
  const ok = !findInput.value || (e.shiftKey ? search.findNext(findInput.value) : search.findPrevious(findInput.value))
  findInput.setCustomValidity(ok ? '' : 'Bulunamadı')
  findInput.reportValidity()
}
findInput.oninput = () => findInput.setCustomValidity('')

// ---- palet ----
const paletteInput = $('palette').querySelector('input')
let entries = []
let shownEntries = []
let selected = 0

// ı/i ayrımı yok sayılır: "Instagram" klasörü "instagram" ile bulunsun.
const fold = (s) => s.toLocaleLowerCase('tr').replaceAll('ı', 'i')
const entry = (label, run, kbd = '', hint = '') => ({ label, run, kbd, hint })

function paletteEntries() {
  const list = []
  for (const ws of workspaces) {
    for (const id of Layout.ids(ws.root)) {
      const p = panes.get(id)
      if (p?.status.state === 'waiting') list.push(entry(`Bekliyor: ${agentTitle(p)}`, () => focusPane(id), '', [ws.name, p.status.detail].filter(Boolean).join(' · ')))
    }
  }
  for (const [code, [kbd, label, run, needsPane]] of Object.entries(SHIFT)) {
    if (code !== 'KeyP' && (!needsPane || current)) list.push(entry(label, run, kbd))
  }
  if (current) {
    for (const agent of Object.keys(AGENT)) {
      list.push(entry(`Sağda ${AGENT[agent]} aç`, () => splitPane('row', agent)), entry(`Altta ${AGENT[agent]} aç`, () => splitPane('col', agent)))
    }
    list.push(
      entry('Çalışma alanının adını değiştir', () => renameWorkspace(), 'F2'),
      entry('Çalışma alanını kapat', () => closeWorkspace()),
      entry('Panelleri eşitle', equalizePanes),
      entry('Son komutun çıktısını kopyala', copyLastOutput),
    )
  }
  list.push(entry('Tüm kısayollar', showShortcuts))
  workspaces.forEach((ws, i) => list.push(entry(ws.name, () => focusPane(ws.active), i < 9 ? `Ctrl ${i + 1}` : '', 'Çalışma alanı')))
  return list
}

function folderEntries() {
  return recents().flatMap((dir) => Object.keys(AGENT).map((agent) => entry(`${baseName(dir)} içinde ${AGENT[agent]} aç`, () => openWorkspace(dir, agent), '', dir)))
}

function showPalette() {
  entries = paletteEntries()
  paletteInput.value = ''
  $('palette').showModal()
  filterPalette()
}

function showShortcuts() {
  showPalette()
  const keys = [
    ...Object.values(SHIFT).map(([kbd, label, run]) => entry(label, run, kbd)),
    entry('Komşu panele geç', () => {}, 'Ctrl Alt oklar'),
    entry('Çalışma alanına git', () => {}, 'Ctrl 1..9'),
    entry('Sonraki çalışma alanı', () => cycleWorkspace(1), 'Ctrl Tab'),
    entry('Önceki çalışma alanı', () => cycleWorkspace(-1), 'Ctrl Shift Tab'),
    entry('Yazıyı büyüt', () => setFont(1), 'Ctrl +'),
    entry('Yazıyı küçült', () => setFont(-1), 'Ctrl −'),
    entry('Yazı boyutunu sıfırla', () => setFont(0), 'Ctrl 0'),
    entry('Ad değiştir (kenar çubuğunda)', () => renameWorkspace(), 'F2'),
  ]
  entries = keys
  filterPalette()
}

function filterPalette() {
  const words = fold(paletteInput.value).split(/\s+/).filter(Boolean)
  const all = words.length ? [...entries, ...folderEntries()] : entries
  shownEntries = all.filter((e) => words.every((w) => fold(`${e.label} ${e.hint}`).includes(w)))
  $('palette-list').replaceChildren(...shownEntries.map((e, i) => {
    const li = make('li', { id: 'option-' + i })
    li.setAttribute('role', 'option')
    li.append(make('span', { textContent: e.label }), make('small', { textContent: e.hint }), make('kbd', { textContent: e.kbd }))
    li.onmousemove = () => select(i)
    li.onmousedown = (ev) => ev.preventDefault()
    li.onclick = () => runEntry(i)
    return li
  }))
  select(0)
}

function select(i) {
  const items = $('palette-list').children
  items[selected]?.setAttribute('aria-selected', 'false')
  selected = items.length ? (i + items.length) % items.length : 0
  items[selected]?.setAttribute('aria-selected', 'true')
  items[selected]?.scrollIntoView({ block: 'nearest' })
  if (items.length) paletteInput.setAttribute('aria-activedescendant', items[selected].id)
  else paletteInput.removeAttribute('aria-activedescendant')
}

function runEntry(i) {
  const e = shownEntries[i]
  if (!e) return
  $('palette').close()
  e.run()
}

paletteInput.oninput = filterPalette
paletteInput.onkeydown = (e) => {
  if (e.key === 'ArrowDown') select(selected + 1)
  else if (e.key === 'ArrowUp') select(selected - 1)
  else if (e.key === 'Enter' && !e.isComposing) runEntry(selected)
  else if (e.key === 'Escape') $('palette').close()
  else return
  e.preventDefault()
}
$('palette').onclick = (e) => { if (e.target === $('palette')) $('palette').close() } // arka plana tıklama

// ---- açılış ekranı ----
function showLauncher(show) {
  $('launcher').hidden = !show
  document.body.classList.toggle('launching', show)
  $('new').disabled = show
  $('error').textContent = ''
  $('cancel').hidden = workspaces.length === 0
  if (!show) return
  $('recents').replaceChildren(...recents().map((dir) => {
    const li = make('li', {})
    const b = make('button', { type: 'button', onclick: () => openWorkspace(dir) })
    b.append(make('strong', { textContent: baseName(dir) }), make('span', { textContent: dir }))
    li.append(b)
    return li
  }))
  $('launcher').querySelector('input:checked').focus()
}

function cancelLauncher() {
  if (!current) return
  showLauncher(false)
  focusPane(current.active)
}

// ---- olaylar ----
kokpit.onData((id, data) => {
  const p = panes.get(id)
  if (p) p.term.write(data)
  else if (!closed.has(id)) early.set(id, [...(early.get(id) ?? []), data])
})
kokpit.onPane(applyInfo)
kokpit.onFocusPane(focusPane)
addEventListener('focus', () => {
  const p = activePane()
  if (p) seen(p)
  refreshGit()
})

$('new').onclick = () => showLauncher(true)
$('new-terminal').onclick = newTerminal
// Yalnız fare: ok tuşlarıyla Terminal seçilip klasör de verilebilsin.
$('launcher').querySelector('[value=shell] + span').onclick = (e) => { e.preventDefault(); newTerminal() }
$('cancel').onclick = cancelLauncher
$('pick').onclick = async () => { const dir = await kokpit.pickFolder(); if (dir) openWorkspace(dir) }
$('launcher').onsubmit = (e) => e.preventDefault()
$('launcher').onkeydown = (e) => { if (e.key === 'Escape') cancelLauncher() }
$('open-palette').onclick = showPalette
$('toggle-side').onclick = toggleSide
$('toggle-review').onclick = () => toggleReview()
$('close-review').onclick = () => toggleReview(false)
document.body.classList.toggle('no-side', !!localStorage.getItem('noSide'))

async function showUpdate() {
  const version = await kokpit.update()
  $('update').hidden = !version
  $('update').textContent = `Kokpit ${version} çıktı`
}
$('update').onclick = () => kokpit.openLink('https://github.com/Aktenak/kokpit/releases/latest')
showUpdate()

// ---- geri yükleme ----
async function restore() {
  restoring = true
  const failed = []
  let target = null
  try {
    const saved = await kokpit.saved()
    for (const [i, ws] of (saved?.workspaces ?? []).entries()) {
      const leaves = []
      const build = async (node) => {
        if (!node.dir) {
          try {
            const p = await openPty(node.agent, node.cwd, node.resumeId)
            leaves.push(p.id)
            return { pane: p.id }
          } catch (e) {
            leaves.push(null)
            failed.push(errorText(e))
            return null
          }
        }
        const a = await build(node.a)
        const b = await build(node.b)
        return a && b ? { dir: node.dir, ratio: node.ratio, a, b } : a ?? b
      }
      const root = await build(ws.root)
      if (!root) continue
      const made = { name: ws.name ?? '', custom: !!ws.custom, root, active: leaves[ws.activeIndex] ?? Layout.ids(root)[0] }
      workspaces.push(made)
      if (i === saved.active) target = made
      updateSide()
    }
  } catch (e) {
    failed.push(errorText(e))
  }
  restoring = false
  const show = target ?? current ?? workspaces[0]
  if (show) { focusPane(show.active); save() }
  if (!show || failed.length) showLauncher(true)
  $('error').textContent = failed.join(' ')
}
restore()
