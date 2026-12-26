const test = require('node:test')
const assert = require('node:assert/strict')
const { insert, split, remove, ids, rects, neighbor, equalize, toDisk, fromDisk } = require('./layout')

// 1 solda; sağda 2 üstte, 3 altta
const tree = () => split(split({ pane: 1 }, 1, 'row', 2), 2, 'col', 3)

test('böl, kaldır, girdiyi değiştirme', () => {
  const one = { pane: 1 }
  split(one, 1, 'row', 2)
  assert.deepEqual(one, { pane: 1 })
  const t = tree()
  assert.deepEqual(ids(t), [1, 2, 3])
  assert.deepEqual(ids(remove(t, 2)), [1, 3])
  assert.deepEqual(ids(t), [1, 2, 3])
  assert.equal(remove(one, 1), null)
})

test('dikdörtgenler ve komşu', () => {
  const t = tree()
  const { panes, dividers } = rects(t)
  assert.deepEqual(panes[2], { id: 3, x: 0.5, y: 0.5, w: 0.5, h: 0.5 })
  assert.equal(dividers[0].node, t)
  assert.deepEqual([dividers[1].x, dividers[1].y, dividers[1].w, dividers[1].h], [0.5, 0, 0.5, 1])
  t.b.ratio = 0.7
  assert.equal(neighbor(t, 1, 'right'), 2)
  assert.equal(neighbor(t, 3, 'left'), 1)
  assert.equal(neighbor(t, 3, 'up'), 2)
  assert.equal(neighbor(t, 1, 'left'), null)
})

test('eşitle', () => {
  const t = split(split({ pane: 1 }, 1, 'row', 2), 2, 'row', 3)
  assert.deepEqual(rects(equalize(t)).panes.map((p) => Math.round(p.w * 300)), [100, 100, 100])
  assert.equal(t.ratio, 0.5)
})

test('diske yazma: ölü paneller düşer, eski biçim okunur', () => {
  const panes = { 2: { agent: 'shell', cwd: 'C:\\b' }, 3: { agent: 'claude', cwd: 'C:\\c', resumeId: 'x' } }
  const disk = toDisk({ active: 1, workspaces: [{ name: 'a', active: 9, root: { pane: 9 } }, { name: 'b', active: 3, root: tree() }] }, (id) => panes[id])
  assert.equal(disk.active, 0)
  assert.equal(disk.workspaces.length, 1)
  assert.equal(disk.workspaces[0].activeIndex, 1)
  assert.deepEqual(disk.workspaces[0].root, { dir: 'col', ratio: 0.5, a: panes[2], b: panes[3] })
  assert.equal(fromDisk(disk), disk)
  assert.equal(fromDisk([{ agent: 'claude', cwd: 'C:\\x\\proje' }]).workspaces[0].name, 'proje')
  assert.throws(() => fromDisk({ workspaces: [{ root: {} }] }))
  assert.throws(() => fromDisk(null))
})

test('ağaç yerleştir: sürüklenen sekme hedefin kenarına bütün olarak girer', () => {
  const target = split({ pane: 'a' }, 'a', 'row', 'b')
  const moved = split({ pane: 'c' }, 'c', 'col', 'd')
  assert.deepEqual(ids(insert(target, 'b', 'left', moved)), ['a', 'c', 'd', 'b'])
  assert.deepEqual(insert({ pane: 'a' }, 'a', 'up', { pane: 'x' }), { dir: 'col', ratio: 0.5, a: { pane: 'x' }, b: { pane: 'a' } })
})
