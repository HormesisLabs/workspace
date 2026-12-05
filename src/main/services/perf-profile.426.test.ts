import { beforeEach, describe, expect, it, vi } from 'vitest'
import { helpItems, type MenuPorts } from './app-menu'
import {
  _resetProfileForTests, claimedScript, profileFileNames, profileSummary, recordPerformanceProfile, sanitizeProfile, verifiedScripts,
  type CpuProfile, type ProfileOrigin, type ProfilePorts, type Recording,
} from './perf-profile'

/**
 * 426: Help → "Record a 60 s performance profile…" (founder builds only). The flow runs against fake ports: what is
 * asked, when the recorders start and stop, what is written and where, and that a file holds only names and timings.
 */
const SECRET = 'sk_' + 'live_51HxSECRETSECRETSECRET'
const HOME = '/Users/founder/Work/HormesisLabs'
/** The running app (r2, r3): its folder and the text of the files it ships. A script is the app's when its text is that text. */
const APP = '/Applications/Hormesis Workspace.app/Contents/Resources/app.asar'
const MAIN_TEXT = 'function detectAgentDialog(screen) { return screen }\n'
const FILES: Record<string, string> = {
  [`${APP}/dist/main/index.js`]: MAIN_TEXT,
  [`${APP}/dist/renderer/assets/index-B1x2.js`]: 'function render() {}\n',
  [`${APP}.unpacked/node_modules/node-pty/lib/terminal.js`]: 'function spawn() {}\n',
}
const ORIGIN: ProfileOrigin = { appPath: APP, fileText: (path) => FILES[path] ?? null, builtinText: (name) => (name === 'internal/timers' ? 'function processTimers() {}\n' : null) }
/** What V8 holds for each script id of `raw()`: 12 is the app's main script, 99 a widget of the user's. */
const V8_TEXT: Record<string, string> = { 12: MAIN_TEXT, 99: 'function userWidget() {}\n' }
const scriptText = async (scriptId: string): Promise<string | null> => V8_TEXT[scriptId] ?? null

/** A recorder's raw profile, with things a file must NOT keep: machine paths and fields that are not names or timings. */
function raw(): unknown {
  return {
    startTime: 1000, endTime: 61_000_000,
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, hitCount: 0, children: [2, 3, 4] },
      { id: 2, callFrame: { functionName: '(idle)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, hitCount: 3 },
      { id: 3, callFrame: { functionName: 'detectAgentDialog', scriptId: '12', url: 'file:///Applications/Hormesis%20Workspace.app/Contents/Resources/app.asar/dist/main/index.js', lineNumber: 10091, columnNumber: 28 }, hitCount: 5, positionTicks: [{ line: 10093, ticks: 5 }] },
      { id: 4, callFrame: { functionName: 'userWidget', scriptId: '99', url: `file://${HOME}/widgets/secret-plan.js?token=${SECRET}`, lineNumber: 3, columnNumber: 1 }, hitCount: 2 },
    ],
    samples: [2, 3, 3, 4, 2, 3, 3, 3, 4, 2],
    timeDeltas: [100, 100, 100, 100, 100, 100, 100, 100, 100, 100],
    environment: { HOME, TOKEN: SECRET },
  }
}

