/**
 * 672b r8/r9: the ONE primitive every PTY write goes through, enforced at RUNTIME (review R7: a static scan cannot follow
 * calls; review R8, the agent: one permanent token checked by a global depth counter could be saved and reused).
 *
 * A write passes only with
 *  - a write CAPABILITY minted for ONE fenced write: a fresh unforgeable object bound to that target session and its
 *    generation, valid only while that write's own synchronous section is open (revoked in a `finally`, whatever the
 *    exit: return, throw, or the first await of an async callback); or
 *  - one of the two named exemptions, as identity objects only the authority holder has: the human's own keys, and a
 *    terminal reply (whose bytes must BE a reply).
 * Anything else is a Workspace write that skipped the fence: under test it THROWS; in production it is refused (nothing is
 * typed: the safe direction) and logged with its stack.
 *
 * Who may mint: `issueWriteAuthority()` hands the minting function and the exemptions out ONCE, to PtyManager at module
 * load; any later call throws, so no other module can mint a capability or hold an exemption.
 */
import { getLogger } from './logger'

/** Why each exemption exists. */
export const EXEMPT_REASONS = {
  humanKeys: 'the human\'s own keystrokes (the renderer\'s TERMINAL_WRITE, Pulse\'s Interrupt click): no Workspace decision is in them',
  terminalReply: 'the terminal\'s answer to the agent\'s own query (OSC 7501, DA, cursor): not composer text, never raises inputRevision',
} as const

/** An opaque pass: a capability or an exemption. Only the authority holder can produce one. */
export type WritePass = Readonly<{ readonly __writePass: never }>

interface Writable { pty: { write(data: string): void } }
type Generation = (target: object) => unknown

interface Cap { target: object; generation: unknown; open: boolean }
const caps = new WeakMap<object, Cap>()
const exemptions = new WeakMap<object, keyof typeof EXEMPT_REASONS>()
let generationOf: Generation = () => undefined
let replyBytes: (data: string) => boolean = () => false
let issued = false

export class UnfencedWriteError extends Error {
  constructor(data: string, why: string) {
    super(`unfenced PTY write ${JSON.stringify(data.slice(0, 24))} (${why}): a Workspace write must go through PtyManager.writeFence`)
    this.name = 'UnfencedWriteError'
  }
}

export interface WriteAuthority {
  /** Mint a capability for `target`, live only while `fn` runs synchronously; revoked on any exit. */
  underFence<T>(target: object, fn: (cap: WritePass) => T): T
  readonly humanKeys: WritePass
  readonly terminalReply: WritePass
}

/** Once, to PtyManager. `generation` reads what identifies a target's current run (its PTY instance); `isReply` says whether
 *  bytes are a terminal reply. */
export function issueWriteAuthority(opts: { generation: Generation; isReply: (data: string) => boolean }): WriteAuthority {
  if (issued) throw new Error('the PTY write authority was already issued: only PtyManager mints write capabilities')
  issued = true
  generationOf = opts.generation
  replyBytes = opts.isReply
  const humanKeys = Object.freeze(Object.create(null)) as WritePass
  const terminalReply = Object.freeze(Object.create(null)) as WritePass
  exemptions.set(humanKeys, 'humanKeys')
  exemptions.set(terminalReply, 'terminalReply')
  return Object.freeze({
    underFence<T>(target: object, fn: (cap: WritePass) => T): T {
      const cap = Object.freeze(Object.create(null)) as WritePass
      const rec: Cap = { target, generation: generationOf(target), open: true }
      caps.set(cap, rec)
      try { return fn(cap) } finally { rec.open = false }
    },
    humanKeys,
    terminalReply,
  })
}

const inTest = (): boolean => process.env.VITEST === 'true' || process.env.NODE_ENV === 'test'

/** Under vitest only: the nearest caller outside pty-manager/pty-write is a test file (a test playing the human). */
export function calledFromTest(): boolean {
  if (!inTest()) return false
  const frames = (new Error().stack ?? '').split('\n').slice(1)
  for (const f of frames) {
    if (/pty-write\.ts|pty-manager\.ts|node:internal|node_modules/.test(f)) continue
    return /\.test\.[cm]?[tj]sx?|\.testutil\.|[\\/]src[\\/]test[\\/]/.test(f)
  }
  return false
}

let refusals = 0
/** Production refusals so far (Health may read it). */
export function unfencedRefusals(): number { return refusals }

function verdict(target: object, data: string, pass: WritePass | undefined): string | null {
  if (!pass || typeof pass !== 'object') return 'no pass'
  const cap = caps.get(pass)
  if (cap) {
    if (!cap.open) return 'expired capability: its fenced section has ended'
    if (cap.target !== target) return 'capability for another session'
    if (cap.generation !== generationOf(target)) return 'capability from another run of this pane'
    return null
  }
  const exempt = exemptions.get(pass)
  if (exempt === 'humanKeys') return null
  if (exempt === 'terminalReply') return replyBytes(data) ? null : 'terminal-reply exemption on bytes that are no terminal reply'
  return 'not a write pass'
}

/** THE primitive. Returns whether the bytes were written. */
export function ptyWrite(target: Writable, data: string, pass: WritePass | undefined): boolean {
  const why = verdict(target, data, pass)
  if (why) {
    const err = new UnfencedWriteError(data, why)
    if (inTest()) throw err
    refusals++
    getLogger('pty').warn(`[write-fence] REFUSED ${err.message}\n${err.stack ?? ''}`)
    return false
  }
  target.pty.write(data)
  return true
}
