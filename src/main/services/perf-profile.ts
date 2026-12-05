import type { MenuPorts } from './app-menu'

/**
 * 426: Help → "Record a 60 s performance profile…" (founder builds only).
 *
 * The founder's app spends CPU we could not reproduce in a rig (418). One click records what the MAIN process and the
 * WINDOW were running for a minute, as two `.cpuprofile` files (Chrome DevTools opens them), saved only where he
 * chooses. Before anything is recorded and again before anything is saved he is told what the files hold.
 *
 * What a file holds is an ALLOW-LIST (`sanitizeProfile`; the summary is built from its result only):
 * - A frame is named only when its SCRIPT is verified: the text V8 itself holds for that script is, character for
 *   character, the text of the file the app ships under that name, or of Node's own module of that name
 *   (`verifiedScripts`). What a script says its url is proves nothing: evaluated code can claim any url.
 * - A function name is kept only in a verified script, and only when it is a plain identifier that is written in that
 *   script's text. So every name in a file is text the app ships to everyone. Any other name is "(function)".
 * - Every other frame is a fixed word: "(other)", or "(native)" for the runtime's own code.
 *
 * Electron is behind `ProfilePorts` (perf-profile-host.ts), so the whole flow is tested without it.
 */

export const PROFILE_SECONDS = 60

/** The CDP `Profiler.Profile` shape (what `Profiler.stop` returns), as far as it is kept. */
export interface CpuProfileNode {
  id: number
  callFrame: { functionName: string; scriptId: string; url: string; lineNumber: number; columnNumber: number }
  hitCount?: number
  children?: number[]
  positionTicks?: { line: number; ticks: number }[]
}
export interface CpuProfile { nodes: CpuProfileNode[]; startTime: number; endTime: number; samples?: number[]; timeDeltas?: number[] }

declare const SANITIZED: unique symbol
/** A profile that went through `sanitizeProfile`: the only kind that is summarised, shown or written. */
export type SafeProfile = CpuProfile & { readonly [SANITIZED]: true }

/** What the running app really is. The host reads it from the app and the disk; nothing in a profile can change it. */
export interface ProfileOrigin {
  /** `app.getAppPath()`. */
  appPath: string
  /** The text of a file the app ships, or null. */
  fileText(path: string): string | null
  /** The text of one of Node's or Electron's own modules (`fs`, `internal/timers`), or null. */
  builtinText(name: string): string | null
}

/** A recording that has ended: its profile, and the text V8 holds for any script in it (asked only after the end). */
export interface Recording {
  profile: unknown
  scriptText(scriptId: string): Promise<string | null>
  close(): Promise<void>
}

/** One protocol connection to a thread: the inspector session, or the window's debugger. */
export type ProtocolSend = (method: string, params?: Record<string, unknown>) => Promise<unknown>

/**
 * 426b: how long each wait on a recorder may take. A window whose page is gone, or a profiler that is stuck, never
 * answers; without a limit the run would wait for ever, holding the recorder, and the menu item would be dead.
 */
export interface ProfileLimits { startMs: number; stopMs: number; textMs: number; closeMs: number }
/**
 * Stopping returns the whole minute's samples and scripts' texts can be megabytes, so those two get longer. `textMs`
 * is for all the scripts of one recording together. At the worst a run ends about two minutes after its minute.
 */
export const PROFILE_LIMITS: ProfileLimits = { startMs: 10_000, stopMs: 30_000, textMs: 15_000, closeMs: 10_000 }

/** A wait that passed its limit. */
export class ProfileTimeout extends Error {
  constructor() {
    super('the app did not answer in time')
    this.name = 'ProfileTimeout'
  }
}

/** `work`, or a ProfileTimeout after `ms`. If `work` answers after that, `late` gets what it brought, to put it away. */
function within<T>(work: Promise<T>, ms: number, late?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let over = false
    const timer = setTimeout(() => { over = true; reject(new ProfileTimeout()) }, ms)
    work.then(
      (value) => { if (over) late?.(value); else { clearTimeout(timer); resolve(value) } },
      (err: unknown) => { if (!over) { clearTimeout(timer); reject(err) } },
    )
  })
}

