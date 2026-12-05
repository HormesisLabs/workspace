import { describe, expect, it } from 'vitest'
import {
  BOOT_GRACE_MS,
  LAUNCH_REJECTED_RE,
  STUCK_AFTER_MS,
  classifyPaneLiveness,
  isDeliverable,
  type LivenessFacts,
} from './agent-liveness'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

/** A healthy, long-running Codex pane: process up, rollout on disk. */
const healthy = (over: Partial<LivenessFacts> = {}): LivenessFacts => ({
  kind: 'codex',
  agentProcessAlive: true,
  startedAt: NOW - 15 * HOUR,
  lastAgentOutputAt: NOW - 30 * 60_000,
  conversationPath: '/r/rollout.jsonl',
  conversationWrittenAt: NOW - 30 * 60_000,
  now: NOW,
  ...over,
})

describe('classifyPaneLiveness', () => {
  it('a pane sitting in the session picker after a rejected launch is STUCK, not idle', () => {
    // The real bytes: codex-cli 0.155.1 rejects the flag Workspace used to
    // pass, the shell prints this, and the pane falls into the picker.
    const scrollbackTail =
      "error: unexpected argument '--resume' found\n\n  tip: a similar argument exists: '--remote'\n\n" +
      'Usage: codex [OPTIONS] [PROMPT]\n'
    const v = classifyPaneLiveness(healthy({ conversationPath: null, conversationWrittenAt: 0, scrollbackTail }))
    expect(v).toMatchObject({ liveness: 'stuck', cause: 'launch-rejected', relaunchable: true })
    expect(isDeliverable(v)).toBe(false)
  })

  it('the rejection is matched as the shell really writes it', () => {
    expect(LAUNCH_REJECTED_RE.test("error: unexpected argument '--resume' found")).toBe(true)
    expect(LAUNCH_REJECTED_RE.test('codex resume 01a0bd88 started fine')).toBe(false)
  })

  it('a live agent that owns no conversation past the grace is STUCK even with no telltale bytes', () => {
    // A trust prompt or a picker opened without an argument error leaves no
    // distinctive line; "the agent is up and has no session" still holds.
    const v = classifyPaneLiveness(healthy({ conversationPath: null, conversationWrittenAt: 0, scrollbackTail: '' }))
    expect(v).toMatchObject({ liveness: 'stuck', cause: 'no-session' })
    expect(v.detail).toContain('owns no conversation')
  })

  it('a pane whose agent process is gone reads EXITED — the classifier used to hardcode alive: true', () => {
    const v = classifyPaneLiveness(healthy({ agentProcessAlive: false }))
    expect(v).toMatchObject({ liveness: 'exited', cause: 'agent-exited', relaunchable: true })
    expect(isDeliverable(v)).toBe(false)
  })

  it('a genuinely idle agent stays LIVE: 15 hours quiet is not the same as unreachable', () => {
    const v = classifyPaneLiveness(healthy({ lastAgentOutputAt: NOW - 15 * HOUR }))
    expect(v).toMatchObject({ liveness: 'live', cause: null })
    expect(isDeliverable(v)).toBe(true)
  })

  it('never judges a pane that is SUPPOSED to have no agent process', () => {
    for (const over of [
      { deferred: true },                     // asleep, resumes on reveal
      { archived: true },                     // no PTY by design
      { restoring: true as const },           // queued behind the startup scheduler
      { startedAt: NOW - BOOT_GRACE_MS / 2 }, // still booting
      { agentProcessAlive: null },            // ps gave no answer
    ]) {
      const v = classifyPaneLiveness(healthy({ agentProcessAlive: false, conversationPath: null, conversationWrittenAt: 0, ...over }))
      expect(v.liveness, JSON.stringify(over)).toBe('unknown')
      // An unjudgeable pane is not a proven-bad pane: routing must still allow it.
      expect(isDeliverable(v)).toBe(true)
    }
  })

  it('gives a young session-less pane the benefit of the doubt until the stuck grace', () => {
    const young = classifyPaneLiveness(healthy({
      startedAt: NOW - (STUCK_AFTER_MS - 60_000), conversationPath: null, conversationWrittenAt: 0, scrollbackTail: '',
    }))
    expect(young.liveness).toBe('live')
  })

  it('a shell pane is never an agent-liveness subject', () => {
    expect(classifyPaneLiveness(healthy({ kind: 'shell' })).liveness).toBe('unknown')
  })
})