interface Rig { ports: ProfilePorts; log: string[]; boxes: Parameters<ProfilePorts['messageBox']>[0][]; files: Map<string, string>; answers: number[]; folder: string | null; release: () => void }
function rig(opts: { window?: 'ok' | 'none' | 'fails'; folder?: string | null; answers?: number[]; hold?: boolean } = {}): Rig {
  const log: string[] = []
  const boxes: Rig['boxes'] = []
  const files = new Map<string, string>()
  const answers = [...(opts.answers ?? [0, 0])]
  let release: () => void = () => {}
  const held = opts.hold ? new Promise<void>((r) => { release = r }) : Promise.resolve()
  const recorder = (name: string, fail = false) => async () => {
    if (fail) throw new Error(`cannot attach in ${HOME}`)
    log.push(`${name} start`)
    return async (): Promise<Recording> => { log.push(`${name} stop`); return { profile: raw(), scriptText, close: async () => { log.push(`${name} close`) } } }
  }
  const r: Rig = {
    log, boxes, files, answers, folder: opts.folder === undefined ? '/chosen/folder' : opts.folder, release: () => release(),
    ports: {
      main: recorder('main'),
      window: opts.window === 'none' ? null : recorder('window', opts.window === 'fails'),
      origin: ORIGIN,
      wait: async (ms) => { log.push(`wait ${ms}`); await held },
      now: () => new Date('2026-10-13T08:05:09.000Z'),
      messageBox: async (o) => { boxes.push(o); log.push(`box: ${o.message}`); return answers.shift() ?? 0 },
      chooseFolder: async () => { log.push('choose folder'); return r.folder },
      writeFile: async (path, text) => { log.push(`write ${path}`); files.set(path, text) },
      join: (dir, name) => `${dir}/${name}`,
      reveal: (path) => { log.push(`reveal ${path}`) },
      warn: (message) => { log.push(`warn: ${message}`) },
    },
  }
  return r
}

beforeEach(() => _resetProfileForTests())

describe('426: the menu item', () => {
  const menu = (recordProfile?: () => Promise<unknown>): MenuPorts => ({
    facts: () => ({ version: '1', platform: 'darwin', osVersion: '26', chip: 'Apple M4', arch: 'arm64' }),
    diagnostics: () => { throw new Error('unused') }, openExternal: async () => {}, copy: () => {}, messageBox: async () => 0,
    saveDialog: async () => null, writeFile: async () => {}, reveal: () => {}, warn: () => {}, ...(recordProfile ? { recordProfile } : {}),
  })

  it('a public build (no recorder port) has feedback and diagnostics but no recorder', () => {
    expect(helpItems(menu()).map((i) => i.label)).toEqual(['Report a bug…', 'Tell us what happened…', 'Copy bug report details', 'Save diagnostics…'])
  })

  it('a founder build adds it after a separator, and a click runs the recorder', () => {
    const record = vi.fn(async () => 'saved')
    const items = helpItems(menu(record))
    expect(items.map((i) => i.label ?? i.type)).toEqual(['Report a bug…', 'Tell us what happened…', 'Copy bug report details', 'Save diagnostics…', 'separator', 'Record a 60 s performance profile…'])
    ;(items.find((i) => i.label === 'Record a 60 s performance profile…')!.click as () => void)()
    expect(record).toHaveBeenCalledTimes(1)
  })
})

