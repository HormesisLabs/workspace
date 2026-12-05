'use strict'
/**
 * 553 renderer-idle rig: preloaded into the rig app's MAIN process (NODE_OPTIONS --require), after the delivery soak's
 * window guard (RIG_WINDOW_JS, which keeps every window invisible and unfocused). Silences the app (no OS notification,
 * no beep, every web contents muted), then adds three things:
 *   - RIG_STATUS: the main window's renderer pid, written once the page has loaded;
 *   - an IPC census, ON only while the file RIG_CENSUS_ON exists: every main→renderer send and every renderer→main
 *     send/invoke (with the invoke's reply), counted per channel with its JSON size, written to RIG_CENSUS each second;
 *   - a clean exit when the file RIG_QUIT appears (app.exit: no quit sheet for busy agents).
 * The census measures with JSON.stringify, which costs MAIN time; the CPU passes run with it off.
 */
const fs = require('fs')
const statusPath = process.env.RIG_STATUS
const censusPath = process.env.RIG_CENSUS
const censusOn = process.env.RIG_CENSUS_ON
const quitPath = process.env.RIG_QUIT
const rigAx = process.env.RIG_AX
for (const k of ['RIG_STATUS', 'RIG_CENSUS', 'RIG_CENSUS_ON', 'RIG_QUIT', 'RIG_AX']) delete process.env[k]

const census = { since: 0, out: {}, in: {}, reply: {} }
const sizeOf = (args) => { try { const s = JSON.stringify(args); return s === undefined ? 0 : s.length } catch { return -1 } }
let on = false
function count(dir, channel, args) {
  if (!on) return
  const row = census[dir][channel] ?? (census[dir][channel] = { n: 0, bytes: 0, max: 0 })
  const b = sizeOf(args)
  row.n++
  row.bytes += b
  if (b > row.max) row.max = b
}

function install() {
  let electron
  try { electron = require('electron') } catch { electron = null }
  if (!electron || typeof electron !== 'object' || !electron.app) { setImmediate(install); return }
  const { app, ipcMain } = electron
  // 553 experiment: what an active macOS accessibility client (VoiceOver, many window/text utilities) turns on.
  if (rigAx === '1') app.whenReady().then(() => { try { app.setAccessibilitySupportEnabled(true) } catch { /* old Electron */ } })
  // Silence (the agent, 31 Oct: rig launches beeped on the founder's Mac). The product's own HW_SILENT=1 (set by rig.mjs)
  // covers a patched build; these stubs also silence an unpatched base build: no OS notification, no window audio.
  try { electron.Notification.isSupported = () => false } catch { /* read-only in some versions */ }
  try { electron.Notification.prototype.show = function () {} } catch { /* idem */ }
  try { electron.shell.beep = () => {} } catch { /* idem */ }
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, fn) => handle(channel, async (e, ...args) => {
    const r = await fn(e, ...args)
    count('reply', channel, r)
    return r
  })
  app.on('web-contents-created', (_e, wc) => {
    try { wc.setAudioMuted(true) } catch { /* torn down */ }
    const send = wc.send.bind(wc)
    wc.send = (channel, ...args) => { count('out', channel, args); return send(channel, ...args) }
    wc.on('ipc-message', (_ev, channel, ...args) => count('in', channel, args))
    wc.on('ipc-message-sync', (_ev, channel, ...args) => count('in', channel, args))
    wc.on('-ipc-invoke', (_ev, _internal, channel, args) => count('in', channel, args))
    wc.on('did-finish-load', () => {
      try {
        if (statusPath && wc.getType() === 'window') {
          const prev = (() => { try { return JSON.parse(fs.readFileSync(statusPath, 'utf8')) } catch { return { renderers: [] } } })()
          prev.renderers = [...(prev.renderers || []), { pid: wc.getOSProcessId(), url: wc.getURL().slice(0, 200), at: Date.now(), muted: wc.isAudioMuted(), notifications: electron.Notification.isSupported() }]
          fs.writeFileSync(statusPath, JSON.stringify(prev))
        }
      } catch { /* status is best effort; the rig fails without it */ }
    })
  })
  setInterval(() => {
    try {
      if (quitPath && fs.existsSync(quitPath)) { app.exit(0); return }
      const want = !!censusOn && fs.existsSync(censusOn)
      if (want && !on) { census.since = Date.now(); census.out = {}; census.in = {}; census.reply = {} }
      on = want
      if (on && censusPath) fs.writeFileSync(censusPath, JSON.stringify({ ...census, at: Date.now() }))
    } catch { /* next tick */ }
  }, 1000).unref()
}
setImmediate(install)
