import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { BUG_REPORT_ADDRESS, bugReportClipboard, bugReportMailto, diagnosticsText, type BugFacts, type Diagnostics } from '../../shared/bug-report'
import { appMenuTemplate, copyBugReport, helpItems, reportBug, saveDiagnostics, type MenuPorts } from './app-menu'

/**
 * 401: the application menu and Help → Report a bug… / Copy bug report details / Save diagnostics…. Electron is behind
 * MenuPorts, so these run the real flows: what is opened, copied, shown and written, and in which order.
 */
const facts: BugFacts = { version: '1.0.0', platform: 'darwin', osVersion: '15.5', chip: 'Apple M3 Pro', arch: 'arm64' }
const diag: Diagnostics = { ...facts, memoryGb: 36, cores: 12, translated: false, uptimeMinutes: 5, windows: 1, flags: ['hostHealth'] }

function rig(o: { box?: number[]; save?: string | null; open?: 'ok' | 'fail'; write?: 'ok' | 'fail' } = {}) {
  const calls: string[] = []
  const boxes: Array<{ message: string; detail?: string; buttons: string[] }> = []
  const answers = [...(o.box ?? [])]
  const ports: MenuPorts = {
    facts: () => facts,
    diagnostics: () => diag,
    openExternal: vi.fn(async (url: string) => { calls.push(`open ${url}`); if (o.open === 'fail') throw new Error('no handler') }),
    copy: vi.fn((text: string) => { calls.push(`copy ${text}`) }),
    messageBox: vi.fn(async (opts) => { calls.push(`box ${opts.message}`); boxes.push(opts); return answers.shift() ?? 0 }),
    saveDialog: vi.fn(async (opts) => { calls.push(`saveDialog ${opts.defaultPath}`); return o.save === undefined ? '/chosen/diag.txt' : o.save }),
    writeFile: vi.fn(async (path: string, text: string) => { calls.push(`write ${path} ${text.length}`); if (o.write === 'fail') throw new Error('EACCES: /chosen/diag.txt') }),
    reveal: vi.fn((path: string) => { calls.push(`reveal ${path}`) }),
    warn: vi.fn(),
  }
  return { ports, calls, boxes }
}

