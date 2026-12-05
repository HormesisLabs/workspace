import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetProfileForTests, ownedConnection, profileSummary, recordPerformanceProfile, sanitizeProfile, verifiedScripts,
  type ProfileLimits, type ProfileOrigin, type ProfilePorts, type Recorder, type Recording,
} from './perf-profile'

/**
 * 426 r4: the agent's r3 review (REVIEW-codex-r3-final.md, r3/reviewer-evidence/ben426r3.test.ts). His two privacy
 * probes are kept as he wrote them. His third found that a window which never answers its start left the main process
 * sampling for ever with the recorder held; here it is the same never-answering window, asserting what must be true
 * instead. The rest are the r4 rules: the main process is started only once the window's start has settled, its
 * sampling ends before the window is asked anything, a connection is let go of even when its command never settles,
 * and a let-go connection can never be used again, so a late reply cannot touch a later run.
 */
const text = 'function shipped() {} const helper = 1;'
const url = 'file:///app/dist/main/index.js'
const origin: ProfileOrigin = { appPath: '/app', fileText: () => text, builtinText: () => text }
const node = (id: number, name: string, scriptId: string, u = url) => ({ id, callFrame: { functionName: name, scriptId, url: u, lineNumber: 0, columnNumber: 0 } })
const LIMITS: ProfileLimits = { startMs: 30, stopMs: 30, textMs: 30, closeMs: 30 }
const never = <T>(): Promise<T> => new Promise<T>(() => {})
const raw = (): unknown => ({ nodes: [node(1, 'shipped', '1')], samples: [1], timeDeltas: [100], startTime: 0, endTime: 100 })

beforeEach(_resetProfileForTests)

describe('426 r4: Ben J.\'s r3 probes', () => {
  it('same claimed URL with different script ids cannot share verification, including builtin spoof', async () => {
    const profile = { nodes: [node(1, 'shipped', '1'), node(2, 'shipped', '2'), node(3, 'shipped', '3', 'node:fs'), node(4, 'shipped', '4', 'node:fs')], samples: [1, 2, 3, 4], timeDeltas: [1, 1, 1, 1] }
    const verified = await verifiedScripts(profile, async (id) => (id === '1' || id === '3' ? text : `${text}\n// hostile`), origin)
    const safe = sanitizeProfile(profile, verified)
    expect(safe.nodes.map((n) => n.callFrame.functionName)).toEqual(['shipped', '(other)', 'shipped', '(other)'])
    expect(safe.nodes[1].callFrame.url).toBe('')
    expect(safe.nodes[3].callFrame.url).toBe('')
  })

  it('fresh tokens and private paths cannot borrow a verified script name', async () => {
    for (const name of ['np' + 'm_Zyxwvutsrqponmlkjihgfedcba', 'PRIVATE_new_credential', 'helper.PRIVATE', 'https://private.invalid/a', '/Users/private/file', 'shipped\u0000secret', '__proto__']) {
      const profile = { nodes: [node(1, name, '1')], samples: [1], timeDeltas: [1] }
      const safe = sanitizeProfile(profile, await verifiedScripts(profile, async () => text, origin))
      expect(safe.nodes[0].callFrame.functionName).toBe('(function)')
      expect(JSON.stringify(profileSummary(safe))).not.toContain(name)
    }
  })

  it('a window start that never answers must not leave main sampling and ownership held indefinitely', async () => {
    vi.useFakeTimers()
    let release!: () => void
    let reached!: () => void
    const entered = new Promise<void>((r) => { reached = r })
    const rec: Recording = { profile: { nodes: [] }, scriptText: async () => null, close: vi.fn(async () => {}) }
    const stop = vi.fn(async () => rec)
    const mainStart = vi.fn(async () => stop)
    const p: ProfilePorts = {
      origin, main: mainStart, window: async () => { reached(); await new Promise<void>((r) => { release = r }); return async () => rec },
      wait: async () => {}, now: () => new Date(), messageBox: async () => 0, chooseFolder: async () => null, writeFile: async () => {}, join: (a, b) => `${a}/${b}`, reveal: () => {}, warn: () => {},
    }
    const running = recordPerformanceProfile(p)
    try {
      await entered
      // While the window's start is still awaited the main process is not sampling at all.
      expect(mainStart).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(600000)
      expect(stop, 'main recorder must be stopped after bounded failure').toHaveBeenCalled()
      expect(rec.close).toHaveBeenCalled()
      // His probe asserted 'busy' here, which was the defect. The run is over: nobody chose a folder, nothing was saved.
      expect(await running).toBe('discarded')
      const next = recordPerformanceProfile(p)
      await vi.advanceTimersByTimeAsync(600000)
      expect(await next).not.toBe('busy')
    } finally {
      release()
      await running
      vi.useRealTimers()
    }
  })
})

