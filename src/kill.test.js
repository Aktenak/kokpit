const test = require('node:test')
const assert = require('node:assert/strict')
const { killPty } = require('./kill')

test('terminaller aynı anda değil, sırayla kapanır', async () => {
  let dying = 0
  let most = 0
  const fake = () => {
    const listeners = []
    return {
      onExit: (fn) => listeners.push(fn),
      kill() {
        most = Math.max(most, ++dying)
        setTimeout(() => { dying--; this.exited = true; listeners.forEach((fn) => fn()) }, 5)
      },
    }
  }
  const procs = Array.from({ length: 5 }, fake)
  const gone = { exited: true, kill: () => assert.fail('kapanmış terminal yeniden kapatıldı') }
  await Promise.all([...procs, gone].map(killPty))
  assert.equal(most, 1)
  assert.ok(procs.every((p) => p.exited))
})
