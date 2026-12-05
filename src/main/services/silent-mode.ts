/**
 * 553 (the agent, 31 Oct): a rig or test instance must make no sound on the founder's Mac. With `HW_SILENT=1` in its
 * environment the app posts no native notifications (each one plays the system sound: toast.ts `silent: false`) and
 * every window's audio is muted (the in-app toast chime is an AudioContext in the renderer). In-app toasts still show.
 * Read at call time, so a test can flip it; nothing else changes.
 */
export const SILENT_ENV = 'HW_SILENT'

export function isSilentMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SILENT_ENV] === '1'
}

interface MutableWindow { webContents: { setAudioMuted(muted: boolean): void } }
interface WindowSource { on(event: 'browser-window-created', fn: (e: unknown, win: MutableWindow) => void): unknown }

/** Mute every window created from now on, when silent. Returns whether it installed. */
export function installSilentWindows(app: WindowSource, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isSilentMode(env)) return false
  app.on('browser-window-created', (_e, win) => {
    try { win.webContents.setAudioMuted(true) } catch { /* a window torn down mid-create makes no sound */ }
  })
  return true
}
