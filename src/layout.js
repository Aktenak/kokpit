// Panel ağacı işlemleri; renderer'da <script> olarak, main ve testte require ile kullanılır.
const Layout = (() => {
  const leaf = (n) => n.pane !== undefined
  const EPS = 1e-9

  // node (tek panel ya da bütün bir ağaç), id'li panelin verilen kenarına yerleşir.
  function insert(root, id, side, node) {
    if (!leaf(root)) return { ...root, a: insert(root.a, id, side, node), b: insert(root.b, id, side, node) }
    if (root.pane !== id) return root
    const first = side === 'left' || side === 'up'
    return { dir: side === 'left' || side === 'right' ? 'row' : 'col', ratio: 0.5, a: first ? node : root, b: first ? root : node }
  }

  const split = (root, id, dir, newId) => insert(root, id, dir === 'row' ? 'right' : 'down', { pane: newId })

  function remove(root, id) {
    if (leaf(root)) return root.pane === id ? null : root
    const a = remove(root.a, id)
    const b = remove(root.b, id)
    return a && b ? { ...root, a, b } : a || b
  }

  const ids = (root) => !root ? [] : leaf(root) ? [root.pane] : [...ids(root.a), ...ids(root.b)]

  function rects(root) {
    const panes = []
    const dividers = []
    const walk = (node, x, y, w, h) => {
      if (leaf(node)) return panes.push({ id: node.pane, x, y, w, h })
      dividers.push({ node, dir: node.dir, x, y, w, h })
      const r = node.ratio
      if (node.dir === 'row') { walk(node.a, x, y, w * r, h); walk(node.b, x + w * r, y, w * (1 - r), h) }
      else { walk(node.a, x, y, w, h * r); walk(node.b, x, y + h * r, w, h * (1 - r)) }
    }
    if (root) walk(root, 0, 0, 1, 1)
    return { panes, dividers }
  }

  function neighbor(root, id, side) {
    const { panes } = rects(root)
    const me = panes.find((p) => p.id === id)
    if (!me) return null
    const [pos, size, cross, crossSize] = side === 'left' || side === 'right' ? ['x', 'w', 'y', 'h'] : ['y', 'h', 'x', 'w']
    const forward = side === 'right' || side === 'down'
    let best = null
    let most = EPS
    for (const p of panes) {
      const gap = forward ? p[pos] - (me[pos] + me[size]) : me[pos] - (p[pos] + p[size])
      const shared = Math.min(me[cross] + me[crossSize], p[cross] + p[crossSize]) - Math.max(me[cross], p[cross])
      if (p !== me && Math.abs(gap) < EPS && shared > most) { best = p.id; most = shared }
    }
    return best
  }

  // Aynı yönde zincirlenen paneller eşit genişlik/yükseklik alır.
  const weight = (n, dir) => !leaf(n) && n.dir === dir ? weight(n.a, dir) + weight(n.b, dir) : 1
  function equalize(root) {
    if (!root || leaf(root)) return root
    const a = weight(root.a, root.dir)
    return { ...root, ratio: a / (a + weight(root.b, root.dir)), a: equalize(root.a), b: equalize(root.b) }
  }

  // Diske: yaprak {pane} yerine paneOf(id) yazılır; paneOf'un tanımadığı paneller ağaçtan düşer.
  function toDisk(layout, paneOf) {
    const workspaces = []
    let active = 0
    layout.workspaces.forEach((ws, i) => {
      let root = ws.root
      for (const id of ids(root)) if (root && !paneOf(id)) root = remove(root, id)
      if (!root) return
      if (i <= layout.active) active = workspaces.length
      const map = (n) => leaf(n) ? paneOf(n.pane) : { dir: n.dir, ratio: n.ratio, a: map(n.a), b: map(n.b) }
      workspaces.push({ name: ws.name, custom: !!ws.custom, activeIndex: Math.max(0, ids(root).indexOf(ws.active)), root: map(root) })
    })
    return { active, workspaces }
  }

  // Diskten okunanı doğrular; eski biçimde (dizi) her öğe bir çalışma alanı olur. Bozuksa hata atar.
  function fromDisk(data) {
    if (Array.isArray(data)) {
      data = { active: 0, workspaces: data.map((p) => ({ name: String(p.cwd).split(/[\\/]/).filter(Boolean).pop() ?? p.cwd, custom: false, activeIndex: 0, root: p })) }
    }
    const valid = (n) => n?.dir ? (n.dir === 'row' || n.dir === 'col') && n.ratio > 0 && n.ratio < 1 && valid(n.a) && valid(n.b)
      : typeof n?.agent === 'string' && typeof n.cwd === 'string'
    if (!Array.isArray(data?.workspaces) || !data.workspaces.every((w) => valid(w?.root))) throw new Error('beklenmeyen biçim')
    return data
  }

  return { insert, split, remove, ids, rects, neighbor, equalize, toDisk, fromDisk }
})()

if (typeof module !== 'undefined') module.exports = Layout