/**
 * The recording of a connection whose sampling has ended. The debugger is switched on only at the first question about
 * a script's text, so it costs the measured minute nothing, and it is told at once never to pause the thread. Closing
 * ends the connection even when the debugger does not answer being switched off.
 */
export function endedRecording(profile: unknown, send: ProtocolSend, end: () => void, closeMs = PROFILE_LIMITS.closeMs): Recording {
  let debugging: Promise<unknown> | null = null
  return {
    profile,
    async scriptText(scriptId) {
      debugging ??= send('Debugger.enable').then(() => send('Debugger.setSkipAllPauses', { skip: true }))
      await debugging
      const text = ((await send('Debugger.getScriptSource', { scriptId })) as { scriptSource?: unknown } | null)?.scriptSource
      return typeof text === 'string' ? text : null
    },
    async close() {
      try {
        if (debugging) await within(debugging.then(() => send('Debugger.disable')), closeMs)
      } finally {
        end()
      }
    },
  }
}

/**
 * r4: a connection that belongs to one run. When the run lets go (`gone`), the connection is ended at once, whatever
 * command is still unanswered, and it is ended only once. After that it sends nothing: a window has ONE debugger, so a
 * late reply of an old run must not be able to stop or detach what a later run has attached.
 */
export function ownedConnection(send: ProtocolSend, end: () => void, gone?: AbortSignal): { send: ProtocolSend; end(): void } {
  let open = true
  const close = (): void => {
    if (!open) return
    open = false
    try { end() } catch { /* already gone */ }
  }
  if (gone?.aborted) close()
  else gone?.addEventListener('abort', close, { once: true })
  return { send: (method, params) => (open ? send(method, params) : Promise.reject(new Error('the profile connection has ended'))), end: close }
}

/**
 * One recorder: `start` begins sampling, the returned function ends it and gives the recording. `gone` fires when the
 * run lets go of the recorder (always by the end of the run): its connection must then be ended, answered or not.
 */
export type Recorder = (gone: AbortSignal) => Promise<() => Promise<Recording>>

