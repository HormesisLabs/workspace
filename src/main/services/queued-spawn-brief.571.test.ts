/**
 * 571: a spawn the budget held. The two reviewers of 5 Nov ran for 2 h at an empty prompt: `openClaudePane({ brief })`
 * reached a pane only through an automatic lane, so on a shared checkout the brief was dropped and nobody was told.
 */
import { describe, it, expect, vi } from 'vitest'
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) }, app: { getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./agent-handbook-host', () => ({ firstBriefs: { take: () => null } }))
vi.mock('./delivery-plumbing', () => ({ tellSender: vi.fn() }))
vi.mock('./pty-manager', () => ({ ptyManager: {} }))
vi.mock('./queue-input-deliver', () => ({ deliverQueueInput: vi.fn() }))
import { afterQueuedSpawn, spawnBriefText, type QueuedSpawnDeps } from './queued-spawn-brief'
import type { QueuedStartOutcome } from './pty-manager'

function harness(over: Partial<QueuedSpawnDeps> = {}) {
  let onDelivered: (() => void) | undefined
  let watcher: ((o: QueuedStartOutcome) => void) | undefined
  const deps = {
    deliver: vi.fn(async (input: { onDelivered?: () => void }) => { onDelivered = input.onDelivered; return { httpStatus: 202, interaction: 'pending', body: { parked: true } } }),
    firstBrief: vi.fn((_s: string, p: string) => `GUIDE\n${p}`),
    restoreFirstBrief: vi.fn(),
    tell: vi.fn(async () => 'sender'),
    watchStart: vi.fn((_s: string, fn: (o: QueuedStartOutcome) => void) => { watcher = fn; return true }),
    noteLaneBrief: vi.fn(),
    ...over,
  }
  return { deps: deps as unknown as QueuedSpawnDeps & typeof deps, delivered: () => onDelivered?.(), watcher: (o: QueuedStartOutcome) => watcher?.(o) }
}
const SPAWN = { sessionId: 's1', title: 'Norah Z. (2)', spawnerSessionId: 'lead' }

describe('571: a held spawn with a brief', () => {
  it('parks it through the recorded delivery path, with the role guide, on a pane that has no lane', async () => {
    const h = harness()
    await expect(afterQueuedSpawn({ ...SPAWN, brief: '/Users/x/Work/brief.md' }, h.deps)).resolves.toEqual({ briefParked: true })
    expect(h.deps.deliver).toHaveBeenCalledWith(expect.objectContaining({ sourceSessionId: 'lead', targetSessionId: 's1', kind: 'delegation', prompt: 'GUIDE\nYour task brief is /Users/x/Work/brief.md. Read it in full, then do the work.' }))
    expect(h.deps.watchStart).not.toHaveBeenCalled()
  })

  it('tells the spawner once when the brief reaches the agent, and not before', async () => {
    const h = harness()
    await afterQueuedSpawn({ ...SPAWN, brief: 'review 881' }, h.deps)
    expect(h.deps.tell).not.toHaveBeenCalled()
    h.delivered()
    expect(h.deps.tell).toHaveBeenCalledTimes(1)
    expect(h.deps.tell).toHaveBeenCalledWith(expect.objectContaining({ event: 'queued-pane-started', senderSessionId: 'lead', text: expect.stringContaining('its brief was typed') }))
  })

  it('records it on an automatic lane, so the lane does not type it a second time', async () => {
    const h = harness()
    await afterQueuedSpawn({ ...SPAWN, brief: '/b.md', laneId: 'auto/x' }, h.deps)
    expect(h.deps.noteLaneBrief).toHaveBeenCalledWith('auto/x', 'parked')
    h.delivered()
    expect(h.deps.noteLaneBrief).toHaveBeenCalledWith('auto/x', 'delivered')
  })

  it('a brief that cannot be parked is said to the spawner, and the spawn still answers', async () => {
    const h = harness({ deliver: vi.fn(async () => { throw new Error('ledger down') }) as unknown as QueuedSpawnDeps['deliver'] })
    await expect(afterQueuedSpawn({ ...SPAWN, brief: 'x' }, h.deps)).resolves.toEqual({ briefParked: false })
    expect(h.deps.tell).toHaveBeenCalledWith(expect.objectContaining({ event: 'queued-pane-failed' }))
    expect(h.deps.restoreFirstBrief).toHaveBeenCalledWith('s1', 'GUIDE\nx') // the next brief still owes the guide
  })

  it('a pane admitted just after its hold is typed into at once: the spawn answers without waiting for the agent', async () => {
    vi.useFakeTimers()
    try {
      const h = harness({ deliver: vi.fn(() => new Promise(() => {})) as unknown as QueuedSpawnDeps['deliver'] })
      const answer = afterQueuedSpawn({ ...SPAWN, brief: 'x', laneId: 'auto/x' }, h.deps)
      await vi.advanceTimersByTimeAsync(2_000)
      await expect(answer).resolves.toEqual({ briefParked: true })
      expect(h.deps.noteLaneBrief).toHaveBeenCalledWith('auto/x', 'parked')
    } finally { vi.useRealTimers() }
  })
})

describe('571: a held spawn with no brief', () => {
  it.each([
    ['started', 'queued-pane-started', /started/],
    ['failed', 'queued-pane-failed', /could not start/],
    ['closed', 'queued-pane-failed', /closed before it started/],
  ] as const)('%s tells the spawner', async (outcome, event, text) => {
    const h = harness()
    await afterQueuedSpawn(SPAWN, h.deps)
    h.watcher(outcome)
    expect(h.deps.tell).toHaveBeenCalledWith(expect.objectContaining({ event, text: expect.stringMatching(text) }))
  })

  it('a pane the human opened has nobody to tell', async () => {
    const h = harness()
    await afterQueuedSpawn({ sessionId: 's1', title: 'x', spawnerSessionId: null }, h.deps)
    expect(h.deps.watchStart).not.toHaveBeenCalled()
  })
})

describe('571: the brief text', () => {
  it('a path with spaces is a pointer (worker trees live under Application Support); anything else is the brief', () => {
    expect(spawnBriefText('/Users/a/Library/Application Support/x/BRIEF.md')).toBe('Your task brief is /Users/a/Library/Application Support/x/BRIEF.md. Read it in full, then do the work.')
    expect(spawnBriefText('Review lane 881 and report.')).toBe('Review lane 881 and report.')
    expect(spawnBriefText('/tmp/a\nthen do b')).toBe('/tmp/a\nthen do b')
  })
})