describe('426: recording', () => {
  it('asks first, saying what the files hold; Cancel records nothing', async () => {
    const r = rig({ answers: [1] })
    expect(await recordPerformanceProfile(r.ports)).toBe('cancelled')
    expect(r.log).toEqual(['box: Record a 60 s performance profile?'])
    expect(r.boxes[0].buttons).toEqual(['Record', 'Cancel'])
    expect(r.boxes[0].detail).toContain('function names, the names of the app\'s own script files with line numbers, and timings')
    expect(r.boxes[0].detail).toContain('no terminal output, no file contents, no messages, no keys and no folder names')
    expect(r.boxes[0].detail).toContain('Nothing is sent anywhere.')
  })

  it('records main and the window for 60 s, shows what it found, and writes two files only where he chooses', async () => {
    const r = rig()
    expect(await recordPerformanceProfile(r.ports)).toBe('saved')
    expect(r.log).toEqual([
      // r4: the window is started first, and the main process stops sampling first.
      'box: Record a 60 s performance profile?', 'window start', 'main start', 'wait 60000', 'main stop', 'window stop', 'window close', 'main close',
      'box: The profile is ready', 'choose folder',
      'write /chosen/folder/workspace-main-20261013-080509.cpuprofile', 'write /chosen/folder/workspace-window-20261013-080509.cpuprofile',
      'reveal /chosen/folder/workspace-main-20261013-080509.cpuprofile',
    ])
    const ready = r.boxes[1]
    expect(ready.buttons).toEqual(['Save…', 'Discard'])
    expect(ready.detail).toContain('Main process: busy 70 % of 0 s')
    expect(ready.detail).toContain('50 %  detectAgentDialog · app/main/index.js:10092')
    expect(ready.detail).toContain('two files, workspace-main-20261013-080509.cpuprofile and workspace-window-20261013-080509.cpuprofile,')
    expect(ready.detail).toContain('no terminal output, no file contents')
  })

  it('what is shown and what is written holds no machine path, no query, and none of the profile\'s other fields', async () => {
    const r = rig()
    await recordPerformanceProfile(r.ports)
    const everything = JSON.stringify([...r.files.values(), r.boxes])
    for (const part of [SECRET, '/Users/', 'founder', 'HormesisLabs', '/Applications', 'widgets', 'token', 'environment', 'TOKEN', 'userWidget', 'secret-plan']) expect(everything, part).not.toContain(part)
    const saved = JSON.parse(r.files.get('/chosen/folder/workspace-main-20261013-080509.cpuprofile')!) as CpuProfile
    expect(Object.keys(saved).sort()).toEqual(['endTime', 'nodes', 'samples', 'startTime', 'timeDeltas'])
    expect(saved.nodes.map((n) => n.callFrame.url)).toEqual(['', '', 'app/main/index.js', ''])
    expect(saved.nodes.map((n) => n.callFrame.functionName)).toEqual(['(root)', '(idle)', 'detectAgentDialog', '(other)'])
    expect(saved.nodes[2]).toEqual({ id: 3, callFrame: { functionName: 'detectAgentDialog', scriptId: '12', url: 'app/main/index.js', lineNumber: 10091, columnNumber: 28 }, hitCount: 5, positionTicks: [{ line: 10093, ticks: 5 }] })
    // Still a profile DevTools can open: every sample names a node, and the deltas are kept.
    expect(saved.samples).toHaveLength(10)
    expect(saved.timeDeltas).toHaveLength(10)
  })

  it('Discard, or no folder chosen, writes nothing', async () => {
    const discard = rig({ answers: [0, 1] })
    expect(await recordPerformanceProfile(discard.ports)).toBe('discarded')
    const noFolder = rig({ folder: null })
    expect(await recordPerformanceProfile(noFolder.ports)).toBe('discarded')
    expect([...discard.files.keys(), ...noFolder.files.keys()]).toEqual([])
    expect(discard.log).not.toContain('choose folder')
  })

  it('a window that cannot be recorded (its developer tools are open): main alone, and the message says so', async () => {
    const r = rig({ window: 'fails' })
    expect(await recordPerformanceProfile(r.ports)).toBe('saved')
    expect(r.log).toContain('warn: profile: the window recorder did not start')
    expect(r.boxes[1].detail).toContain('Window: not recorded. The window could not be recorded (close its developer tools and try again).')
    expect(r.boxes[1].detail).toContain('one file, workspace-main-20261013-080509.cpuprofile,')
    expect([...r.files.keys()]).toEqual(['/chosen/folder/workspace-main-20261013-080509.cpuprofile'])
    expect(JSON.stringify(r.boxes)).not.toContain('HormesisLabs')
  })

  it('no window at all: main alone', async () => {
    const r = rig({ window: 'none' })
    expect(await recordPerformanceProfile(r.ports)).toBe('saved')
    expect(r.boxes[1].detail).toContain('Window: not recorded. There was no window to record.')
    expect(r.files.size).toBe(1)
  })

  it('one recording at a time: a second click while it records does nothing (no message during the minute), and a later click records again', async () => {
    const first = rig({ hold: true })
    const running = recordPerformanceProfile(first.ports)
    await vi.waitFor(() => expect(first.log).toContain('wait 60000'))
    const second = rig()
    expect(await recordPerformanceProfile(second.ports)).toBe('busy')
    expect(second.log).toEqual([])
    first.release()
    expect(await running).toBe('saved')
    expect(await recordPerformanceProfile(rig().ports)).toBe('saved')
  })

  it('a recorder that fails says so, saves nothing, and does not block the next try', async () => {
    const r = rig()
    r.ports.main = async () => { throw new Error('inspector unavailable') }
    expect(await recordPerformanceProfile(r.ports)).toBe('failed')
    expect(r.boxes.at(-1)).toMatchObject({ message: 'The profile could not be recorded', detail: 'Nothing was saved.' })
    expect(r.files.size).toBe(0)
    expect(await recordPerformanceProfile(rig().ports)).toBe('saved')
  })

  it('a file that cannot be written says so', async () => {
    const r = rig()
    r.ports.writeFile = async () => { throw new Error(`EACCES ${HOME}`) }
    expect(await recordPerformanceProfile(r.ports)).toBe('failed')
    expect(r.boxes.at(-1)?.message).toBe('The profile could not be saved')
    expect(JSON.stringify(r.boxes)).not.toContain('HormesisLabs')
  })
})

