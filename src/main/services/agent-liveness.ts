import type { RuntimeCapability } from './agent-runtime-capability'
import { isAgentKind } from '../../shared/agent-busy'

/**
 * Is this agent pane a REAL target, or is it only shaped like one?
 * (Codex delivery lane)
 *
 * 29 Codex panes sat "idle" for 15 hours while reviews queued elsewhere. They
 * were not idle. Workspace used to launch `codex --resume <id>`; codex-cli
 * 0.155.1 rejects that flag ("error: unexpected argument '--resume' found")
 * and drops into its interactive session picker, where the process is alive,
 * the TUI paints, the composer accepts keystrokes — and no conversation exists
 * to receive them. Every signal the fleet reads said "idle agent". Nothing
 * asked the one question that separates the two: *does this pane have a
 * session at all?*
 *
 * That is the invariant here. An agent doing nothing still HAS a conversation
 * on disk that was written when the pane started working. An agent parked in a
 * picker, at a trust prompt, or behind a shell that rejected its launch has
 * none, and never will without a relaunch.
 *
 * Deliberately NOT screen-scraping. A pane's scrollback is an alt-screen TUI
 * repainting with cursor addressing, so stripping escapes from it yields
 * mangled words ("interactive session picker" comes back as
 * "intractive sessio piker"); a matcher tolerant enough to read that is
 * tolerant enough to flag healthy panes. The ONE raw-bytes check kept below is
 * the launch rejection, which the shell writes contiguously before any TUI
 * exists — real bytes, verified against codex-cli 0.155.1.
 *
 * Pure: the host gathers the facts, this decides.
 */

/** Grace after start before a pane can be judged at all. A cold `codex`/`claude`
 *  on a loaded host takes tens of seconds to write its first record. */
export const BOOT_GRACE_MS = 90_000
/** How long a live agent may hold a pane with no session of its own before it
 *  is stuck rather than slow. */
export const STUCK_AFTER_MS = 10 * 60_000

/** The shell's rejection of the pre-fix launch, written before any TUI takes
 *  the screen, so it survives as contiguous bytes. Verified output:
 *    error: unexpected argument '--resume' found
 *      tip: a similar argument exists: '--remote'  */
export const LAUNCH_REJECTED_RE = /error: unexpected argument '--?[\w-]+' found/

export type PaneLiveness =
  /** Has a session and a process: input sent here can land. */
  | 'live'
  /** The agent process is gone; the pane is a bare shell. */
  | 'exited'
  /** The process is up but owns no conversation — a picker, a trust prompt, or
   *  a shell that refused the launch. Typing here goes nowhere. */
  | 'stuck'
  /** Not judgeable: not an agent, archived, deferred, still booting, or the
   *  process walk gave no answer. NEVER flagged, never routed away from. */
  | 'unknown'

export type LivenessCause = 'agent-exited' | 'cli-missing' | 'launch-rejected' | 'no-session' | null

export interface LivenessFacts {
  capability?: RuntimeCapability
  kind: string
  /** Ground truth from the process walk. `null` = could not be answered. */
  agentProcessAlive: boolean | null
  /** agentStartedAt ?? spawnedAt. */
  startedAt: number
  /** Last AGENT-attributed output; 0 when the pane has never painted. */
  lastAgentOutputAt: number
  /** The shell answered the agent command with "command not found" (first run
   *  D1): no agent ever ran here, so there is nothing that "stopped". */
  cliMissing?: 'claude' | 'codex' | 'antigravity'
  /** True when the pane deliberately has no agent process: suspended until
   *  reveal, or a restored pane whose resume has not fired. */
  deferred?: boolean
  archived?: boolean
  restoring?: boolean
  /** The pane's own conversation file (Claude transcript / Codex rollout) when
   *  one exists on disk, else null. */
  conversationPath?: string | null
  /** When that file was last written; 0 when unknown. */
  conversationWrittenAt?: number
  /** Bounded tail of RAW scrollback bytes. Only `LAUNCH_REJECTED_RE` is read
   *  from it — see the note above on why nothing else is. */
  scrollbackTail?: string
  now: number
}

