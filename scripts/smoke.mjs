// Uygulamayı gerçekten açar: terminal çalışıyor mu, çok terminal birlikte kapanınca çökme var mı (0.1.3'teki hata)?
// O çökme zamanlamaya bağlıdır, bu test onu her seferinde yakalamaz; sıralı kapanışı kesin denetleyen src/kill.test.js'tir.
// node scripts/smoke.mjs                 geliştirme sürümü
// node scripts/smoke.mjs <Kokpit.exe>    kurulu sürüm
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const ROUNDS = 8
const PANES = 10
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const root = path.join(import.meta.dirname, '..')
const [exe, ...pre] = process.argv[2] ? [path.resolve(process.argv[2])] : [createRequire(import.meta.url)('electron'), root]
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kokpit-smoke-'))
const app = spawn(exe, [...pre, '--remote-debugging-port=0', `--user-data-dir=${data}`], { stdio: 'inherit' })
const exited = new Promise((done) => app.on('exit', done))

function finish(error) {
  if (app.exitCode === null) spawnSync('taskkill', ['/pid', String(app.pid), '/t', '/f'])
  console.log(error ? `BAŞARISIZ: ${error}` : 'SAĞLAM')
  process.exit(error ? 1 : 0)
}
process.on('uncaughtException', (e) => finish(e.message)) // en üstteki await'lerin hatası da buraya düşer
setTimeout(() => finish('süre doldu; uygulama takıldı ya da çökme penceresi açtı'), 120_000)
exited.then((code) => { if (!closing) finish(`uygulama kendiliğinden kapandı, kod ${code}`) })
let closing = false

async function until(what, check, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const value = await check()
    if (value) return value
  }
  throw new Error(what + ' olmadı')
}

const port = await until('Pencerenin açılması', () => {
  try { return fs.readFileSync(path.join(data, 'DevToolsActivePort'), 'utf8').split('\n')[0] } catch { return null }
})
const page = await until('Sayfanın yüklenmesi', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((done) => { ws.onopen = done })
const waiting = new Map()
ws.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m.result) }
let n = 0
const run = async (expression) => {
  const r = await new Promise((done, fail) => {
    waiting.set(++n, done)
    setTimeout(() => fail(new Error('uygulama 20 saniyedir yanıt vermiyor; çökme penceresi açmış olabilir')), 20_000)
    ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? expression)
  return r.result.value
}
// Dar panelde yazı alt satıra bölünür; satırlar bu yüzden bitişik okunur.
const screens = () => run('[...panes.values()].map(({ term: { cols, rows, buffer: { active: b } } }) => cols + "x" + rows + " " + [...Array(b.length).keys()].map((y) => b.getLine(y).translateToString(true)).join(""))')

await until('Arayüzün hazır olması', () => run("typeof openWorkspace === 'function' && !restoring"))
const cwd = JSON.stringify(data)
for (let round = 1; round <= ROUNDS; round++) {
  await run(`openWorkspace(${cwd}, 'shell')`)
  for (let i = 1; i < PANES; i++) await run(`splitPane('${i % 2 ? 'col' : 'row'}', 'shell')`)
  await until(PANES + ' panel açılması', async () => await run('panes.size') === PANES)
  if (round === 1) {
    // Yazılan satırda 42 geçmez, yalnız çalışan komutun çıktısında geçer.
    await run(`for (const id of panes.keys()) kokpit.input(id, 'echo "smoke$(40+2)"\\r')`)
    const silent = async () => (await screens()).filter((s) => !s.includes('smoke42'))
    await until('Terminallerin yanıtı', async () => !(await silent()).length, 30_000).catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await silent())}`) })
  } else await sleep(1500)
  if (round === ROUNDS) break
  await run('closeWorkspace(workspaces[0])')
  await until('Panellerin kapanması', async () => await run('panes.size') === 0)
  await sleep(1200) // arkada sırayla kapanan terminaller bitsin; çökerse yukarıdaki exit yakalar
  console.log(`tur ${round} tamam`)
}
closing = true
run('window.close()').catch(() => {}) // pencere kapanınca yanıt gelmez
const code = await Promise.race([exited, sleep(15_000).then(() => 'yok')])
finish(code === 0 ? null : `${PANES} terminal açıkken kapanış, çıkış kodu ${code}`)