interface Rig { p: ProfilePorts; log: string[]; gone: Record<string, AbortSignal | undefined>; files: string[] }
function rig(): Rig {
  const log: string[] = []
  const gone: Rig['gone'] = {}
  const files: string[] = []
  const recorder = (name: string): Recorder => async (signal) => {
    gone[name] = signal
    log.push(`${name} start`)
    return async () => {
      log.push(`${name} stop`)
      return { profile: raw(), scriptText: async () => text, close: async () => { log.push(`${name} close`) } }
    }
  }
  return {
    log, gone, files,
    p: {
      main: recorder('main'), window: recorder('window'), origin, wait: async () => { log.push('the minute') }, now: () => new Date('2026-10-13T08:05:09.000Z'),
      messageBox: async () => 0, chooseFolder: async () => '/chosen', writeFile: async (_, t) => { files.push(t) }, join: (a, b) => `${a}/${b}`, reveal: () => {}, warn: () => {},
    },
  }
}

describe('426 r4: the main process never samples for a window that does not answer', { timeout: 3000 }, () => {
  it('the window is started first; the main process only once that start has settled, in time or not', async () => {
    const ok = rig()
    expect(await recordPerformanceProfile(ok.p, 60, LIMITS)).toBe('saved')
    expect(ok.log.slice(0, 3)).toEqual(['window start', 'main start', 'the minute'])

    vi.useFakeTimers()
    try {
      const r = rig()
      r.p.window = (signal) => { r.gone.window = signal; r.log.push('window asked'); return never() }
      const running = recordPerformanceProfile(r.p, 60, LIMITS)
      await vi.advanceTimersByTimeAsync(LIMITS.startMs - 1)
      expect(r.log).toEqual(['window asked'])
      await vi.advanceTimersByTimeAsync(1)
      expect(await running).toBe('saved')
      expect(r.log).toEqual(['window asked', 'main start', 'the minute', 'main stop', 'main close'])
      expect(r.files).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('after the minute the main process stops sampling first, before the window is asked anything', async () => {
    const ok = rig()
    expect(await recordPerformanceProfile(ok.p, 60, LIMITS)).toBe('saved')
    expect(ok.log).toEqual(['window start', 'main start', 'the minute', 'main stop', 'window stop', 'window close', 'main close'])

    // A window that never answers its stop: the main process had already stopped, and is saved.
    const r = rig()
    r.p.window = async (signal) => { r.gone.window = signal; return () => { r.log.push('window stop asked'); return never() } }
    expect(await recordPerformanceProfile(r.p, 60, LIMITS)).toBe('saved')
    expect(r.log).toEqual(['main start', 'the minute', 'main stop', 'window stop asked', 'main close'])
    expect(r.files).toHaveLength(1)
  })

  it('reading the scripts of one recording has one limit for all of them, not one each', async () => {
    vi.useFakeTimers()
    try {
      const profile = { nodes: [1, 2, 3, 4, 5].map((n) => node(n, 'shipped', String(n))) }
      const slow = (): Promise<string> => new Promise((resolve) => { setTimeout(() => resolve(text), 20) })
      const quick = verifiedScripts(profile, slow, origin, 150)
      await vi.advanceTimersByTimeAsync(100)
      expect((await quick).size).toBe(5)
      const late = verifiedScripts(profile, slow, origin, 50)
      const refused = expect(late).rejects.toThrow('did not answer in time')
      await vi.advanceTimersByTimeAsync(100)
      await refused
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('426 r4: a connection is let go of even when its command never settles', { timeout: 3000 }, () => {
  const silent: Record<string, (r: Rig) => void> = {
    'nothing (a run that answers)': () => {},
    'the window\'s start': (r) => { r.p.window = (signal) => { r.gone.window = signal; return never() } },
    'the window\'s stop': (r) => { r.p.window = async (signal) => { r.gone.window = signal; return () => never() } },
    'the window\'s script text': (r) => { r.p.window = async (signal) => { r.gone.window = signal; return async () => ({ profile: raw(), scriptText: () => never(), close: async () => {} }) } },
    'the window\'s close': (r) => { r.p.window = async (signal) => { r.gone.window = signal; return async () => ({ profile: raw(), scriptText: async () => text, close: () => never() }) } },
    'the main process\'s start': (r) => { r.p.main = (signal) => { r.gone.main = signal; return never() } },
    'the main process\'s stop': (r) => { r.p.main = async (signal) => { r.gone.main = signal; return () => never() } },
    'the main process\'s script text': (r) => { r.p.main = async (signal) => { r.gone.main = signal; return async () => ({ profile: raw(), scriptText: () => never(), close: async () => {} }) } },
  }
  for (const [what, make] of Object.entries(silent)) {
    it(`silent: ${what}: by the end of the run every recorder that was asked has been told to let go`, async () => {
      const r = rig()
      make(r)
      const outcome = await recordPerformanceProfile(r.p, 60, LIMITS)
      expect(outcome).toBe(what.startsWith('the main') ? 'timed-out' : 'saved')
      for (const name of Object.keys(r.gone)) expect(r.gone[name]?.aborted, name).toBe(true)
      expect(await recordPerformanceProfile(rig().p, 60, LIMITS)).toBe('saved')
    })
  }

  it('told to let go, a connection is ended once, at once, with its command still unanswered', () => {
    const gone = new AbortController()
    const asked: string[] = []
    let ended = 0
    const own = ownedConnection((method) => { asked.push(method); return never() }, () => { ended++ }, gone.signal)
    void own.send('Profiler.start')
    expect(ended).toBe(0)
    gone.abort()
    expect(ended).toBe(1)
    own.end()
    own.end()
    expect(ended).toBe(1)
    expect(asked).toEqual(['Profiler.start'])
  })

  it('a connection that was let go can never be used again: a late reply of an old run cannot stop or detach a later run', async () => {
    // One debugger per window, as in Electron: whoever calls detach or Profiler.stop hits whoever is attached now.
    const debuggerOfTheWindow = { attached: 0, commands: [] as string[] }
    const attach = (signal: AbortSignal): ReturnType<typeof ownedConnection> => {
      debuggerOfTheWindow.attached++
      return ownedConnection(async (method) => { debuggerOfTheWindow.commands.push(method); return {} }, () => { debuggerOfTheWindow.attached-- }, signal)
    }
    const first = new AbortController()
    const old = attach(first.signal)
    first.abort()
    expect(debuggerOfTheWindow.attached).toBe(0)
    const later = attach(new AbortController().signal)
    await expect(old.send('Profiler.stop')).rejects.toThrow('ended')
    old.end()
    expect(debuggerOfTheWindow).toEqual({ attached: 1, commands: [] })
    await later.send('Profiler.stop')
    expect(debuggerOfTheWindow.commands).toEqual(['Profiler.stop'])
    // A connection asked for after its run was already told to let go is never opened for use.
    const dead = new AbortController()
    dead.abort()
    const stale = attach(dead.signal)
    expect(debuggerOfTheWindow.attached).toBe(1)
    await expect(stale.send('Profiler.start')).rejects.toThrow('ended')
  })
})