export interface ProfilePorts {
  /** The main process (node:inspector). */
  main: Recorder
  /** The window's page (webContents.debugger); null when there is no window. */
  window: Recorder | null
  origin: ProfileOrigin
  wait(ms: number): Promise<void>
  now(): Date
  messageBox: MenuPorts['messageBox']
  /** A folder the user chooses, or null. */
  chooseFolder(opts: { title: string }): Promise<string | null>
  writeFile(path: string, text: string): Promise<void>
  join(dir: string, name: string): string
  reveal(path: string): void
  warn(message: string, err?: unknown): void
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** The fixed words: a frame of no verified script, the runtime's own code, and a name that is not kept. */
export const OTHER_FRAME = '(other)'
export const NATIVE_FRAME = '(native)'
export const UNNAMED_FUNCTION = '(function)'

/** No origin: nothing is the app's own, so every script reads "(other)". */
const NO_ORIGIN: ProfileOrigin = { appPath: '', fileText: () => null, builtinText: () => null }

/** The app's own bundle and the libraries it ships, relative to the app's folder. */
const OWN_FILE = /^(?:dist\/(?:main|preload|renderer|mcp-server)|node_modules)(?:\/[\w@.+-]+)+$/
/** What V8 calls time that belongs to no function. */
const RUNTIME_WORDS = new Set(['(root)', '(program)', '(idle)', '(garbage collector)'])
/** A plain identifier, or several joined by dots (`tick`, `Module._compile`). */
const PLAIN_NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/
const NAME_MAX = 60
/** Longer than this without a break is not kept, whatever it is. */
const LONG_RUN = /[A-Za-z0-9]{33}/
const IDENTIFIERS = /[A-Za-z_$][\w$]*/g

const slashes = (s: string): string => s.replace(/\\/g, '/')

/** The script's place inside the app's folder, or null when its url is not under that folder. */
function insideApp(url: string, appPath: string): { base: string; rel: string } | null {
  const root = slashes(appPath).replace(/\/+$/, '')
  if (root.length < 2) return null
  let path = slashes(url)
  if (/^file:\/\//i.test(path)) {
    try { path = decodeURIComponent(path.slice(7)).replace(/^\/([A-Za-z]:\/)/, '$1') } catch { return null }
  } else if (/^[a-z][a-z0-9+.-]+:/i.test(path)) {
    return null
  }
  // A packaged app keeps native libraries beside its archive.
  for (const base of root.endsWith('.asar') ? [root, `${root}.unpacked`] : [root]) {
    if (path.startsWith(`${base}/`)) return { base, rel: path.slice(base.length + 1) }
  }
  return null
}

/**
 * What a script's url CLAIMS to be: the name a file would carry for it and the text it must then have. Null when the
 * url is not one of Node's modules or a file of the app's bundle under the running app's folder. A claim is not kept
 * until `verifiedScripts` has compared the text.
 */
export function claimedScript(url: unknown, origin: ProfileOrigin): { name: string; text(): string | null } | null {
  if (typeof url !== 'string' || !url || url.length > 2000) return null
  if (url.startsWith('node:')) return /^node:[\w/.-]+$/.test(url) ? { name: url, text: () => origin.builtinText(url.slice(5)) } : null
  const at = insideApp(url, origin.appPath)
  if (!at || !OWN_FILE.test(at.rel) || at.rel.includes('..')) return null
  return { name: `app/${at.rel.replace(/^dist\//, '')}`, text: () => origin.fileText(`${at.base}/${at.rel}`) }
}

/** A script whose text was compared: the url it was sampled under, its name for the file, and the identifiers written in it. */
export interface VerifiedScript { url: string; name: string; words: ReadonlySet<string> }

/**
 * The scripts of a profile that are verifiably the app's or Node's own, by script id. V8's text of the script must
 * equal the text of what its url claims; a script that cannot be read, or differs by one character, is not here.
 */
export async function verifiedScripts(raw: unknown, scriptText: Recording['scriptText'], origin: ProfileOrigin, textMs = PROFILE_LIMITS.textMs): Promise<Map<string, VerifiedScript>> {
  const nodes = (raw as Partial<CpuProfile> | null)?.nodes
  const claims = new Map<string, string>()
  for (const n of Array.isArray(nodes) ? nodes : []) {
    const f = n?.callFrame
    if (f && typeof f.scriptId === 'string' && /^[1-9]\d{0,11}$/.test(f.scriptId) && typeof f.url === 'string' && !claims.has(f.scriptId)) claims.set(f.scriptId, f.url)
  }
  const known = new Map<string, { text: string; words: ReadonlySet<string> } | null>()
  const verified = new Map<string, VerifiedScript>()
  // One limit for all the scripts of a recording (r4): a connection that answers each question just in time is slow too.
  const until = Date.now() + textMs
  for (const [scriptId, url] of claims) {
    const claim = claimedScript(url, origin)
    if (!claim) continue
    if (!known.has(claim.name)) {
      const text = claim.text()
      known.set(claim.name, typeof text === 'string' && text ? { text, words: new Set(text.match(IDENTIFIERS)) } : null)
    }
    const expected = known.get(claim.name)
    if (!expected) continue
    // A script that cannot be read is simply not verified; a connection that stopped answering ends the run (426b).
    const left = until - Date.now()
    if (left <= 0) throw new ProfileTimeout()
    const actual = await within(scriptText(scriptId), left).catch((err: unknown) => { if (err instanceof ProfileTimeout) throw err; return null })
    if (actual === expected.text) verified.set(scriptId, { url, name: claim.name, words: expected.words })
  }
  return verified
}

/** A function's name from a verified script: kept when it is a plain identifier written in that script, else the fixed word. */
export function profileFunctionName(name: unknown, words: ReadonlySet<string>): string {
  if (typeof name !== 'string' || !name) return ''
  if (name.length > NAME_MAX || !PLAIN_NAME.test(name) || LONG_RUN.test(name)) return UNNAMED_FUNCTION
  return name.split('.').every((part) => words.has(part)) ? name : UNNAMED_FUNCTION
}

/**
 * The allow-list. Every field is rebuilt one by one, so whatever else a profile carried does not reach the file. A
 * frame keeps a script name and a function name only when its script is in `verified`; every other frame is a fixed
 * word with nothing of its own but its place in the tree and its timings.
 */
export function sanitizeProfile(raw: unknown, verified: ReadonlyMap<string, VerifiedScript> = new Map()): SafeProfile {
  const p = (raw ?? {}) as Partial<CpuProfile>
  const fixed = (word: string): CpuProfileNode['callFrame'] => ({ functionName: word, scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 })
  const nodes = (Array.isArray(p.nodes) ? p.nodes : []).map((n): CpuProfileNode => {
    const f = (n?.callFrame ?? {}) as Partial<CpuProfileNode['callFrame']>
    const tree = {
      id: num(n?.id),
      hitCount: num(n?.hitCount),
      ...(Array.isArray(n?.children) ? { children: n.children.map(num) } : {}),
    }
    // The runtime itself (natives, the collector, idle): V8 gives those no script. Its few fixed words are kept.
    if (f.url === '' && f.scriptId === '0') {
      return { ...tree, callFrame: fixed(typeof f.functionName === 'string' && RUNTIME_WORDS.has(f.functionName) ? f.functionName : NATIVE_FRAME) }
    }
    const script = typeof f.scriptId === 'string' ? verified.get(f.scriptId) : undefined
    if (!script || script.url !== f.url) return { ...tree, callFrame: fixed(OTHER_FRAME) }
    return {
      ...tree,
      callFrame: {
        functionName: profileFunctionName(f.functionName, script.words),
        scriptId: f.scriptId as string,
        url: script.name,
        lineNumber: num(f.lineNumber),
        columnNumber: num(f.columnNumber),
      },
      ...(Array.isArray(n?.positionTicks) ? { positionTicks: n.positionTicks.map((t) => ({ line: num(t?.line), ticks: num(t?.ticks) })) } : {}),
    }
  })
  return {
    nodes, startTime: num(p.startTime), endTime: num(p.endTime),
    samples: (Array.isArray(p.samples) ? p.samples : []).map(num),
    timeDeltas: (Array.isArray(p.timeDeltas) ? p.timeDeltas : []).map(num),
  } as SafeProfile
}

export interface ProfileSummary { seconds: number; busyPct: number; top: { name: string; pct: number }[] }

/** How busy the thread was and its heaviest functions by their own time. `(idle)` is the thread waiting. */
export function profileSummary(profile: SafeProfile, topN = 5): ProfileSummary {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]))
  const self = new Map<string, number>()
  let total = 0
  let idle = 0
  const samples = profile.samples ?? []
  for (let i = 0; i < samples.length; i++) {
    const dt = Math.max(0, profile.timeDeltas?.[i] ?? 0)
    total += dt
    const frame = byId.get(samples[i])?.callFrame
    if (!frame) continue
    if (frame.functionName === '(idle)') { idle += dt; continue }
    const name = `${frame.functionName || '(anonymous)'}${frame.url ? ` · ${frame.url}:${frame.lineNumber + 1}` : ''}`
    self.set(name, (self.get(name) ?? 0) + dt)
  }
  const pct = (us: number): number => (total > 0 ? Math.round((1000 * us) / total) / 10 : 0)
  return {
    seconds: Math.round(total / 100_000) / 10,
    busyPct: pct(total - idle),
    top: [...self].sort((a, b) => b[1] - a[1]).slice(0, topN).map(([name, us]) => ({ name, pct: pct(us) })),
  }
}

