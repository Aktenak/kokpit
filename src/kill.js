// node-pty açık terminalleri kilitsiz bir listede tutuyor: ikisi aynı anda ölürse uygulama çöküyor (conpty.cc:106). Bu yüzden sırayla kapatılır.
// shortcut: kendiliğinden aynı anda ölen iki kabuk yine çakışabilir; node-pty düzeltince sıra kaldırılır.
let killing = Promise.resolve()
function killPty(proc) {
  killing = killing.then(() => new Promise((done) => {
    if (proc.exited) return done()
    proc.onExit(done)
    setTimeout(done, 2000) // takılan bir terminal ötekileri bekletmesin
    try { proc.kill() } catch (e) { console.error('terminal kapatılamadı:', e.message); done() }
  }))
  return killing
}

module.exports = { killPty }
