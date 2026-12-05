import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetProfileForTests, profileSummary, recordPerformanceProfile, sanitizeProfile, verifiedScripts,
  type ProfileOrigin, type ProfilePorts, type Recording,
} from './perf-profile'

/**
 * 426 r2 (Nils V.'s review of r1, REJECT (2)): his probes (verify/nils-426/nils-426.test.ts) with the ports given the
 * app's origin and recordings, then the ownership of the recorder from the click to the last message. The privacy
 * boundary itself is pinned in perf-profile.426r3.test.ts.
 */
const APP = '/Applications/Hormesis Workspace.app/Contents/Resources/app.asar'
const MAIN_JS = 'file:///Applications/Hormesis%20Workspace.app/Contents/Resources/app.asar/dist/main/index.js'
const MAIN_TEXT = 'function normal() {}\nfunction work() {}\n'
const ORIGIN: ProfileOrigin = { appPath: APP, fileText: (path) => (path === `${APP}/dist/main/index.js` ? MAIN_TEXT : null), builtinText: () => null }
const PRIVATE = /PrivatePerson|PRIVATE_TOKEN|PRIVATE_PROJECT|PRIVATE_SOURCE/

const raw = (name = 'work', url = '', scriptId = '1'): unknown => ({
  nodes: [{ id: 1, callFrame: { functionName: name, url, scriptId, lineNumber: 0, columnNumber: 0 } }],
  samples: [1], timeDeltas: [100], startTime: 0, endTime: 100,
})
/** V8's text per script id: 12 is the app's main script; any other script is somebody else's code. */
const scriptText = async (scriptId: string): Promise<string | null> => (scriptId === '12' ? MAIN_TEXT : 'function work() {}\n')
const recording = (profile: unknown, close: () => Promise<void> = async () => {}): Recording => ({ profile, scriptText, close })

type Box = Parameters<ProfilePorts['messageBox']>[0]
function ports(): { p: ProfilePorts; stop: ReturnType<typeof vi.fn<() => Promise<Recording>>>; boxes: Box[]; files: string[] } {
  const stop = vi.fn(async () => recording(raw()))
  const boxes: Box[] = []
  const files: string[] = []
  const p: ProfilePorts = {
    main: vi.fn(async () => stop), window: null, origin: ORIGIN, wait: async () => {}, now: () => new Date('2026-10-13T08:05:09.000Z'),
    messageBox: async (o) => { boxes.push(o); return 0 }, chooseFolder: async () => '/chosen',
    writeFile: async (_, s) => { files.push(s) }, join: (a, b) => `${a}/${b}`, reveal: () => {}, warn: () => {},
  }
  return { p, stop, boxes, files }
}
const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 10) })

beforeEach(_resetProfileForTests)

describe('426 r2: Nils V.\'s probes', () => {
  it.each([
    ['function name', '/Users/PrivatePerson/project/secret.txt', ''],
    ['URL in function name', 'https://example.test/api?token=PRIVATE_TOKEN', ''],
    ['foreign basename', 'work', 'file:///Users/person/PRIVATE_TOKEN.js'],
    ['spoofed bundle path', 'work', 'https://example.test/dist/renderer/PRIVATE_PROJECT/token_PRIVATE_TOKEN.js'],
    ['data URL', 'work', 'data:text/javascript,PRIVATE_SOURCE'],
  ])('privacy: %s is not exported', async (_, name, url) => {
    const r = ports()
    r.p.main = async () => async () => recording(raw(name, url))
    expect(await recordPerformanceProfile(r.p)).toBe('saved')
    expect(r.files).toHaveLength(1)
    expect(JSON.stringify([r.files, r.boxes])).not.toMatch(PRIVATE)
    expect(r.boxes[1].detail).toContain('100 %  (other)')
  })

  it('two clicks waiting for confirmation cannot start two recorders', async () => {
    const r = ports()
    const answers: ((x: number) => void)[] = []
    const releases: (() => void)[] = []
    r.p.wait = () => new Promise<void>((resolve) => { releases.push(resolve) })
    r.p.messageBox = async (o) => (o.message.startsWith('Record a') ? new Promise<number>((resolve) => { answers.push(resolve) }) : 1)
    const a = recordPerformanceProfile(r.p)
    const b = recordPerformanceProfile(r.p)
    answers.forEach((resolve) => resolve(0))
    await tick()
    const starts = vi.mocked(r.p.main).mock.calls.length
    releases.forEach((resolve) => resolve())
    expect(await Promise.all([a, b])).toEqual(['discarded', 'busy'])
    expect(starts).toBe(1)
    expect(answers).toHaveLength(1)
  })

  it('an interrupted wait stops all acquired recorders, and closes them', async () => {
    const r = ports()
    const closed: string[] = []
    r.stop.mockImplementation(async () => recording(raw(), async () => { closed.push('main') }))
    const stopWindow = vi.fn(async () => recording(raw(), async () => { closed.push('window') }))
    r.p.window = async () => stopWindow
    r.p.wait = async () => { throw new Error('interrupted') }
    expect(await recordPerformanceProfile(r.p)).toBe('failed')
    expect(r.stop).toHaveBeenCalledOnce()
    expect(stopWindow).toHaveBeenCalledOnce()
    // r4: the main process is stopped first (his probe had the window first); both are stopped and closed.
    expect(closed).toEqual(['main', 'window'])
    expect(r.files).toEqual([])
  })

  it('summary also sees sanitized frames', async () => {
    const profile = raw('normal', MAIN_JS, '12')
    expect(JSON.stringify(profileSummary(sanitizeProfile(profile, await verifiedScripts(profile, scriptText, ORIGIN))))).toContain('normal · app/main/index.js:1')
    // His probe gave the sanitiser this path and nothing else: a path alone is not the app.
    expect(JSON.stringify(profileSummary(sanitizeProfile(profile)))).not.toMatch(/normal|index\.js/)
  })
})