const WHAT_THE_FILES_HOLD = 'The files hold function names, the names of the app\'s own script files with line numbers, and timings. They hold no terminal output, no file contents, no messages, no keys and no folder names.'

export function profileFileNames(at: Date): { main: string; window: string } {
  const stamp = at.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  return { main: `workspace-main-${stamp}.cpuprofile`, window: `workspace-window-${stamp}.cpuprofile` }
}

const describe = (label: string, s: ProfileSummary): string =>
  [`${label}: busy ${s.busyPct} % of ${s.seconds} s`, ...s.top.map((t) => `   ${String(t.pct).padStart(5)} %  ${t.name}`)].join('\n')

/** 426b: a window that passed a limit. The main process is still recorded and saved; the result message says this. */
const WINDOW_SILENT = 'The window did not answer in time, so only the main process was recorded.'

/** The run that holds the recorder, from its click to its last message. Only that run lets go of it. */
let owner: symbol | null = null

export type ProfileOutcome = 'saved' | 'cancelled' | 'discarded' | 'busy' | 'failed' | 'timed-out'

/**
 * The whole action. Nothing is recorded before "Record", nothing is written before "Save…", and only into the folder
 * chosen then. One run at a time, claimed before the first await: a click while another run is asking, recording or
 * showing its result does nothing at all, so no message can interrupt the minute being measured.
 */
