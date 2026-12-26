const { contextBridge, ipcRenderer } = require('electron')

const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, ...args) => fn(...args))
// Electron'un İngilizce ön eki atılır, kullanıcıya yalnız Türkçe mesaj kalır.
const invoke = (...args) => ipcRenderer.invoke(...args).catch((e) => {
  throw new Error(e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, ''))
})

contextBridge.exposeInMainWorld('kokpit', {
  winBuild: Number(process.argv.find((a) => a.startsWith('--win-build='))?.split('=')[1]),
  open: (opts) => invoke('open', opts),
  close: (id) => invoke('close', id),
  closeMany: (ids) => invoke('close-many', ids),
  input: (id, data) => ipcRenderer.send('input', id, data),
  seen: (id) => ipcRenderer.send('seen', id),
  resize: (id, cols, rows) => ipcRenderer.send('resize', id, cols, rows),
  osc: (id, kind, value) => ipcRenderer.send('osc', id, kind, value),
  saved: () => invoke('saved'),
  saveLayout: (layout) => ipcRenderer.send('save-layout', layout),
  git: (cwd) => invoke('git', cwd),
  diff: (cwd) => invoke('diff', cwd),
  update: () => invoke('update'),
  pickFolder: () => invoke('pick-folder'),
  openLink: (url) => ipcRenderer.send('open-link', url),
  onData: on('data'),
  onPane: on('pane'),
  onFocusPane: on('focus-pane'),
})