describe('426 r2: one run owns the recorder from the click', () => {
  /** Ports whose every message waits for the test: `answer(n)` answers the one that is up. */
  function held(): { p: ProfilePorts; boxes: Box[]; answer: (n: number) => Promise<void>; release: () => void; starts: () => number; files: string[] } {
    const r = ports()
    const pending: ((n: number) => void)[] = []
    let release = (): void => {}
    r.p.messageBox = (o) => { r.boxes.push(o); return new Promise<number>((resolve) => { pending.push(resolve) }) }
    r.p.wait = () => new Promise<void>((resolve) => { release = resolve })
    return {
      p: r.p, boxes: r.boxes, files: r.files, release: () => release(), starts: () => vi.mocked(r.p.main).mock.calls.length,
      answer: async (n) => { pending.shift()?.(n); await tick() },
    }
  }

  it('a click while the question is up, while it records and while the result is up shows nothing and starts nothing', async () => {
    const first = held()
    const running = recordPerformanceProfile(first.p)
    const again = async (): Promise<void> => {
      const second = held()
      expect(await recordPerformanceProfile(second.p)).toBe('busy')
      expect(second.boxes).toEqual([])
      expect(second.starts()).toBe(0)
    }
    await again()
    await first.answer(0)
    expect(first.starts()).toBe(1)
    await again()
    first.release()
    await tick()
    expect(first.boxes.map((b) => b.message)).toEqual(['Record a 60 s performance profile?', 'The profile is ready'])
    await again()
    await first.answer(0)
    expect(await running).toBe('saved')
    expect(first.files).toHaveLength(1)
    expect(await recordPerformanceProfile(ports().p)).toBe('saved')
  })

  it('Cancel, a failed start and a message that cannot be shown each let go of the recorder', async () => {
    const cancel = held()
    const cancelled = recordPerformanceProfile(cancel.p)
    await cancel.answer(1)
    expect(await cancelled).toBe('cancelled')
    expect(cancel.starts()).toBe(0)

    const fails = ports()
    fails.p.main = async () => { throw new Error('inspector unavailable') }
    expect(await recordPerformanceProfile(fails.p)).toBe('failed')

    const noBox = ports()
    noBox.p.messageBox = async () => { throw new Error('no window') }
    await expect(recordPerformanceProfile(noBox.p)).rejects.toThrow('no window')

    expect(await recordPerformanceProfile(ports().p)).toBe('saved')
  })

  it('only the run that took the recorder lets go of it', async () => {
    const stale = held()
    const staleRun = recordPerformanceProfile(stale.p)
    await stale.answer(0)
    _resetProfileForTests() // the recorder is taken away from the first run…
    const current = held()
    const currentRun = recordPerformanceProfile(current.p) // …and a second run holds it.
    await current.answer(0)
    stale.release()
    await tick()
    await stale.answer(1)
    expect(await staleRun).toBe('discarded')
    // The first run ending did not free what the second holds.
    expect(await recordPerformanceProfile(ports().p)).toBe('busy')
    current.release()
    await tick()
    await current.answer(1)
    expect(await currentRun).toBe('discarded')
    expect(await recordPerformanceProfile(ports().p)).toBe('saved')
  })
})