export async function recordPerformanceProfile(p: ProfilePorts, seconds = PROFILE_SECONDS, limits = PROFILE_LIMITS): Promise<ProfileOutcome> {
  if (owner) return 'busy'
  const run = Symbol('profile run')
  owner = run
  try {
    return await recordOnce(p, seconds, limits)
  } finally {
    if (owner === run) owner = null
  }
}

async function recordOnce(p: ProfilePorts, seconds: number, limits: ProfileLimits): Promise<ProfileOutcome> {
  const go = await p.messageBox({
    message: `Record a ${seconds} s performance profile?`,
    detail: `Workspace records what its main process and its window are running for ${seconds} seconds, then asks where to save two files. Keep using the app as you were: the point is to catch it when it is slow.\n\n${WHAT_THE_FILES_HOLD} Nothing is sent anywhere.`,
    buttons: ['Record', 'Cancel'], defaultId: 0, cancelId: 1,
  })
  if (go !== 0) return 'cancelled'
  const origin = p.origin ?? NO_ORIGIN
  /**
   * One started recorder. Every wait on it has a limit (426b). What answers after its limit is not left running: it is
   * stopped and closed. And the recorder is told to let go (r4) as soon as a wait on it fails or it has been closed,
   * so its connection is ended even when the command that was awaited never settles.
   */
  interface Held { end(): Promise<Recording>; read(recording: Recording): Promise<SafeProfile>; close(recording: Recording): Promise<void>; discard(): Promise<void> }
  const hold = async (recorder: Recorder): Promise<Held> => {
    const gone = new AbortController()
    const letGo = (): void => gone.abort()
    const close = (recording: Recording): Promise<void> =>
      within(recording.close(), limits.closeMs).catch((err: unknown) => p.warn('profile: a recorder did not close', err)).finally(letGo)
    const ended = (stop: () => Promise<Recording>): Promise<Recording> =>
      within(stop(), limits.stopMs, (recording) => { void close(recording) }).catch((err: unknown) => { letGo(); throw err })
    const discarded = (stop: () => Promise<Recording>): Promise<void> =>
      ended(stop).then(close).catch((err: unknown) => p.warn('profile: a recorder did not stop', err))
    let stop: () => Promise<Recording>
    try {
      stop = await within(recorder(gone.signal), limits.startMs, (late) => { void discarded(late) })
    } catch (err) {
      letGo()
      throw err
    }
    return {
      end: () => ended(stop),
      /** Keeps only what the allow-list lets through; the recorder is closed whatever happens. */
      async read(recording) {
        try {
          return sanitizeProfile(recording.profile, await verifiedScripts(recording.profile, recording.scriptText, origin, limits.textMs))
        } finally {
          await close(recording)
        }
      },
      close,
      discard: () => discarded(stop),
    }
  }
  let main: SafeProfile | null = null
  let win: SafeProfile | null = null
  let windowProblem = p.window ? '' : 'There was no window to record.'
  let mainSampling: Held | null = null
  let windowSampling: Held | null = null
  let mainEnded: { held: Held; recording: Recording } | null = null
  try {
    // r4: the window first, and the main process only once the window's start has settled, in time or not. So the
    // main process never samples while a window that may never answer is waited for.
    if (p.window) {
      try { windowSampling = await hold(p.window) } catch (err) {
        // The window is recorded around, whether it refuses or does not answer: what is hunted is in the main process.
        windowProblem = err instanceof ProfileTimeout ? WINDOW_SILENT : 'The window could not be recorded (close its developer tools and try again).'
        p.warn('profile: the window recorder did not start', err)
      }
    }
    mainSampling = await hold(p.main)
    await p.wait(seconds * 1000)
    // r4: the main process stops sampling first, before the window is asked anything.
    const held = mainSampling
    mainSampling = null
    mainEnded = { held, recording: await held.end() }
    if (windowSampling) {
      const w = windowSampling
      windowSampling = null
      try { win = await w.read(await w.end()) } catch (err) {
        windowProblem = err instanceof ProfileTimeout ? WINDOW_SILENT : 'The window\'s recording could not be read.'
        p.warn('profile: the window recorder did not stop', err)
      }
    }
    const { recording } = mainEnded
    mainEnded = null
    main = await held.read(recording)
  } catch (err) {
    p.warn('profile: the recording failed', err)
    // A recorder that was started is always ended and closed; what it sampled is dropped.
    if (mainEnded) await mainEnded.held.close(mainEnded.recording)
    for (const held of [mainSampling, windowSampling]) {
      if (held) await held.discard()
    }
    if (err instanceof ProfileTimeout) {
      await p.messageBox({ message: 'The recording did not finish: the app did not answer in time. Nothing was saved.', buttons: ['OK'] })
      return 'timed-out'
    }
    await p.messageBox({ message: 'The profile could not be recorded', detail: 'Nothing was saved.', buttons: ['OK'] })
    return 'failed'
  }
  const names = profileFileNames(p.now())
  const detail = [
    describe('Main process', profileSummary(main)),
    win ? describe('Window', profileSummary(win)) : `Window: not recorded. ${windowProblem}`,
    '',
    `Save… writes ${win ? `two files, ${names.main} and ${names.window},` : `one file, ${names.main},`} into the folder you choose. ${WHAT_THE_FILES_HOLD}`,
  ].join('\n')
  const choice = await p.messageBox({ message: 'The profile is ready', detail, buttons: ['Save…', 'Discard'], defaultId: 0, cancelId: 1 })
  if (choice !== 0) return 'discarded'
  const dir = await p.chooseFolder({ title: 'Save the performance profile' })
  if (!dir) return 'discarded'
  try {
    await p.writeFile(p.join(dir, names.main), JSON.stringify(main))
    if (win) await p.writeFile(p.join(dir, names.window), JSON.stringify(win))
  } catch (err) {
    p.warn('profile: the files could not be written', err)
    await p.messageBox({ message: 'The profile could not be saved', detail: 'Choose another folder and record again.', buttons: ['OK'] })
    return 'failed'
  }
  p.reveal(p.join(dir, names.main))
  return 'saved'
}

/** Test seam. */
export function _resetProfileForTests(): void {
  owner = null
}