describe('426: what a file may name', () => {
  it('the app\'s own scripts by their place in the app; a script of any other folder claims nothing', () => {
    const name = (url: unknown): string | undefined => claimedScript(url, ORIGIN)?.name
    expect(name('file:///Applications/Hormesis%20Workspace.app/Contents/Resources/app.asar/dist/main/index.js')).toBe('app/main/index.js')
    expect(name(`${APP}/dist/renderer/assets/index-B1x2.js`)).toBe('app/renderer/assets/index-B1x2.js')
    expect(name(`file://${APP.replace(' ', '%20')}.unpacked/node_modules/node-pty/lib/terminal.js`)).toBe('app/node_modules/node-pty/lib/terminal.js')
    expect(name('node:internal/timers')).toBe('node:internal/timers')
    // r1 named these by their path's ending or by file name: the same shape in another folder is not the app.
    expect(name('file:///private/tmp/hw-291/dist/renderer/assets/index-B1x2.js')).toBeUndefined()
    expect(name('/Users/a/Work/HormesisWorkspace/node_modules/node-pty/lib/terminal.js')).toBeUndefined()
    expect(name(`file://${HOME}/widgets/plan.js?k=${SECRET}`)).toBeUndefined()
    expect(name(`https://user:${SECRET}@example.com/a/b.js`)).toBeUndefined()
    expect(name('/Users/a/My Secret Folder/')).toBeUndefined()
    expect(name('')).toBeUndefined()
    expect(name(undefined)).toBeUndefined()
  })

  it('a damaged profile becomes an empty one, not an error', async () => {
    expect(sanitizeProfile(null)).toEqual({ nodes: [], startTime: 0, endTime: 0, samples: [], timeDeltas: [] })
    const damaged = { nodes: [{ callFrame: { functionName: 7, scriptId: '../x', url: 9 } }], samples: ['a'] }
    expect(sanitizeProfile(damaged, await verifiedScripts(damaged, scriptText, ORIGIN)).nodes[0])
      .toEqual({ id: 0, callFrame: { functionName: '(other)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, hitCount: 0 })
    expect((await verifiedScripts(null, scriptText, ORIGIN)).size).toBe(0)
  })

  it('the summary: busy share and the heaviest functions by their own time', async () => {
    expect(profileSummary(sanitizeProfile(raw(), await verifiedScripts(raw(), scriptText, ORIGIN)))).toEqual({
      seconds: 0, busyPct: 70,
      top: [{ name: 'detectAgentDialog · app/main/index.js:10092', pct: 50 }, { name: '(other)', pct: 20 }],
    })
  })

  it('file names carry the time, nothing else', () => {
    expect(profileFileNames(new Date('2026-10-13T08:05:09.000Z'))).toEqual({ main: 'workspace-main-20261013-080509.cpuprofile', window: 'workspace-window-20261013-080509.cpuprofile' })
  })
})