export interface LivenessVerdict {
  /** Probe start time, so a native hook during the async read supersedes it. */
  observedAt?: number
  /** C1 (357 r2): what this probe's transcript lookup found. `unread`: the lookup failed, which classifies as no
   *  conversation but proves nothing (only `absent` is a successful observation of no transcript). */
  transcript?: 'absent' | 'present' | 'unread'
  capability?: RuntimeCapability
  liveness: PaneLiveness
  cause: LivenessCause
  /** One sentence a human can act on. */
  detail: string
  /** How long the pane has been in this state, when it can be known. */
  forMs?: number
  /** True when relaunching is the fix and nothing would be lost by it: there is
   *  no conversation to preserve, because there never was one. */
  relaunchable?: boolean
}

const live = (detail: string): LivenessVerdict => ({ liveness: 'live', cause: null, detail })
const unknown = (detail: string): LivenessVerdict => ({ liveness: 'unknown', cause: null, detail })

/**
 * The verdict for one pane.
 *
 * Order matters and each step earns its place:
 *  1. things that are not judgeable answer `unknown` — a pane that is archived,
 *     deferred or still booting is SUPPOSED to have no agent process, and
 *     calling any of them stuck would flag most of a healthy fleet;
 *  2. no agent process → `exited`;
 *  3. process alive but the launch was rejected → `stuck`, cause known;
 *  4. process alive, past the stuck grace, still no session → `stuck`;
 *  5. otherwise `live`.
 */
export function classifyPaneLiveness(f: LivenessFacts): LivenessVerdict {
  if (!isAgentKind(f.kind)) return unknown('not an agent pane')
  if (f.archived) return unknown('archived: no PTY by design')
  if (f.restoring) return unknown('queued behind the startup scheduler; no PTY yet')
  if (f.deferred) return unknown('asleep: its resume fires on reveal')
  // Before the boot grace: the shell has already said so, and this must never
  // read as an agent that stopped mid-task (a false "Needs you" on a stranger's
  // first card). Not relaunchable: a relaunch fails the same way until installed.
  if (f.cliMissing) {
    return {
      liveness: 'exited',
      cause: 'cli-missing',
      detail: `${f.cliMissing === 'antigravity' ? 'Antigravity' : f.cliMissing === 'codex' ? 'Codex CLI' : 'Claude Code'} isn't installed on this computer: install it, then start the agent again`,
      relaunchable: false,
    }
  }
  const age = f.now - f.startedAt
  if (!(f.startedAt > 0) || age < BOOT_GRACE_MS) return unknown('still within the boot grace')
  if (f.agentProcessAlive === null || f.agentProcessAlive === undefined) {
    return unknown('the process walk gave no answer; never judged on a guess')
  }
  if (f.agentProcessAlive === false) {
    return {
      liveness: 'exited',
      cause: 'agent-exited',
      detail: 'the agent process is gone: this pane is a bare shell, and anything typed here is typed at a shell prompt',
      forMs: f.lastAgentOutputAt > 0 ? f.now - f.lastAgentOutputAt : age,
      // A conversation may still exist on disk; a relaunch resumes it.
      relaunchable: true,
    }
  }
  const hasSession = !!f.conversationPath && (f.conversationWrittenAt ?? 0) > 0
  if (!hasSession && f.scrollbackTail && LAUNCH_REJECTED_RE.test(f.scrollbackTail)) {
    return {
      liveness: 'stuck',
      cause: 'launch-rejected',
      detail:
        'the CLI rejected this pane\'s launch arguments and it fell through to an interactive picker: ' +
        'the process is up, but it owns no session, so nothing sent here can land',
      forMs: age,
      relaunchable: true,
    }
  }
  if (!hasSession && age >= STUCK_AFTER_MS) {
    return {
      liveness: 'stuck',
      cause: 'no-session',
      detail:
        `the agent has been up for ${Math.round(age / 60_000)} min and still owns no conversation ` +
        '(a picker, a trust prompt or an unanswered question): nothing sent here can land',
      forMs: age,
      relaunchable: true,
    }
  }
  if (!hasSession) return live('up, and within the grace for writing its first record')
  return { ...live('has a session and a live agent process'), ...(f.capability ? { capability: f.capability } : {}) }
}

/** Panes a router must not send work to. `unknown` is NOT one of them: an
 *  unjudgeable pane is not a proven-bad pane, and treating it as one would
 *  empty the fleet the first time `ps` hiccuped. */
export function isDeliverable(v: LivenessVerdict): boolean {
  return v.capability?.state !== 'runtime-unavailable' && (v.liveness === 'live' || v.liveness === 'unknown')
}
