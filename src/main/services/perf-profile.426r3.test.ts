import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { Session } from 'node:inspector'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../test-support/temp-dirs'
import {
  _resetProfileForTests, endedRecording, profileFunctionName, profileSummary, recordPerformanceProfile, sanitizeProfile, verifiedScripts,
  type ProfileOrigin, type ProfilePorts, type ProtocolSend, type Recording, type SafeProfile,
} from './perf-profile'

/**
 * 426 r3 (the agent's review of r2, REJECT (2)): a script is the app's only when the text V8 holds for it IS the text of
 * the shipped file it is named after, and a function name is kept only when it is a plain identifier written in that
 * text. His probes (r2/reviewer-evidence/ben426.test.ts) are the first block; the rest pins each boundary on its own.
 */
const APP = '/Applications/Hormesis Workspace.app/Contents/Resources/app.asar'
const MAIN_URL = 'file:///Applications/Hormesis%20Workspace.app/Contents/Resources/app.asar/dist/main/index.js'
const TOKEN = 'np' + 'm_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij'
const MAIN_TEXT = `function work() {}\nclass Module { _compile() {} }\nconst t$1 = () => 0\nfunction scheduleEvidenceRefresh() {}\nconst ${TOKEN} = 1\n`
const FS_TEXT = 'function readFileSync() {}\nfunction work() {}\n'
const ORIGIN: ProfileOrigin = {
  appPath: APP,
  fileText: (path) => (path === `${APP}/dist/main/index.js` ? MAIN_TEXT : null),
  builtinText: (name) => (name === 'fs' ? FS_TEXT : null),
}
const raw = (name = 'work', url = MAIN_URL, scriptId = '77'): unknown => ({
  nodes: [{ id: 1, callFrame: { functionName: name, url, scriptId, lineNumber: 4, columnNumber: 2 }, hitCount: 1, positionTicks: [{ line: 5, ticks: 1 }] }],
  samples: [1], timeDeltas: [100], startTime: 0, endTime: 100,
})
/** Sanitised as the flow does it: `texts` is what V8 holds per script id. */
async function safeOf(profile: unknown, texts: Record<string, string | null>, origin = ORIGIN): Promise<SafeProfile> {
  return sanitizeProfile(profile, await verifiedScripts(profile, async (scriptId) => texts[scriptId] ?? null, origin))
}
const frameOf = async (profile: unknown, texts: Record<string, string | null>, origin = ORIGIN): Promise<{ functionName: string; url: string }> => {
  const f = (await safeOf(profile, texts, origin)).nodes[0].callFrame
  return { functionName: f.functionName, url: f.url }
}
const OTHER = { functionName: '(other)', url: '' }
const recording = (profile: unknown, texts: Record<string, string | null> = { 77: MAIN_TEXT }): Recording => ({ profile, scriptText: async (scriptId) => texts[scriptId] ?? null, close: async () => {} })
function ports(): ProfilePorts {
  return {
    main: vi.fn(async () => async () => recording(raw())), window: null, origin: ORIGIN, wait: async () => {}, now: () => new Date('2026-10-13T08:05:09.000Z'),
    messageBox: vi.fn(async () => 0), chooseFolder: async () => '/chosen', writeFile: async () => {}, join: (a, b) => `${a}/${b}`, reveal: () => {}, warn: () => {},
  }
}
const deferred = <T>(): { promise: Promise<T>; resolve: (x: T) => void } => {
  let resolve!: (x: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(_resetProfileForTests)

describe('426 r3: Ben J.\'s probes', () => {
  it('foreign evaluated function cannot acquire verified origin by naming an existing app file (a real V8 sample)', async () => {
    const app = realpathSync(trackTempDir(mkdtempSync(join(tmpdir(), 'hw426-'))))
    const file = join(app, 'dist', 'main', 'index.js')
    mkdirSync(join(app, 'dist', 'main'), { recursive: true })
    writeFileSync(file, 'exports.shippedSpin = function shippedSpin(n){let s=0;for(let i=0;i<n;i++)s+=Math.sqrt(i);return s}\n')
    const origin: ProfileOrigin = { appPath: app, fileText: (path) => { try { return readFileSync(path, 'utf8') } catch { return null } }, builtinText: () => null }
    // The shipped file, really loaded; and a different function that only CLAIMS to be that file.
    const { shippedSpin } = createRequire(import.meta.url)(file) as { shippedSpin: (n: number) => number }
    const foreignSpin = (0, eval)(`(function FOREIGN_SCRIPT_MARKER(n){let s=0;for(let i=0;i<n;i++)s+=Math.sqrt(i);return s})\n//# sourceURL=file://${file}`) as (n: number) => number
    const session = new Session()
    session.connect()
    const post: ProtocolSend = (method, params) => new Promise((resolve, reject) => {
      session.post(method as 'Debugger.getScriptSource', params as { scriptId: string }, (e: Error | null, r?: unknown) => (e ? reject(e) : resolve(r)))
    })
    let taken: Recording | null = null
    try {
      await post('Profiler.enable')
      await post('Profiler.start')
      const end = Date.now() + 150
      while (Date.now() < end) { foreignSpin(100000); shippedSpin(100000) }
      const { profile } = (await post('Profiler.stop')) as { profile: { nodes: { callFrame: { functionName: string; url: string } }[] } }
      taken = endedRecording(profile, post, () => session.disconnect())
      const claimed = (name: string): string | undefined => profile.nodes.find((n) => n.callFrame.functionName === name)?.callFrame.url
      // V8 really sampled both, under the same url.
      expect(claimed('FOREIGN_SCRIPT_MARKER')).toBe(`file://${file}`)
      expect(claimed('shippedSpin')).toBe(`file://${file}`)
      const safe = sanitizeProfile(profile, await verifiedScripts(profile, taken.scriptText, origin))
      const text = JSON.stringify([safe, profileSummary(safe, 50)])
      expect(text).not.toContain('FOREIGN_SCRIPT_MARKER')
      expect(text).not.toContain(app)
      expect(safe.nodes.find((n) => n.callFrame.functionName === 'shippedSpin')?.callFrame.url).toBe('app/main/index.js')
      // The foreign frame is not merely unnamed: it is not attributed to the app's file at all.
      const foreignAt = profile.nodes.findIndex((n) => n.callFrame.functionName === 'FOREIGN_SCRIPT_MARKER')
      expect(safe.nodes[foreignAt].callFrame).toEqual({ functionName: '(other)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 })
    } finally {
      if (taken) await taken.close()
      else session.disconnect()
    }
  })

  it('a recognizable npm credential-shaped function name is withheld from files and summary', async () => {
    for (const [url, texts] of [['node:fs', { 77: FS_TEXT }], [MAIN_URL, { 77: MAIN_TEXT }]] as const) {
      const safe = await safeOf(raw(TOKEN, url), texts)
      expect(JSON.stringify([safe, profileSummary(safe)])).not.toContain(TOKEN)
      expect(safe.nodes[0].callFrame.functionName).toBe('(function)')
    }
    // Not even as the runtime's own frame.
    expect(await frameOf(raw(TOKEN, '', '0'), {})).toEqual({ functionName: '(native)', url: '' })
  })

  it('foreign names and hostile paths with no allowed origin stay out', async () => {
    for (const url of ['file:///private/FOREIGN.js', `${APP}-fake/dist/main/index.js`, 'https://private.example/a?token=secret', 'node:FOREIGN']) {
      expect(await frameOf(raw('FOREIGN', url), { 77: MAIN_TEXT }), url).toEqual(OTHER)
    }
  })

  it.each(['folder', 'write', 'save-error'] as const)('ownership holds through %s and releases afterward', async (stage) => {
    const p = ports()
    const reached = deferred<void>()
    const release = deferred<void>()
    const hold = async (): Promise<void> => { reached.resolve(); await release.promise }
    if (stage === 'folder') p.chooseFolder = async () => { await hold(); return null }
    if (stage === 'write') p.writeFile = hold
    if (stage === 'save-error') {
      p.writeFile = async () => { throw new Error('disk') }
      p.messageBox = vi.fn(async (o) => { if (o.message === 'The profile could not be saved') await hold(); return 0 })
    }
    const running = recordPerformanceProfile(p)
    await reached.promise
    const second = ports()
    expect(await recordPerformanceProfile(second)).toBe('busy')
    expect(second.messageBox).not.toHaveBeenCalled()
    expect(second.main).not.toHaveBeenCalled()
    release.resolve()
    await running
    expect(await recordPerformanceProfile(ports())).toBe('saved')
  })

  it('failed wait still stops main if window stop rejects', async () => {
    const p = ports()
    const mainStop = vi.fn(async () => recording(raw()))
    const windowStop = vi.fn(async (): Promise<Recording> => { throw new Error('closed') })
    p.main = async () => mainStop
    p.window = async () => windowStop
    p.wait = async () => { throw new Error('interrupted') }
    expect(await recordPerformanceProfile(p)).toBe('failed')
    expect(mainStop).toHaveBeenCalledOnce()
    expect(windowStop).toHaveBeenCalledOnce()
    expect(await recordPerformanceProfile(ports())).toBe('saved')
  })
})

describe('426 r3: a script is the app\'s only when its text is the shipped text', () => {
  it('the same text: the frame keeps its script name, its function name, its line and its line counts', async () => {
    expect((await safeOf(raw(), { 77: MAIN_TEXT })).nodes[0]).toEqual({
      id: 1, callFrame: { functionName: 'work', scriptId: '77', url: 'app/main/index.js', lineNumber: 4, columnNumber: 2 }, hitCount: 1, positionTicks: [{ line: 5, ticks: 1 }],
    })
    expect(await frameOf(raw('readFileSync', 'node:fs'), { 77: FS_TEXT })).toEqual({ functionName: 'readFileSync', url: 'node:fs' })
  })

  it('any other text, or none: the fixed word, with no name, script, line or line counts of its own', async () => {
    const other = { id: 1, callFrame: { functionName: '(other)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, hitCount: 1 }
    const cases: Record<string, string | null>[] = [{ 77: `${MAIN_TEXT} ` }, { 77: 'function work() {}\n' }, { 77: '' }, { 77: null }, {}, { 78: MAIN_TEXT }]
    for (const texts of cases) {
      expect((await safeOf(raw(), texts)).nodes[0], JSON.stringify(texts).slice(0, 40)).toEqual(other)
    }
    // Code run under a real module's name (vm's `filename`) is not that module either.
    expect(await frameOf(raw('work', 'node:fs'), { 77: 'function work() {}\n' })).toEqual(OTHER)
    // V8 cannot be asked: nothing is verified.
    const profile = raw()
    const unreadable = await verifiedScripts(profile, async () => { throw new Error('debugger unavailable') }, ORIGIN)
    expect(unreadable.size).toBe(0)
    expect(sanitizeProfile(profile, unreadable).nodes[0]).toEqual(other)
  })

  it('the app does not have that file, has it empty, or no origin is known: nothing is the app\'s', async () => {
    expect(await frameOf(raw('work', MAIN_URL.replace('index.js', 'other.js')), { 77: MAIN_TEXT })).toEqual(OTHER)
    expect(await frameOf(raw(), { 77: '' }, { ...ORIGIN, fileText: () => '' })).toEqual(OTHER)
    expect(await frameOf(raw(), { 77: MAIN_TEXT }, { ...ORIGIN, appPath: '' })).toEqual(OTHER)
    expect(await frameOf(raw('readFileSync', 'node:fs'), { 77: FS_TEXT }, { ...ORIGIN, builtinText: () => null })).toEqual(OTHER)
    expect(sanitizeProfile(raw()).nodes[0].callFrame).toMatchObject(OTHER)
  })

  it('a script id verified under one url does not cover a frame that gives another url', async () => {
    const profile = { nodes: [
      { id: 1, callFrame: { functionName: 'work', url: MAIN_URL, scriptId: '77', lineNumber: 0, columnNumber: 0 } },
      { id: 2, callFrame: { functionName: 'work', url: 'file:///Users/person/PRIVATE.js', scriptId: '77', lineNumber: 0, columnNumber: 0 } },
    ] }
    expect((await safeOf(profile, { 77: MAIN_TEXT })).nodes.map((n) => n.callFrame.functionName)).toEqual(['work', '(other)'])
  })

  it('V8 is asked only about scripts whose url claims the app or Node, once each', async () => {
    const asked: string[] = []
    const profile = { nodes: [
      { id: 1, callFrame: { functionName: 'work', url: MAIN_URL, scriptId: '77' } },
      { id: 2, callFrame: { functionName: 'work', url: MAIN_URL, scriptId: '77' } },
      { id: 3, callFrame: { functionName: 'x', url: 'file:///Users/person/widget.js', scriptId: '80' } },
      { id: 4, callFrame: { functionName: 'x', url: '', scriptId: '81' } },
      { id: 5, callFrame: { functionName: '(idle)', url: '', scriptId: '0' } },
    ] }
    await verifiedScripts(profile, async (scriptId) => { asked.push(scriptId); return MAIN_TEXT }, ORIGIN)
    expect(asked).toEqual(['77'])
  })

  it('no origin given to the flow: nothing is the app\'s own, in the files and in the messages', async () => {
    const p = ports()
    const boxes: Parameters<ProfilePorts['messageBox']>[0][] = []
    const files: string[] = []
    p.origin = undefined as unknown as ProfileOrigin
    p.messageBox = async (o) => { boxes.push(o); return 0 }
    p.writeFile = async (_, text) => { files.push(text) }
    expect(await recordPerformanceProfile(p)).toBe('saved')
    expect(JSON.stringify([files, boxes])).not.toMatch(/"work"|work ·|index\.js/)
    expect(boxes[1].detail).toContain('100 %  (other)')
  })
})

describe('426 r3: a function name is kept only as a plain identifier written in its verified script', () => {
  const words = new Set(MAIN_TEXT.match(/[A-Za-z_$][\w$]*/g))

  it('kept: an identifier of that script, or several joined by dots', async () => {
    for (const name of ['work', 'Module._compile', 't$1', 'scheduleEvidenceRefresh']) {
      expect(profileFunctionName(name, words), name).toBe(name)
      expect(await frameOf(raw(name), { 77: MAIN_TEXT })).toEqual({ functionName: name, url: 'app/main/index.js' })
    }
    expect(profileFunctionName('', words)).toBe('')
    expect(profileFunctionName(7, words)).toBe('')
  })

  it('the fixed word for everything else, and the frame keeps its script and line', async () => {
    for (const name of [
      'PRIVATE_WORD', 'sk_' + 'live_51HxSECRETSECRETSECRET', 'AK' + 'IAIOSFODNN7EXAMPLE', 'aB3dE5fG7hJ9kL1mN3pQ5', // identifiers, but not written in the script
      'Module.PRIVATE_WORD', 'work.', '.work', // one part is not
      TOKEN, 'work'.repeat(16), // written there, but too long a run / too long
      'get work', '<anonymous>', '#work', '(idle)', 'work()', 'a\nb',
      '/Users/PrivatePerson/project/secret.txt', 'https://example.test/api?token=PRIVATE_TOKEN', 'token=PRIVATE_TOKEN',
    ]) {
      expect(profileFunctionName(name, words), name).toBe('(function)')
      expect(await frameOf(raw(name), { 77: MAIN_TEXT }), name).toEqual({ functionName: '(function)', url: 'app/main/index.js' })
    }
    const safe = await safeOf(raw('PRIVATE_WORD'), { 77: MAIN_TEXT })
    expect(profileSummary(safe).top).toEqual([{ name: '(function) · app/main/index.js:5', pct: 100 }])
  })

  it('the runtime\'s own frames (no url, script id 0): V8\'s four fixed words, and "(native)" for any other name', async () => {
    for (const word of ['(root)', '(program)', '(idle)', '(garbage collector)']) expect(await frameOf(raw(word, '', '0'), {})).toEqual({ functionName: word, url: '' })
    for (const name of ['writev', 'PRIVATE_WORD', '/Users/PrivatePerson/x', '']) expect(await frameOf(raw(name, '', '0'), {}), name).toEqual({ functionName: '(native)', url: '' })
    // Evaluated code has no url either, but it has a script id: it is not the runtime.
    expect(await frameOf(raw('work', '', '57'), { 57: MAIN_TEXT })).toEqual(OTHER)
  })
})

describe('426 r3: the debugger is used only after the sampling has ended', () => {
  function connection(fail?: string): { send: ProtocolSend; sent: string[]; end: () => void; ended: () => number } {
    const sent: string[] = []
    let ended = 0
    return {
      sent, ended: () => ended, end: () => { ended++ },
      send: async (method, params) => {
        sent.push(params ? `${method} ${JSON.stringify(params)}` : method)
        if (method === fail) throw new Error('refused')
        return method === 'Debugger.getScriptSource' ? { scriptSource: MAIN_TEXT } : {}
      },
    }
  }

  it('nothing is sent until a script\'s text is asked for; then on once, never pausing; close switches it off and ends the connection', async () => {
    const c = connection()
    const taken = endedRecording({ nodes: [] }, c.send, c.end)
    expect(c.sent).toEqual([])
    expect(await taken.scriptText('77')).toBe(MAIN_TEXT)
    expect(await taken.scriptText('78')).toBe(MAIN_TEXT)
    await taken.close()
    expect(c.sent).toEqual([
      'Debugger.enable', 'Debugger.setSkipAllPauses {"skip":true}', 'Debugger.getScriptSource {"scriptId":"77"}', 'Debugger.getScriptSource {"scriptId":"78"}', 'Debugger.disable',
    ])
    expect(c.ended()).toBe(1)
  })

  it('never asked: close only ends the connection', async () => {
    const c = connection()
    await endedRecording({ nodes: [] }, c.send, c.end).close()
    expect(c.sent).toEqual([])
    expect(c.ended()).toBe(1)
  })

  it('a debugger that will not start: no script is verified, and the connection is still ended', async () => {
    const c = connection('Debugger.enable')
    const taken = endedRecording(raw(), c.send, c.end)
    expect((await verifiedScripts(taken.profile, taken.scriptText, ORIGIN)).size).toBe(0)
    await expect(taken.close()).rejects.toThrow('refused')
    expect(c.ended()).toBe(1)
  })
})
