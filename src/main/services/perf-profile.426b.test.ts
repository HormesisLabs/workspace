import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetProfileForTests, endedRecording, recordPerformanceProfile, verifiedScripts,
  type ProfileLimits, type ProfileOrigin, type ProfilePorts, type Recording,
} from './perf-profile'

/**
 * 426b: every wait on the window or on a profiler has a time limit, so neither can hold the run for ever. A WINDOW
 * that never answers is recorded around: the main process (where the bursts are hunted) is still saved, and the
 * message says the window was not recorded. A MAIN profiler that never answers ends the run: it stops what it
 * started, says in one plain line that the recording did not finish, and the menu item works again without a restart.
 */
const APP = '/Applications/Hormesis Workspace.app/Contents/Resources/app.asar'
const MAIN_URL = 'file:///Applications/Hormesis%20Workspace.app/Contents/Resources/app.asar/dist/main/index.js'
const MAIN_TEXT = 'function work() {}\n'
const ORIGIN: ProfileOrigin = { appPath: APP, fileText: (path) => (path === `${APP}/dist/main/index.js` ? MAIN_TEXT : null), builtinText: () => null }
const LIMITS: ProfileLimits = { startMs: 30, stopMs: 30, textMs: 30, closeMs: 30 }
const NOT_FINISHED = 'The recording did not finish: the app did not answer in time. Nothing was saved.'
const never = <T>(): Promise<T> => new Promise<T>(() => {})
const raw = (): unknown => ({
  nodes: [{ id: 1, callFrame: { functionName: 'work', url: MAIN_URL, scriptId: '77', lineNumber: 0, columnNumber: 0 } }],
  samples: [1], timeDeltas: [100], startTime: 0, endTime: 100,
})

interface Rig { p: ProfilePorts; log: string[]; boxes: string[]; details: string[]; files: string[] }
/** Ports that answer at once; a test replaces the one call that never answers. */
function rig(): Rig {
  const log: string[] = []
  const boxes: string[] = []
  const details: string[] = []
  const files: string[] = []
  const recorder = (name: string) => async () => {
    log.push(`${name} start`)
    return async (): Promise<Recording> => {
      log.push(`${name} stop`)
      return { profile: raw(), scriptText: async () => MAIN_TEXT, close: async () => { log.push(`${name} close`) } }
    }
  }
  return {
    log, boxes, details, files,
    p: {
      main: recorder('main'), window: recorder('window'), origin: ORIGIN, wait: async () => {}, now: () => new Date('2026-10-13T08:05:09.000Z'),
      messageBox: async (o) => { boxes.push(o.detail ? o.message : `${o.message}|no detail`); details.push(o.detail ?? ''); return 0 }, chooseFolder: async () => '/chosen',
      writeFile: async (_, text) => { files.push(text) }, join: (a, b) => `${a}/${b}`, reveal: () => {}, warn: (message) => { log.push(`warn: ${message}`) },
    },
  }
}
/**
 * The window was silent: the main process is still recorded, sanitised and saved, alone; the result message says in
 * plain words that the window was not recorded; the next click records normally.
 */
async function expectMainAlone(r: Rig): Promise<void> {
  expect(await recordPerformanceProfile(r.p, 60, LIMITS)).toBe('saved')
  expect(r.boxes).toEqual(['Record a 60 s performance profile?', 'The profile is ready'])
  expect(r.details[1]).toContain('Window: not recorded. The window did not answer in time, so only the main process was recorded.')
  expect(r.details[1]).toContain('one file, workspace-main-20261013-080509.cpuprofile,')
  expect(r.details[1]).toContain('100 %  work · app/main/index.js:1')
  expect(r.files).toHaveLength(1)
  expect(r.files[0]).toContain('"url":"app/main/index.js"')
  expect(r.files[0]).not.toContain('Applications')
  const next = rig()
  expect(await recordPerformanceProfile(next.p, 60, LIMITS)).toBe('saved')
  expect(next.files).toHaveLength(2)
}
/** The run did not finish, said so in one line, wrote nothing, and the next click records normally. */
async function expectNotFinished(r: Rig): Promise<void> {
  expect(await recordPerformanceProfile(r.p, 60, LIMITS)).toBe('timed-out')
  expect(r.boxes).toEqual(['Record a 60 s performance profile?', `${NOT_FINISHED}|no detail`])
  expect(r.files).toEqual([])
  const next = rig()
  expect(await recordPerformanceProfile(next.p, 60, LIMITS)).toBe('saved')
  expect(next.files).toHaveLength(2)
}

beforeEach(_resetProfileForTests)

