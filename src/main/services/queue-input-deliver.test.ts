import { readFileSync } from 'fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  begin: vi.fn(async () => ({ id: 'int-1' })),
  finish: vi.fn(async () => {}),
  /** What the pane's inbox does with the message (WS-027 r7). */
  typeSubmitWithResult: vi.fn(async (): Promise<{ typed: boolean; submitted: boolean; method: 'bracketed-paste' | 'raw' | 'hook' }> => ({ typed: true, submitted: true, method: 'bracketed-paste' })),
  parked: false as boolean,
  replaced: false,
  replaceBeforeDelivery: false,
  sources: [] as Array<string | undefined>,
  confirm: vi.fn(async () => ({ status: 'unconfirmed', reason: 'not seen within 4s' })),
}))

vi.mock('./agent-interactions', () => ({ interactions: () => ({ begin: h.begin, finish: h.finish }) }))
vi.mock('./pty-manager', () => ({
  ptyManager: {
    getAssignedClaudeSessionId: () => null,
    queueInput: (_id: string, _text: string, meta: { source?: string; beforeDeliver?: () => Promise<void> }) => {
      h.sources.push(meta.source)
      const delivery = (async () => { if (h.replaceBeforeDelivery) h.replaced = true; await meta.beforeDeliver?.(); return h.typeSubmitWithResult() })()
      delivery.catch(() => {})
      return { itemId: 'inbox-1', decided: Promise.resolve(h.parked ? { parked: true, reason: 'someone has typed in this pane', waiting: 1 } : { parked: false, waiting: 0 }), delivery }
    },
  },
  sanitizePasteBody: (s: string) => s,
}))
vi.mock('./tab-store', () => ({
  tabStore: {
    listActiveAgentPanes: () => [
      { sessionId: 'lead', paneId: 'lead-pane', tabId: 'lt', domainId: 'proj', title: 'Orchestrator', tabTitle: 'Orch', cwd: '/w', kind: 'claude', claudeSessionId: 'c-lead' },
      { sessionId: h.replaced ? 'replacement-session' : 's1', paneId: 'p1', tabId: 't1', domainId: 'proj', title: 'Ada', tabTitle: 'Ada', cwd: '/w', kind: h.replaced ? 'codex' : 'claude', claudeSessionId: h.replaced ? null : 'c-ada', codexSessionId: h.replaced ? 'new-rollout' : null },
      { sessionId: 'cx', paneId: 'pcx', tabId: 'tcx', domainId: 'proj', title: 'Codex reviewer', tabTitle: 'Codex', cwd: '/w', kind: 'codex', claudeSessionId: null, codexSessionId: 'rollout-uuid', codexRolloutPath: '/r/rollout.jsonl' },
      { sessionId: 'cx0', paneId: 'pcx0', tabId: 'tcx0', domainId: 'proj', title: 'Codex (undetected)', tabTitle: 'Codex', cwd: '/w', kind: 'codex', claudeSessionId: null, codexSessionId: null },
    ],
  },
}))
vi.mock('./toast', () => ({ pushToast: vi.fn() }))
vi.mock('./agent-receipt', async (orig) => ({
  ...(await orig<typeof import('./agent-receipt')>()),
  watchAgentTranscript: vi.fn(async () => ({ confirm: h.confirm })),
}))

const { deliverQueueInput } = await import('./queue-input-deliver')

beforeEach(() => { vi.clearAllMocks(); h.parked = false; h.sources = []; h.replaced = false; h.replaceBeforeDelivery = false })

