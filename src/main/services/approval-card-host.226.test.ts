import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 226 · the founder (screenshot via the BirdBite lead): "the agent — Agent wants to run a command" showed "No picture
 * attached" — he was asked to approve blind — and the card stayed after the prompt was answered. Live log, 10:02–10:04:
 * approval 803e9538 (Bash, destructive) posted card 85cb4faa with ONE markdown artifact; declined in the pane at
 * 10:04:17 and withdrawn the same second (the stale card is the renderer's; see JudgeViewer.command.226.test.tsx).
 * Here: a real PermissionRequest through the REAL approvals host posts a card whose body IS the command, and the
 * answer in the pane withdraws it.
 */
const f = vi.hoisted(() => ({ posted: [] as any[], withdrawn: [] as string[] }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no db') }, domains: {} }))
vi.mock('./toast', () => ({ pushToast: vi.fn(), resolveApprovalNotice: vi.fn(), resolvePaneQuestion: vi.fn() }))
vi.mock('./pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}), queueInput: () => ({ delivery: Promise.resolve() }) } }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ agentModes: {} }),
  getApprovalPrefsSync: () => ({ enabled: true, leadMayAllow: true, leadWindowMin: 3, cardDeadlineMin: 10 }),
}))
vi.mock('./approval-allowlist', async (orig) => ({ ...(await orig<object>()), readFounderAllowRules: () => [] }))
vi.mock('./question-coordinator', () => ({ resolveQuestionOwner: async () => null }))
vi.mock('./judge-service', () => ({
  postJudgeCard: async (card: any) => { f.posted.push(card); return { ok: true, card: { id: `card-${f.posted.length}` } } },
  withdrawPromptCard: (id: string) => { f.withdrawn.push(id) },
}))
vi.mock('./tab-store', () => ({ tabStore: {
  listActiveAgentPanes: () => [{ sessionId: 'mila-live', paneId: 'mila-pane', tabId: 'mila-tab', domainId: null, kind: 'claude', displayName: 'Mila E. — Agent', title: 'Mila E.', tabTitle: 'Mila', agentIdentity: { name: 'Mila E. — Agent' } }],
} }))

let dir = '', transcript = ''
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); f.posted = []; f.withdrawn = []; dir = mkdtempSync(join(tmpdir(), 'approval-226-')); transcript = join(dir, 'mila.jsonl'); writeFileSync(transcript, '') })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })
const line = (o: unknown) => appendFileSync(transcript, JSON.stringify(o) + '\n')

async function hook(input: Record<string, unknown>) {
  const { approvals } = await import('./permission-approvals-host')
  return approvals().request({ paneId: 'mila-live', tool: 'Bash', input, cwd: '/w/hw', transcriptPath: transcript })
}

describe('226 · the approval card a PermissionRequest posts', () => {
  it('H1 · its body is the exact command (tool, cwd, the agent\'s stated intent), never a picture slot', async () => {
    const input = { command: 'rm -rf build && git clean -fdx', description: 'Clean the build before the release' }
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'The release build is stale.' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input }] } })
    await hook(input)
    expect(f.posted).toHaveLength(1)
    expect(f.posted[0].artifacts[0]).toEqual({ kind: 'command', command: 'rm -rf build && git clean -fdx', tool: 'Bash', cwd: '/w/hw', intent: 'Clean the build before the release' })
  })

  it('H2 · with no description, the intent is what the agent said right before the call', async () => {
    const input = { command: 'git push --force origin main' }
    line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Tests pass. Pushing the rebased branch so CI picks it up.' }, { type: 'tool_use', id: 'toolu_2', name: 'Bash', input }] } })
    await hook(input)
    expect(f.posted[0].artifacts[0]).toMatchObject({ kind: 'command', command: 'git push --force origin main', intent: 'Tests pass. Pushing the rebased branch so CI picks it up.' })
  })

  it('H3 · a Bash call with no command text: the card says it could not be named (command null), never an empty body', async () => {
    await hook({ description: 'x' })
    expect(f.posted[0].artifacts[0]).toMatchObject({ kind: 'command', command: null, tool: 'Bash' })
  })

  it('H4 · answered in the pane → the card is withdrawn within one tick', async () => {
    const input = { command: 'rm -rf build' }
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_3', name: 'Bash', input }] } })
    await hook(input)
    expect(f.withdrawn).toEqual([])
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_3', content: 'The user doesn\'t want to proceed', is_error: true }] } })
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.dynamicImportSettled?.()
    expect(f.withdrawn).toEqual(['card-1'])
  })

  // 226-r2 · Verifier G F1: `echo AAAA…(4100)… ; rm -rf …TAIL` reached the card as its first 4000 characters, unmarked, with
  // Approve enabled — the founder could approve a tail he never saw.
  const TAIL = ' ; rm -rf /private/tmp/vg226-danger-TAIL'
  it('H6 (r2) · a command over 4000 characters reaches the card WHOLE: the tail an approve would run is on it', async () => {
    const command = `echo ${'A'.repeat(4100)}${TAIL}`
    await hook({ command })
    const card = f.posted[0], c = card.artifacts[0]
    expect(c.command).toBe(command)
    expect(c.total).toBeUndefined()
    const { approveBlocked, JUDGE_LIMITS } = await import('../../shared/judge')
    expect(approveBlocked(card)).toBeNull()
    // The details text still fits a card (an inline markdown artifact over the cap refuses the whole card).
    expect(card.artifacts[1].text.length).toBeLessThanOrEqual(JUDGE_LIMITS.inlineChars)
  })

  it('H7 (r2) · past the card\'s cap the command is cut AND says so, and Approve is refused ("Open the agent to see the whole command")', async () => {
    const command = `echo ${'A'.repeat(70_000)}${TAIL}`
    await hook({ command })
    const card = f.posted[0], c = card.artifacts[0]
    const { approveBlocked, JUDGE_LIMITS } = await import('../../shared/judge')
    expect(JUDGE_LIMITS.commandChars).toBeGreaterThanOrEqual(16_000)
    expect(c.command).toBe(command.slice(0, JUDGE_LIMITS.commandChars))
    expect(c.total).toBe(command.length)
    expect(approveBlocked(card)).toMatch(/Open the agent to see the whole command/)
    expect(card.artifacts[1].text.length).toBeLessThanOrEqual(JUDGE_LIMITS.inlineChars)
    expect(card.artifacts[1].text).toMatch(/cut/i)
  })
})
