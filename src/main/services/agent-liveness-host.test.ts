import { trackTempDir } from '../test-support/temp-dirs'
import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { AgentLivenessHost, type LivenessHostPorts } from './agent-liveness-host'
import type { AckCandidate } from './provider-availability'

const HOUR = 3_600_000

const REJECTION =
  "error: unexpected argument '--resume' found\n  tip: a similar argument exists: '--remote'\n"

interface Pane { sessionId: string; paneId: string; kind: string; displayName: string; hasSession?: string | null; alive?: boolean; startedAt?: number; lastAgentOutputAt?: number }

function harness(panes: Pane[], opts: { now: number; interactions?: AckCandidate[]; scrollback?: string; runtimeCapabilities?: LivenessHostPorts['runtimeCapabilities'] }) {
  const notify = vi.fn()
  const markAcknowledgement = vi.fn(async (_id: string, _ack: NonNullable<AckCandidate['acknowledgement']>) => {})
  const tellAgent = vi.fn(async (_sessionId: string, _text: string) => {})
  const ports: LivenessHostPorts = {
    runtimeCapabilities: opts.runtimeCapabilities,
    panes: () => panes.map((p) => ({
      sessionId: p.sessionId, paneId: p.paneId, kind: p.kind,
      claudeSessionId: null, codexSessionId: null, cwd: '/w', displayName: p.displayName,
    })),
    ptyFacts: async (id) => {
      const p = panes.find((x) => x.sessionId === id)
      if (!p) return null
      return {
        kind: p.kind,
        startedAt: p.startedAt ?? opts.now - 15 * HOUR,
        lastAgentOutputAt: p.lastAgentOutputAt ?? opts.now - 15 * HOUR,
        deferred: false,
        agentProcessAlive: p.alive ?? true,
      }
    },
    conversationPath: async (pane) => panes.find((p) => p.sessionId === pane.sessionId)?.hasSession ?? null,
    scrollbackTail: async () => opts.scrollback ?? '',
    interactions: async () => opts.interactions ?? [],
    markAcknowledgement,
    tellAgent,
    notify,
    now: () => opts.now,
  }
  return { host: new AgentLivenessHost(ports), notify, markAcknowledgement, tellAgent }
}

/** A real conversation file on disk, so `stat` has an mtime to read. */
async function sessionFile(): Promise<string> {
  const dir = trackTempDir(await mkdtemp(join(tmpdir(), 'liveness-')))
  const file = join(dir, 'rollout.jsonl')
  await writeFile(file, '{}\n')
  return file
}