describe('401: application menu', () => {
  it('macOS: the standard menus by role, then our Help', () => {
    const t = appMenuTemplate('darwin', rig().ports)
    expect(t.map((m) => m.role)).toEqual(['appMenu', 'fileMenu', 'editMenu', 'viewMenu', 'windowMenu', 'help'])
    expect((t.at(-1)!.submenu as Array<{ label: string }>).map((i) => i.label)).toEqual(['Report a bug…', 'Tell us what happened…', 'Copy bug report details', 'Save diagnostics…'])
  })

  it('Windows and Linux: the same without the app menu', () => {
    for (const platform of ['win32', 'linux']) {
      expect(appMenuTemplate(platform, rig().ports).map((m) => m.role)).toEqual(['fileMenu', 'editMenu', 'viewMenu', 'windowMenu', 'help'])
    }
  })

  it('no Help item leads to a website', () => {
    const src = readFileSync(resolve('src/main/services/app-menu.ts'), 'utf8') + readFileSync(resolve('src/main/services/app-menu-host.ts'), 'utf8')
    expect(src).not.toMatch(/https?:\/\//)
    expect(src).not.toMatch(/\bfetch\(|net\.request|\bhttps?\.request/)
  })

  it('a menu click that throws is logged, not thrown', async () => {
    const { ports } = rig()
    ports.facts = () => { throw new Error('boom') }
    const click = helpItems(ports)[0].click as () => void
    expect(() => click()).not.toThrow()
    await vi.waitFor(() => expect(ports.warn).toHaveBeenCalled())
  })
})

describe('401: Report a bug…', () => {
  it('opens the mail draft and does nothing else: no window, no clipboard, no file', async () => {
    const { ports, calls } = rig()
    expect(await reportBug(ports)).toBe('mail')
    expect(calls).toEqual([`open ${bugReportMailto(facts)}`])
  })

  it('Tell us what happened opens the same mail draft, never sends it', async () => {
    const { ports, calls } = rig()
    const click = helpItems(ports).find(item => item.label === 'Tell us what happened…')!.click as () => void
    click()
    await vi.waitFor(() => expect(calls).toEqual([`open ${bugReportMailto(facts)}`]))
  })

  it('no mail program: the report goes to the clipboard and one notice names the address', async () => {
    const { ports, calls, boxes } = rig({ open: 'fail' })
    expect(await reportBug(ports)).toBe('clipboard')
    expect(calls.slice(1)).toEqual([`copy ${bugReportClipboard(facts)}`, 'box Could not open a mail program'])
    expect(boxes[0].detail).toContain(BUG_REPORT_ADDRESS)
  })

  it('Copy bug report details copies the same report and says where to send it', async () => {
    const { ports, calls, boxes } = rig()
    await copyBugReport(ports)
    expect(calls).toEqual([`copy ${bugReportClipboard(facts)}`, 'box Bug report details copied'])
    expect(boxes[0].detail).toContain(BUG_REPORT_ADDRESS)
  })
})

describe('401: Save diagnostics…', () => {
  it('shows the whole file first, then asks where, then writes exactly that text and reveals it', async () => {
    const { ports, calls, boxes } = rig({ box: [0] })
    expect(await saveDiagnostics(ports)).toBe('saved')
    const text = diagnosticsText(diag)
    expect(boxes[0]).toMatchObject({ detail: text, buttons: ['Save…', 'Copy', 'Cancel'], cancelId: 2 })
    expect(calls).toEqual(['box Diagnostics: this is the whole file', 'saveDialog hormesis-workspace-diagnostics.txt', `write /chosen/diag.txt ${text.length}`, 'reveal /chosen/diag.txt'])
    expect(ports.writeFile).toHaveBeenCalledWith('/chosen/diag.txt', text)
  })

  it('Cancel on the preview: no save dialog, nothing written or copied', async () => {
    const { ports, calls } = rig({ box: [2] })
    expect(await saveDiagnostics(ports)).toBe('cancelled')
    expect(calls).toEqual(['box Diagnostics: this is the whole file'])
  })

  it('Cancel in the save dialog: nothing written', async () => {
    const { ports } = rig({ box: [0], save: null })
    expect(await saveDiagnostics(ports)).toBe('cancelled')
    expect(ports.writeFile).not.toHaveBeenCalled()
    expect(ports.reveal).not.toHaveBeenCalled()
  })

  it('Copy on the preview copies the file text and writes nothing', async () => {
    const { ports, calls } = rig({ box: [1] })
    expect(await saveDiagnostics(ports)).toBe('copied')
    expect(calls).toEqual(['box Diagnostics: this is the whole file', `copy ${diagnosticsText(diag)}`])
  })

  it('a failed write says so without the path and reveals nothing', async () => {
    const { ports, boxes } = rig({ box: [0], write: 'fail' })
    expect(await saveDiagnostics(ports)).toBe('failed')
    expect(ports.reveal).not.toHaveBeenCalled()
    expect(JSON.stringify(boxes[1])).not.toContain('/chosen')
  })
})

describe('401: wiring', () => {
  it('main sets the menu once, after ready', () => {
    const src = readFileSync(resolve('src/main/index.ts'), 'utf8')
    expect(src.match(/installAppMenu\(\)/g)).toHaveLength(1)
    expect(src.indexOf('installAppMenu()')).toBeGreaterThan(src.indexOf('app.whenReady().then('))
  })

  it('the host reads the four facts from the app and the OS, and logs a failure by error name only', () => {
    const src = readFileSync(resolve('src/main/services/app-menu-host.ts'), 'utf8')
    for (const source of ['app.getVersion()', 'process.platform', 'process.getSystemVersion()', 'process.arch']) expect(src).toContain(source)
    expect(src).not.toMatch(/homedir|userInfo|hostname|getPath\(|process\.env|tabStore|database/)
    expect(src).toMatch(/err instanceof Error \? err\.name : ''/)
  })
})
