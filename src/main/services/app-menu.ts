import type { MenuItemConstructorOptions } from 'electron'
import { BUG_REPORT_ADDRESS, DIAGNOSTICS_FILE_NAME, bugReportClipboard, bugReportMailto, diagnosticsText, type BugFacts, type Diagnostics } from '../../shared/bug-report'

/**
 * The application menu (401). Until this lane the app set none, so Electron's default showed: app, File, Edit, View,
 * Window and no Help at all (probed in Electron 42). The template below is that default's standard roles (same items
 * and shortcuts) plus a Help menu: Report a bug…, Copy bug report details, Save diagnostics….
 *
 * All three run in the main process and need no window, so they work when the renderer is blank. Nothing here makes a
 * network request: the report leaves only when the user sends the draft from their own mail program.
 * Electron is behind `MenuPorts` (app-menu-host.ts) so the flows are tested without it.
 */
export interface MenuPorts {
  facts(): BugFacts
  diagnostics(): Diagnostics
  openExternal(url: string): Promise<void>
  copy(text: string): void
  messageBox(opts: { message: string; detail?: string; buttons: string[]; defaultId?: number; cancelId?: number }): Promise<number>
  saveDialog(opts: { title: string; defaultPath: string }): Promise<string | null>
  writeFile(path: string, text: string): Promise<void>
  reveal(path: string): void
  warn(message: string, err?: unknown): void
  /** 426: record a performance profile (perf-profile.ts). Present in founder builds only: no port, no menu item. */
  recordProfile?(): Promise<unknown>
}

/** Help → Report a bug…: the draft in the user's mail program. No mail program: the report goes to the clipboard. */
export async function reportBug(p: MenuPorts): Promise<'mail' | 'clipboard'> {
  const facts = p.facts()
  try {
    await p.openExternal(bugReportMailto(facts))
    return 'mail'
  } catch (err) {
    p.warn('bug report: the mail link did not open', err)
    p.copy(bugReportClipboard(facts))
    await p.messageBox({
      message: 'Could not open a mail program',
      detail: `The report details are on your clipboard. Paste them into a message to ${BUG_REPORT_ADDRESS}.`,
      buttons: ['OK'],
    })
    return 'clipboard'
  }
}

/** Help → Copy bug report details. */
export async function copyBugReport(p: MenuPorts): Promise<void> {
  p.copy(bugReportClipboard(p.facts()))
  await p.messageBox({
    message: 'Bug report details copied',
    detail: `Paste them into a message to ${BUG_REPORT_ADDRESS} and describe what happened.`,
    buttons: ['OK'],
  })
}

/** Help → Save diagnostics…: the file's whole text is shown first; it is written only where the user then chooses. */
export async function saveDiagnostics(p: MenuPorts): Promise<'saved' | 'copied' | 'cancelled' | 'failed'> {
  const text = diagnosticsText(p.diagnostics())
  const choice = await p.messageBox({
    message: 'Diagnostics: this is the whole file',
    detail: text,
    buttons: ['Save…', 'Copy', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
  })
  if (choice === 1) { p.copy(text); return 'copied' }
  if (choice !== 0) return 'cancelled'
  const path = await p.saveDialog({ title: 'Save diagnostics', defaultPath: DIAGNOSTICS_FILE_NAME })
  if (!path) return 'cancelled'
  try {
    await p.writeFile(path, text)
  } catch (err) {
    p.warn('diagnostics: the file could not be written', err)
    await p.messageBox({ message: 'The diagnostics file could not be saved', detail: 'Choose another folder, or use Copy.', buttons: ['OK'] })
    return 'failed'
  }
  p.reveal(path)
  return 'saved'
}

export function helpItems(p: MenuPorts): MenuItemConstructorOptions[] {
  const run = (what: string, fn: (p: MenuPorts) => Promise<unknown>) => (): void => { void fn(p).catch((err) => p.warn(`${what} failed`, err)) }
  return [
    { label: 'Report a bug…', click: run('report a bug', reportBug) },
    { label: 'Tell us what happened…', click: run('send feedback', reportBug) },
    { label: 'Copy bug report details', click: run('copy bug report', copyBugReport) },
    { label: 'Save diagnostics…', click: run('save diagnostics', saveDiagnostics) },
    ...(p.recordProfile ? [
      { type: 'separator' } as MenuItemConstructorOptions,
      { label: 'Record a 60 s performance profile…', click: run('record a profile', (ports) => ports.recordProfile!()) },
    ] : []),
  ]
}

/** Electron's default menus by role (the app menu exists on macOS only), then Help. */
export function appMenuTemplate(platform: string, p: MenuPorts): MenuItemConstructorOptions[] {
  return [
    ...(platform === 'darwin' ? [{ role: 'appMenu' } as MenuItemConstructorOptions] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    { role: 'help', submenu: helpItems(p) },
  ]
}
