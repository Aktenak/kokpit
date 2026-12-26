// Salt okunur git sorguları: çalışma alanındaki değişiklik özeti ve satır satır fark.
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const MAX_LINES = 2000
const MAX_UNTRACKED = 200 * 1024
const MAX_UNTRACKED_FILES = 200
const SAFE = ['--no-ext-diff', '--no-textconv', '--no-color', '-M']

// Windows'ta çıplak "git" önce cwd'de aranır; depoya konmuş bir git.exe çalışmasın diye tam yol.
const GIT = (process.env.PATH ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d))
  .map((d) => path.join(d, process.platform === 'win32' ? 'git.exe' : 'git')).find((f) => fs.existsSync(f))

function run(cwd, args) {
  if (!GIT) return Promise.reject(new Error('git bulunamadı'))
  return new Promise((resolve, reject) => {
    const child = execFile(GIT, ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', ...args], {
      cwd, windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    }, (err, stdout, stderr) => err ? reject(Object.assign(new Error(stderr.trim().split('\n')[0] || err.message), { timedOut: err.killed })) : resolve(stdout))
    child.stdin.end()
  })
}

async function repo(cwd) {
  const root = path.resolve((await run(cwd, ['rev-parse', '--show-toplevel'])).trim())
  const head = await run(root, ['rev-parse', '-q', '--verify', 'HEAD']).then(() => true, () => false)
  // Henüz commit yoksa boş ağaçla karşılaştırılır (stdin boş olduğu için boş ağacın kimliği çıkar).
  const base = head ? 'HEAD' : (await run(root, ['hash-object', '-t', 'tree', '--stdin'])).trim()
  const untracked = (await run(root, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean)
  return { root, base, untracked }
}

// null: depo değil. undefined: git yetişemedi, eski bilgi geçerli kalsın.
async function git(cwd) {
  try {
    const { root, base, untracked } = await repo(cwd)
    const branch = (await run(root, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => run(root, ['rev-parse', '--short', 'HEAD']))).trim()
    const parts = (await run(root, ['diff', '--numstat', '-z', ...SAFE, base, '--'])).split('\0')
    let files = untracked.length
    let added = 0
    let removed = 0
    for (let i = 0; i < parts.length; i++) {
      const m = parts[i].match(/^(\d+|-)\t(\d+|-)\t/)
      if (!m) continue
      if (m[0] === parts[i]) i += 2 // yeniden adlandırma: eski ve yeni ad ayrı alanlarda gelir
      files++
      added += Number(m[1]) || 0
      removed += Number(m[2]) || 0
    }
    return { root, branch, files, added, removed }
  } catch (e) {
    return e.timedOut ? undefined : null
  }
}

const newFile = (file, status) => ({ path: file, status, added: 0, removed: 0, binary: false, truncated: false, hunks: [] })

// shortcut: tırnaklı yollar çözülmez; git yalnız Windows'ta olamayan karakterlerde (" \ sekme) tırnaklar.
function parseDiff(text) {
  const files = []
  let file, hunk, oldNo, newNo, oldLeft = 0, newLeft = 0, count = 0
  for (const line of text.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line[0] === '\\') continue
      const type = line[0] === '+' || line[0] === '-' ? line[0] : ' '
      const entry = { type, old: null, new: null, text: line.slice(1).replace(/\r$/, '') }
      if (type !== '+') { entry.old = oldNo++; oldLeft-- }
      if (type !== '-') { entry.new = newNo++; newLeft-- }
      if (type === '+') file.added++
      if (type === '-') file.removed++
      if (++count > MAX_LINES) file.truncated = true
      else hunk.lines.push(entry)
      continue
    }
    let m
    if (line.startsWith('diff --git ')) {
      const rest = line.slice(11)
      file = newFile(rest.slice(2, 2 + (rest.length - 5) / 2), 'M') // "a/YOL b/YOL"
      files.push(file)
      count = 0
    } else if (!file) continue
    else if (line.startsWith('new file mode')) file.status = 'A'
    else if (line.startsWith('deleted file mode')) file.status = 'D'
    else if (line.startsWith('rename to ')) { file.status = 'R'; file.path = line.slice(10) }
    else if (line.startsWith('+++ b/')) file.path = line.slice(6).replace(/\t$/, '')
    else if (line.startsWith('Binary files ')) file.binary = true
    else if ((m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/))) {
      oldNo = Number(m[1]); oldLeft = Number(m[2] ?? 1)
      newNo = Number(m[3]); newLeft = Number(m[4] ?? 1)
      hunk = { header: line, lines: [] }
      if (count < MAX_LINES) file.hunks.push(hunk)
      else file.truncated = true
    }
  }
  return files
}

async function untrackedFile(root, name) {
  const file = newFile(name, '?')
  try {
    const full = path.join(root, name)
    const stat = await fs.promises.lstat(full)
    // Bağlantılar izlenmez (depo dışını gösterebilir).
    if (!stat.isFile() || stat.size > MAX_UNTRACKED) return { ...file, truncated: true }
    const data = await fs.promises.readFile(full)
    if (data.subarray(0, 8000).includes(0)) return { ...file, binary: true }
    const lines = data.toString('utf8').split('\n')
    if (lines.at(-1) === '') lines.pop()
    file.added = lines.length
    file.truncated = lines.length > MAX_LINES
    if (lines.length) file.hunks.push({
      header: `@@ -0,0 +1,${lines.length} @@`,
      lines: lines.slice(0, MAX_LINES).map((t, i) => ({ type: '+', old: null, new: i + 1, text: t.replace(/\r$/, '') })),
    })
    return file
  } catch {
    return { ...file, truncated: true }
  }
}

async function diff(cwd) {
  const { root, base, untracked } = await repo(cwd)
  const files = parseDiff(await run(root, ['diff', ...SAFE, '--src-prefix=a/', '--dst-prefix=b/', base, '--']))
  for (const [i, name] of untracked.entries())
    files.push(i < MAX_UNTRACKED_FILES ? await untrackedFile(root, name) : { ...newFile(name, '?'), truncated: true })
  return { files }
}

module.exports = { git, diff, parseDiff }