describe('deliverQueueInput (shared by queue-input and Health resend)', () => {
  it('records the interaction with both endpoints and finishes it with the transcript receipt', async () => {
    const outcome = await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'Review it', kind: 'review' })
    expect(h.begin).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'review', text: 'Review it',
      source: { sessionId: 'lead', paneId: 'lead-pane', tabId: 'lt', projectId: 'proj', title: 'Orchestrator', cwd: '/w' },
      target: { sessionId: h.replaced ? 'replacement-session' : 's1', paneId: 'p1', tabId: 't1', projectId: 'proj', title: 'Ada', cwd: '/w' },
    }))
    expect(outcome).toMatchObject({ httpStatus: 202, body: { ok: false, confirmed: false, confirmation: 'unconfirmed' } }) // 230: never success unconfirmed
    expect(h.finish).toHaveBeenCalledWith('int-1', 'delivered', undefined, 'unconfirmed')
    expect(h.sources).toEqual(['claude agent in pane lead (agent-chosen title: "Orchestrator")']) // r8: Workspace identity, never the title alone
  })

  it('a CODEX target now gets a real receipt instead of `unsupported`', async () => {
    // The 14:22 failure: this exact call answered ok:true / 'unsupported' and
    // the text was never in the pane. The receipt is the rollout now.
    const { watchAgentTranscript } = await import('./agent-receipt')
    h.confirm.mockResolvedValueOnce({ status: 'confirmed', receivedChars: 9 } as never)
    const outcome = await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 'cx', prompt: 'Review it', kind: 'review' })
    expect(vi.mocked(watchAgentTranscript)).toHaveBeenCalledWith({ codexSessionId: 'rollout-uuid', rolloutPath: '/r/rollout.jsonl', cwd: '/w' })
    expect(outcome).toMatchObject({ httpStatus: 200, interaction: 'delivered', body: { confirmed: true, confirmation: 'transcript' } })
    expect(h.finish).toHaveBeenCalledWith('int-1', 'delivered', undefined, 'transcript')
  })

  it('501: anchors a waiting message to the replacement provider at delivery time', async () => {
    const { watchAgentTranscript } = await import('./agent-receipt')
    h.replaceBeforeDelivery = true
    h.confirm.mockResolvedValueOnce({ status: 'confirmed', receivedChars: 9 } as never)
    const outcome = await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'Review it' })
    expect(watchAgentTranscript).toHaveBeenCalledWith({ codexSessionId: 'new-rollout', rolloutPath: undefined, cwd: '/w' })
    expect(outcome.body).toMatchObject({ confirmed: true, confirmation: 'transcript' })
  })

  it('a Codex brief that does NOT land is reported unconfirmed, not as a success with a receipt', async () => {
    const outcome = await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 'cx', prompt: 'Review it', kind: 'review' })
    expect(outcome.body).toMatchObject({ confirmed: false, confirmation: 'unconfirmed' })
    // The ack watchdog chases this one; 'unsupported' told nobody anything.
    expect(h.finish).toHaveBeenCalledWith('int-1', 'delivered', undefined, 'unconfirmed')
  })

  it('a Codex pane whose session id is not detected yet has no receipt to open', async () => {
    const { watchAgentTranscript } = await import('./agent-receipt')
    const outcome = await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 'cx0', prompt: 'Review it', kind: 'review' })
    expect(vi.mocked(watchAgentTranscript)).not.toHaveBeenCalled()
    expect(outcome.body).toMatchObject({ confirmation: 'unsupported' })
  })

  it('leaves a not-submitted delivery pending (a resend could duplicate it)', async () => {
    h.typeSubmitWithResult.mockResolvedValueOnce({ typed: false, submitted: false, method: 'bracketed-paste' })
    const outcome = await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'x' })
    expect(outcome.httpStatus).toBe(202)
    expect(h.finish).not.toHaveBeenCalled()
  })

  it('WS-027 r7: a touched composer answers 202 parked at once; a later hook delivery finishes the record with the hook receipt', async () => {
    h.parked = true
    let release!: (r: { typed: boolean; submitted: boolean; method: 'hook' }) => void
    h.typeSubmitWithResult.mockImplementationOnce(() => new Promise((r) => { release = r }))
    const outcome = await deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'x' })
    expect(outcome).toMatchObject({ httpStatus: 202, interaction: 'pending', body: { parked: true, inboxItemId: 'inbox-1' } })
    expect(h.finish).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    release({ typed: false, submitted: false, method: 'hook' })
    await vi.waitFor(() => expect(h.finish).toHaveBeenCalledWith('int-1', 'delivered', undefined, 'hook'))
  })

  it('marks the record failed and rethrows when the agent never became ready', async () => {
    h.typeSubmitWithResult.mockRejectedValueOnce(new Error('agent never became ready'))
    await expect(deliverQueueInput({ sourceSessionId: 'lead', targetSessionId: 's1', prompt: 'x' })).rejects.toThrow('never became ready')
    expect(h.finish).toHaveBeenCalledWith('int-1', 'failed', 'agent never became ready')
  })
})

describe('parity with the inline POST /api/agents/queue-input route', () => {
  it('both run the same delivery steps in the same order and record the receipt', () => {
    const api = readFileSync('src/main/services/api-server.ts', 'utf8')
    const route = api.slice(api.indexOf("app.post('/api/agents/queue-input'"), api.indexOf("app.get('/api/agents/interactions'"))
    const fn = readFileSync('src/main/services/queue-input-deliver.ts', 'utf8')
    const steps = ['listActiveAgentPanes()', 'interactions().begin(', 'transcriptTargetForPane(', 'getAssignedClaudeSessionId(', 'ptyManager.queueInput(', 'source: hookSender(', 'watchAgentTranscript(', 'onUndeliverable:', 'interactions().finish(', 'w.confirm(sanitizePasteBody(', 'queueInputOutcome(', "outcome.interaction !== 'pending'", 'handle.decided', "'failed', msg", 'parkedResponse(', 'settle(await handle.delivery)']
    for (const src of [route, fn]) {
      const at = steps.map((step) => src.indexOf(step))
      expect(at.every((i) => i >= 0), JSON.stringify(steps.filter((_, i) => at[i] < 0))).toBe(true)
      expect([...at].sort((a, b) => a - b)).toEqual(at)
      expect(src).toContain('outcome.body.confirmation')
    }
    // Same endpoint identity fields on both sides.
    const fields = (src: string) => src.match(/return \{ sessionId,[^}]*\}/)?.[0]
    expect(fields(fn)).toBe(fields(route))
  })
})