describe('426b: a window that never answers: the main process is recorded and saved all the same', { timeout: 3000 }, () => {
  it('when asked to start', async () => {
    const r = rig()
    r.p.window = () => never()
    await expectMainAlone(r)
    // r4: the main process is started only after the window's start has run out.
    expect(r.log).toEqual(['warn: profile: the window recorder did not start', 'main start', 'main stop', 'main close'])
  })

  it('when asked to stop', async () => {
    const r = rig()
    r.p.window = async () => { r.log.push('window start'); return () => never() }
    await expectMainAlone(r)
    // r4: the main process had stopped sampling before the window was asked.
    expect(r.log).toEqual(['window start', 'main start', 'main stop', 'warn: profile: the window recorder did not stop', 'main close'])
  })

  it('when asked for a script\'s text (the window is closed, and none of what it sampled is kept), and when asked to close', async () => {
    const text = rig()
    text.p.window = async () => async () => ({ profile: raw(), scriptText: () => never(), close: async () => { text.log.push('window close') } })
    await expectMainAlone(text)
    expect(text.log).toEqual(['main start', 'main stop', 'window close', 'warn: profile: the window recorder did not stop', 'main close'])

    // A close that never answers costs its own limit and a warning, not the recording.
    const close = rig()
    close.p.window = async () => async () => ({ profile: raw(), scriptText: async () => MAIN_TEXT, close: () => never() })
    expect(await recordPerformanceProfile(close.p, 60, LIMITS)).toBe('saved')
    expect(close.log).toContain('warn: profile: a recorder did not close')
    expect(close.files).toHaveLength(2)
  })

  it('a start that answers after the limit is not left sampling: it is stopped and closed when it arrives', async () => {
    const r = rig()
    let arrive: (stop: () => Promise<Recording>) => void = () => {}
    r.p.window = () => new Promise((resolve) => { arrive = resolve })
    await expectMainAlone(r)
    const late: string[] = []
    arrive(async () => { late.push('stop'); return { profile: raw(), scriptText: async () => MAIN_TEXT, close: async () => { late.push('close') } } })
    await vi.waitFor(() => expect(late).toEqual(['stop', 'close']))
  })
})

describe('426b: a main-process profiler that never answers', { timeout: 3000 }, () => {
  it('when asked to start: the window, already started, is stopped and closed', async () => {
    const r = rig()
    r.p.main = () => never()
    await expectNotFinished(r)
    expect(r.log).toEqual(['window start', 'warn: profile: the recording failed', 'window stop', 'window close'])
  })

  it('when asked to stop: the window is stopped and closed', async () => {
    const r = rig()
    r.p.main = async () => { r.log.push('main start'); return () => never() }
    await expectNotFinished(r)
    expect(r.log).toEqual(['window start', 'main start', 'warn: profile: the recording failed', 'window stop', 'window close'])
  })

  it('while the message is up the recorder is still held; after it, it is free', async () => {
    const r = rig()
    r.p.main = () => never()
    let dismiss: (n: number) => void = () => {}
    r.p.messageBox = (o) => (o.message === NOT_FINISHED ? new Promise<number>((resolve) => { dismiss = resolve }) : Promise.resolve(0))
    const running = recordPerformanceProfile(r.p, 60, LIMITS)
    await vi.waitFor(() => expect(r.log).toContain('warn: profile: the recording failed'))
    expect(await recordPerformanceProfile(rig().p, 60, LIMITS)).toBe('busy')
    dismiss(0)
    expect(await running).toBe('timed-out')
    expect(await recordPerformanceProfile(rig().p, 60, LIMITS)).toBe('saved')
  })
})

describe('426b: the protocol connection', { timeout: 3000 }, () => {
  it('a text fetch that times out is not taken for "this script is not the app\'s": it ends the run', async () => {
    await expect(verifiedScripts(raw(), () => never(), ORIGIN, 30)).rejects.toThrow('did not answer in time')
    // Any other failure to read a script still only means that script is not verified.
    expect((await verifiedScripts(raw(), async () => { throw new Error('no such script') }, ORIGIN, 30)).size).toBe(0)
  })

  it('a debugger that never answers when switched off: the connection is ended all the same', async () => {
    let ended = 0
    const send = (method: string): Promise<unknown> => (method === 'Debugger.disable' ? never() : Promise.resolve({ scriptSource: MAIN_TEXT }))
    const taken = endedRecording(raw(), send, () => { ended++ }, 30)
    expect(await taken.scriptText('77')).toBe(MAIN_TEXT)
    await expect(taken.close()).rejects.toThrow('did not answer in time')
    expect(ended).toBe(1)
  })

  it('a run that answers in time leaves no timer behind and is not slowed by the limits', async () => {
    vi.useFakeTimers()
    try {
      const r = rig()
      expect(await recordPerformanceProfile(r.p, 60, { startMs: 60_000, stopMs: 60_000, textMs: 60_000, closeMs: 60_000 })).toBe('saved')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
