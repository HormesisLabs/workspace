import { app, BrowserWindow, dialog, shell } from 'electron'
import { readFileSync } from 'fs'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { Session } from 'node:inspector'
import type { MenuPorts } from './app-menu'
import { endedRecording, ownedConnection, type ProfilePorts, type ProtocolSend, type Recorder, type Recording } from './perf-profile'

/** 426: the Electron side of perf-profile.ts. */

/** The main process, sampled in-process: no port is opened and nothing attaches from outside. */
const mainRecorder: Recorder = (gone) => {
  const session = new Session()
  session.connect()
  const post: ProtocolSend = (method, params) => new Promise((resolve, reject) => {
    session.post(method as 'Debugger.getScriptSource', params as { scriptId: string }, (err: Error | null, result?: unknown) => (err ? reject(err) : resolve(result)))
  })
  return sampling(ownedConnection(post, () => session.disconnect(), gone))
}

/** The window's page through its own debugger connection (it fails if developer tools hold that connection). */
function windowRecorder(win: BrowserWindow): Recorder {
  return async (gone) => {
    const dbg = win.webContents.debugger
    dbg.attach('1.3')
    return sampling(ownedConnection((method, params) => dbg.sendCommand(method, params), () => dbg.detach(), gone))
  }
}

/**
 * Sampling on a connection this run owns. The connection is ended when a command fails, when the recording is closed,
 * or when the run lets go of it with a command still unanswered; after that nothing is sent on it (`ownedConnection`).
 */
async function sampling(own: { send: ProtocolSend; end(): void }): Promise<() => Promise<Recording>> {
  try {
    await own.send('Profiler.enable')
    await own.send('Profiler.start')
  } catch (err) {
    own.end()
    throw err
  }
  return async () => {
    try {
      return endedRecording(((await own.send('Profiler.stop')) as { profile: unknown }).profile, own.send, own.end)
    } catch (err) {
      own.end()
      throw err
    }
  }
}

/** The text of Node's and Electron's own modules, by name. Not readable: none is verified, and they read "(other)". */
function builtinTexts(): Record<string, unknown> {
  try {
    return (process as unknown as { binding(name: string): Record<string, unknown> }).binding('natives')
  } catch {
    return {}
  }
}

export function profilePorts(menu: Pick<MenuPorts, 'messageBox' | 'warn'>): ProfilePorts {
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null
  const builtins = builtinTexts()
  return {
    main: mainRecorder,
    window: win ? windowRecorder(win) : null,
    // What the app really is, asked of the app and the disk: what a profile says about itself is not believed.
    origin: {
      appPath: app.getAppPath(),
      fileText: (path) => { try { return readFileSync(path, 'utf8') } catch { return null } },
      builtinText: (name) => { const text = Object.hasOwn(builtins, name) ? builtins[name] : null; return typeof text === 'string' ? text : null },
    },
    wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms) }),
    now: () => new Date(),
    messageBox: menu.messageBox,
    async chooseFolder(opts) {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null
      const o = { title: opts.title, properties: ['openDirectory' as const, 'createDirectory' as const] }
      const r = parent ? await dialog.showOpenDialog(parent, o) : await dialog.showOpenDialog(o)
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
    },
    writeFile: (path, text) => writeFile(path, text, 'utf8'),
    join,
    reveal: (path) => shell.showItemInFolder(path),
    warn: menu.warn,
  }
}
