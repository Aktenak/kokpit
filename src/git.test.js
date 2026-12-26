const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { git, diff, parseDiff } = require('./git')

test('fark ayrıştırma: satır numaraları ve "---" ile başlayan içerik', () => {
  const [f] = parseDiff('diff --git a/x y.sql b/x y.sql\n--- a/x y.sql\t\n+++ b/x y.sql\t\n@@ -1,2 +1,2 @@ baş\n a\r\n--- yorum\n+++ b/yeni\n\\ No newline at end of file\n')
  assert.equal(f.path, 'x y.sql')
  assert.deepEqual([f.added, f.removed], [1, 1])
  assert.deepEqual(f.hunks[0].lines, [
    { type: ' ', old: 1, new: 1, text: 'a' },
    { type: '-', old: 2, new: null, text: '-- yorum' },
    { type: '+', old: null, new: 2, text: '++ b/yeni' },
  ])
})

test('fark ayrıştırma: 2000 satırdan sonrası kesilir', () => {
  const [f] = parseDiff('diff --git a/b b/b\nnew file mode 100644\n@@ -0,0 +1,2500 @@\n' + '+x\n'.repeat(2500))
  assert.equal(f.status, 'A')
  assert.equal(f.added, 2500)
  assert.equal(f.hunks[0].lines.length, 2000)
  assert.ok(f.truncated)
})

test('git: geçici depoda', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokpit-git-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const sh = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' })
  const put = (name, data) => fs.writeFileSync(path.join(dir, name), data)

  assert.equal(await git(dir), null)
  await assert.rejects(diff(dir))

  sh('init', '-b', 'ana')
  put('ilk.txt', 'bir\n')
  sh('add', 'ilk.txt')
  assert.deepEqual(await git(dir), { root: (await git(dir)).root, branch: 'ana', files: 1, added: 1, removed: 0 })
  assert.equal((await diff(dir)).files[0].status, 'A')

  put('silinecek.txt', 'x\n')
  put('tasinacak.txt', 'aynı\niçerik\n')
  put('ikili.bin', Buffer.from([0, 1, 2]))
  sh('add', '.')
  sh('commit', '-m', 'ilk')
  put('ilk.txt', 'iki\n')
  fs.rmSync(path.join(dir, 'silinecek.txt'))
  sh('mv', 'tasinacak.txt', 'yeni ad.txt')
  put('ikili.bin', Buffer.from([0, 3]))
  put('şey.txt', 'a\nb\n')
  put('büyük.txt', 'a'.repeat(300 * 1024))

  const s = await git(dir)
  assert.deepEqual([s.files, s.added, s.removed], [6, 1, 2])
  const by = Object.fromEntries((await diff(dir)).files.map((f) => [f.path, f]))
  assert.equal(by['ilk.txt'].status, 'M')
  assert.equal(by['silinecek.txt'].status, 'D')
  assert.equal(by['yeni ad.txt'].status, 'R')
  assert.ok(by['ikili.bin'].binary)
  assert.deepEqual([by['şey.txt'].status, by['şey.txt'].added], ['?', 2])
  assert.ok(by['büyük.txt'].truncated)

  sh('checkout', '--detach')
  assert.match((await git(dir)).branch, /^[0-9a-f]{7,}$/)
})