describe('AgentLivenessHost', () => {
  const NOW = Date.now()

  it('detects the stuck picker pane and tells the human ONCE', async () => {
    const { host, notify } = harness(
      [{ sessionId: 's1', paneId: 'p1', kind: 'codex', displayName: 'Codex reviewer' }],
      { now: NOW, scrollback: REJECTION },
    )
    await host.sweep()
    expect(host.livenessOf('s1')).toMatchObject({ liveness: 'stuck', cause: 'launch-rejected' })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toMatchObject({ severity: 'error', title: 'Codex reviewer is not a real target' })
    expect(notify.mock.calls[0][0].detail).toContain('relaunch the pane')

    // Still stuck a minute later: the signal must not become noise.
    await host.sweep()
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('leaves a healthy pane alone and routes to its provider', async () => {
    const file = await sessionFile()
    const { host, notify } = harness(
      [{ sessionId: 's1', paneId: 'p1', kind: 'codex', displayName: 'Codex reviewer', hasSession: file }],
      { now: NOW },
    )
    await host.sweep()
    expect(host.livenessOf('s1')).toMatchObject({ liveness: 'live' })
    expect(notify).not.toHaveBeenCalled()
    expect(host.route('codex')).toMatchObject({ provider: 'codex' })
  })

  it('a fleet of stuck Codex panes makes the provider unavailable, and routing says so', async () => {
    const file = await sessionFile()
    const { host } = harness(
      [
        { sessionId: 'c1', paneId: 'pc1', kind: 'codex', displayName: 'Codex 1' },
        { sessionId: 'c2', paneId: 'pc2', kind: 'codex', displayName: 'Codex 2', alive: false },
        { sessionId: 'a1', paneId: 'pa1', kind: 'claude', displayName: 'Daniel A.', hasSession: file },
      ],
      { now: NOW, scrollback: REJECTION },
    )
    await host.sweep()
    const codex = host.providerStatuses().find((s) => s.provider === 'codex')!
    expect(codex).toMatchObject({ available: false, panes: 2, deliverable: 0 })
    expect(codex.byLiveness).toMatchObject({ stuck: 1, exited: 1 })
    expect(host.route('codex')).toMatchObject({ provider: 'claude' })
  })

  it('a quota window holds a provider back and then releases it by the clock', async () => {
    const file = await sessionFile()
    const { host } = harness(
      [{ sessionId: 'c1', paneId: 'pc1', kind: 'codex', displayName: 'Codex 1', hasSession: file }],
      { now: NOW },
    )
    await host.sweep()
    expect(host.route('codex')).toMatchObject({ provider: 'codex' })
    host.noteQuotaExhausted('codex', NOW + 20 * 60_000, 'quota exhausted')
    expect(host.route('codex').provider).toBeNull()
  })

  it('282: a review no agent pane sent that lands on a pane that never stirs is recorded, never a founder toast, never failed', async () => {
    const stalled: AckCandidate = {
      // Failure requires known delivery age, not an old queued creation time.
      id: 'int-1', at: NOW - 95 * 60_000, updatedAt: NOW - 95 * 60_000, status: 'delivered', kind: 'review',
      confirmation: 'unsupported',
      source: { sessionId: 'external', title: 'Unidentified caller' }, // no paneId: the founder's own call
      target: { sessionId: 's1', title: 'Codex reviewer' },
    }
    const { host, notify, markAcknowledgement, tellAgent } = harness(
      [{ sessionId: 's1', paneId: 'p1', kind: 'codex', displayName: 'Codex reviewer' }],
      { now: NOW, scrollback: REJECTION, interactions: [stalled] },
    )
    await host.sweep()
    expect(markAcknowledgement).toHaveBeenCalledWith('int-1', expect.objectContaining({ state: 'unacknowledged', evidence: expect.stringContaining('told nobody') }))
    expect(notify.mock.calls.map((c) => c[0].title)).not.toContain('Review not acknowledged')
    expect(tellAgent).not.toHaveBeenCalled()
  })

  it('does not alert when the receipt proves the review landed', async () => {
    const landed: AckCandidate = {
      id: 'int-2', at: NOW - 95 * 60_000, status: 'delivered', kind: 'review', confirmation: 'transcript',
      source: { sessionId: 'nora', title: 'Nora D.' }, target: { sessionId: 's1', title: 'Codex reviewer' },
    }
    const file = await sessionFile()
    const { host, notify, markAcknowledgement } = harness(
      [{ sessionId: 's1', paneId: 'p1', kind: 'codex', displayName: 'Codex reviewer', hasSession: file }],
      { now: NOW, interactions: [landed] },
    )
    await host.sweep()
    expect(markAcknowledgement).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('a failed probe never overwrites a verdict with a guess', async () => {
    let fail = false
    const notify = vi.fn()
    const host = new AgentLivenessHost({
      panes: () => [{ sessionId: 's1', paneId: 'p1', kind: 'codex', claudeSessionId: null, codexSessionId: null, cwd: '/w', displayName: 'Codex reviewer' }],
      ptyFacts: async () => {
        if (fail) throw new Error('ps failed')
        return { kind: 'codex', startedAt: NOW - 15 * HOUR, lastAgentOutputAt: NOW - 15 * HOUR, deferred: false, agentProcessAlive: true }
      },
      conversationPath: async () => null,
      scrollbackTail: async () => REJECTION,
      interactions: async () => [],
      markAcknowledgement: async () => {},
      tellAgent: async () => {},
      notify,
      now: () => NOW,
    })
    await host.sweep()
    expect(host.livenessOf('s1')).toMatchObject({ liveness: 'stuck' })
    fail = true
    await host.sweep()
    // Still stuck: a probe that could not answer is not evidence it recovered.
    expect(host.livenessOf('s1')).toMatchObject({ liveness: 'stuck' })
    expect(notify).toHaveBeenCalledTimes(1)
  })
})

it('carries runtime failure through the actual sweep/cache/router without failing parked input or notifying the founder', async () => {
  const now = Date.now(), file = await sessionFile()
  const runtimeCapabilities = vi.fn(async () => new Map([['s1', { state: 'runtime-unavailable' as const, checkedAt: now, reason: 'missing-host' }]]))
  const { host, notify, markAcknowledgement } = harness([{ sessionId: 's1', paneId: 'p1', kind: 'codex', displayName: 'Worker', hasSession: file }], { now, runtimeCapabilities, interactions: [{ id: 'parked', at: 1, status: 'pending', kind: 'delegation', source: { sessionId: 'lead', title: 'Lead' }, target: { sessionId: 's1', title: 'Worker' } }] })
  await host.sweep()
  expect(runtimeCapabilities).toHaveBeenCalledTimes(1)
  expect(host.livenessOf('s1')).toMatchObject({ liveness: 'live', capability: { state: 'runtime-unavailable' } })
  expect(host.route('codex')).toMatchObject({ provider: null })
  expect(host.route('codex').reason).toContain('1 runtime unavailable')
  expect(markAcknowledgement).not.toHaveBeenCalled()
  expect(notify).not.toHaveBeenCalled()
})

describe('acknowledgement sweep (lane 201)', () => {
  const NOW = 50 * HOUR
  const DELIVERED = NOW - 6 * 60_000
  const sent = (over: Partial<AckCandidate> = {}): AckCandidate => ({
    id: 'deleg-1', at: DELIVERED - 1_000, updatedAt: DELIVERED, status: 'delivered', kind: 'delegation',
    confirmation: 'unconfirmed',
    source: { sessionId: 'pm', title: 'Lena T.', paneId: 'pm-pane' },
    target: { sessionId: 'w1', title: 'Martin E.' },
    ...over,
  })
  const worker = (over: Partial<Pane> = {}): Pane => ({ sessionId: 'w1', paneId: 'wp1', kind: 'claude', displayName: 'Martin E.', startedAt: NOW - HOUR, ...over })

  it('a pane that WORKED after delivery is acknowledged: no warning, no failure, recorded as acknowledged', async () => {
    const { host, notify, markAcknowledgement, tellAgent } = harness(
      [worker({ lastAgentOutputAt: DELIVERED + 90_000 })], { now: NOW, interactions: [sent()] })
    await host.sweep()
    expect(notify.mock.calls.map((c) => c[0].title)).not.toContain('Assignment not acknowledged')
    expect(tellAgent).not.toHaveBeenCalled()
    expect(markAcknowledgement).toHaveBeenCalledTimes(1)
    expect(markAcknowledgement).toHaveBeenCalledWith('deleg-1', expect.objectContaining({ state: 'acknowledged' }))
  })

  it('a transcript written after delivery acknowledges it too', async () => {
    const now = Date.now(), delivered = now - 6 * 60_000
    const file = await sessionFile() // mtime ≈ now, minutes after delivery
    const { host, tellAgent, markAcknowledgement } = harness(
      [worker({ hasSession: file, lastAgentOutputAt: delivered - 60_000 })],
      { now, interactions: [sent({ at: delivered - 1_000, updatedAt: delivered })] })
    await host.sweep()
    expect(tellAgent).not.toHaveBeenCalled()
    expect(markAcknowledgement).toHaveBeenCalledWith('deleg-1', expect.objectContaining({ state: 'acknowledged' }))
  })

  it('a truly silent pane still warns — the SENDER agent, in its inbox, never a founder toast, never failed', async () => {
    const { host, notify, markAcknowledgement, tellAgent } = harness(
      [worker({ lastAgentOutputAt: DELIVERED - 60_000 })], { now: NOW, interactions: [sent()] })
    await host.sweep()
    expect(markAcknowledgement).toHaveBeenCalledWith('deleg-1', expect.objectContaining({ state: 'unacknowledged' }))
    expect(tellAgent).toHaveBeenCalledTimes(1)
    expect(tellAgent.mock.calls[0][0]).toBe('pm')
    expect(tellAgent.mock.calls[0][1]).toContain('Martin E. has shown no activity since the delegation you sent 6 min ago')
    expect(notify.mock.calls.map((c) => c[0].title)).not.toContain('Assignment not acknowledged')
  })

  it("the brief's own paste echo is not activity", async () => {
    const { host, tellAgent } = harness(
      [worker({ lastAgentOutputAt: DELIVERED + 3_000 })], { now: NOW, interactions: [sent()] })
    await host.sweep()
    expect(tellAgent).toHaveBeenCalledTimes(1)
  })

  it('an unacknowledged row is told once, and a later sign of life clears it', async () => {
    const flagged = sent({ acknowledgement: { state: 'unacknowledged', at: NOW - 60_000 } })
    const silent = harness([worker({ lastAgentOutputAt: DELIVERED - 60_000 })], { now: NOW, interactions: [flagged] })
    await silent.host.sweep()
    expect(silent.tellAgent).not.toHaveBeenCalled()
    expect(silent.notify.mock.calls.map((c) => c[0].title)).not.toContain('Assignment not acknowledged')
    expect(silent.markAcknowledgement).not.toHaveBeenCalled()

    const woke = harness([worker({ lastAgentOutputAt: NOW - 5_000 })], { now: NOW, interactions: [flagged] })
    await woke.host.sweep()
    expect(woke.markAcknowledgement).toHaveBeenCalledWith('deleg-1', expect.objectContaining({ state: 'acknowledged' }))
    expect(woke.tellAgent).not.toHaveBeenCalled()
  })

  /** A ledger that keeps what markAcknowledgement writes, so a second sweep
   *  sees the row the way the real store would hand it back. */
  function liveLedger(h: ReturnType<typeof harness>, rows: AckCandidate[]) {
    h.markAcknowledgement.mockImplementation(async (id, ack) => {
      const row = rows.find((r) => r.id === id)!
      row.acknowledgement = ack
    })
  }

  it('282: a sender whose pane is gone → recorded, never relayed to the founder, not chased on the next sweep', async () => {
    const rows = [sent()]
    const h = harness([worker({ lastAgentOutputAt: DELIVERED - 60_000 })], { now: NOW, interactions: rows })
    liveLedger(h, rows)
    h.tellAgent.mockRejectedValue(new Error('pane pm is gone'))
    await h.host.sweep()
    await h.host.sweep()
    expect(h.notify.mock.calls.map((c) => c[0].title)).not.toContain('Assignment not acknowledged')
    expect(h.tellAgent).toHaveBeenCalledTimes(1) // recorded as told nobody: not chased again
    expect(rows[0].acknowledgement).toMatchObject({ state: 'unacknowledged', evidence: expect.stringContaining('told nobody') })
  })

  it('the row is flagged only AFTER a notice was placed: a live sender that cannot take it yet → not flagged, retried next sweep', async () => {
    const rows = [sent()]
    const sender: Pane = { sessionId: 'pm', paneId: 'pm-pane', kind: 'claude', displayName: 'Lena T.', startedAt: NOW - HOUR, lastAgentOutputAt: NOW - 1_000 }
    const h = harness([worker({ lastAgentOutputAt: DELIVERED - 60_000 }), sender], { now: NOW, interactions: rows })
    liveLedger(h, rows)
    h.tellAgent.mockRejectedValue(new Error('inbox full'))
    await h.host.sweep()
    expect(h.notify.mock.calls.map((c) => c[0].title)).not.toContain('Assignment not acknowledged')
    expect(h.markAcknowledgement).not.toHaveBeenCalled()
    expect(rows[0].acknowledgement).toBeUndefined()

    h.tellAgent.mockResolvedValue(undefined) // the sender is back
    await h.host.sweep()
    expect(h.tellAgent).toHaveBeenCalledTimes(2)
    expect(rows[0].acknowledgement).toMatchObject({ state: 'unacknowledged' })
    const order = [h.tellAgent.mock.invocationCallOrder[1], h.markAcknowledgement.mock.invocationCallOrder[0]]
    expect(order[0]).toBeLessThan(order[1])
  })

  it('a notice placed but not recorded is still never repeated', async () => {
    const rows = [sent()]
    const h = harness([worker({ lastAgentOutputAt: DELIVERED - 60_000 })], { now: NOW, interactions: rows })
    h.markAcknowledgement.mockRejectedValue(new Error('disk full'))
    await h.host.sweep()
    await h.host.sweep()
    expect(h.tellAgent).toHaveBeenCalledTimes(1)
  })
})
