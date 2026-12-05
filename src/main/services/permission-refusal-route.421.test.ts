import { readFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'
import { PERMISSION_DENIED_EVENT, refusalIncident } from '../../shared/permission-refusal'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'

/**
 * 421 · 12 Oct: the agent's commit was refused twice by the permission check (auto mode). No prompt is drawn for a
 * refusal; her turn ended on prose that only stated the wait, and nothing reached Needs you for hours.
 *
 * Through the REAL routes: /api/agent-permission-denied (the PermissionDenied hook), /api/agent-tool-done and the Stop
 * branch of /api/toast, the last two sliced out of api-server.ts as notification-question-not-permission.test.ts does.
 */
const f = vi.hoisted(() => ({ userData: '', sent: [] as any[], native: [] as any[], state: 'working', typedAt: undefined as number | undefined, hookState: [] as any[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => false, isMinimized: () => false, webContents: { send: (_: string, p: any) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return true } on() {} show() { f.native.push(this) } },
  app: { getName: () => 'Workspace', getPath: () => f.userData },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('./database', () => ({ getDb: () => { throw Error('no branding query') }, domains: {} }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
vi.mock('./memory', () => ({ memoryRequest: async () => ({ status: 'available' }) }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({ 'amira-live': f.state }), humanKeyAt: () => f.typedAt, hookIsForeign: () => false,
  getSession: (id: string) => id === 'amira-live' ? { kind: 'claude' } : undefined,
} }))
vi.mock('./settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: true, minSeverity: 'info', muteAll: false, agentModes: {} }) }))
vi.mock('./tab-store', () => {
  const pane = { tabId: 'amira-tab', leaf: { id: 'amira-pane', sessionId: 'amira-live', paneKind: 'claude', agentIdentity: { name: 'Amira', role: 'Marketing' } } }
  return { tabStore: {
    findPaneBySessionId: (id: string) => id === 'amira-live' ? pane : undefined,
    findLeafBySession: (id: string) => id === 'amira-live' ? { tabId: 'amira-tab', leaf: pane.leaf } : undefined,
    findPaneById: () => undefined, getTabDomainId: () => 'labs',
    get: () => ({ domainId: 'labs' }), getTabDisplayName: () => 'Amira',
  } }
})

beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers()
  f.userData = mkdtempSync(join(tmpdir(), 'hw421-route-')); f.sent = []; f.native = []; f.state = 'working'; f.typedAt = undefined; f.hookState = []
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); rmSync(f.userData, { recursive: true, force: true }) })

const KEY = 'ab12cd34ef56ab12cd34ef56'
const COMMIT = { paneId: 'amira-live', tool: 'Bash', key: KEY, action: 'git-commit', sessionId: 'conv-1' }
/** Her real final message of the blocked turn (REAL-STRINGS.md), abridged in its list only. */
const AMIRA = [
  'Lena\'s note asks for nothing I can do without the founder: every remaining item sits inside the route-move commit, which the permission check on my pane has refused twice as a production deploy. So the push is not ready, and nothing is pushed.',
  '',
  '- **Her point (2):** already done. `SEO-NOTES.md` section 3 now carries Ada\'s sentence, and no offer, price or rating was added.',
  '',
  '**What unblocks it:** the founder types his go in my pane, with his yes on taking down the compare page. If the check still refuses after that, he will need to approve the prompt or add a permission rule, and I will say so at once.',
  '',
  'After his go I make that one commit, run the suites and the production build, then tell Lena the push is ready.',
].join('\n')

async function denied(body: Record<string, unknown>) {
  const { handlePermissionDenied } = await import('./permission-refusal-host')
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handlePermissionDenied({ body } as any, res as any)
  return res
}

/** Run the production route callback, with transport and state IO substituted. */
async function route(kind: 'toast' | 'tool-done', body: Record<string, unknown>) {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const toolDone = kind === 'tool-done'
  const start = source.indexOf(toolDone ? "app.post('/api/agent-tool-done'" : "app.post('/api/toast'")
  const end = source.indexOf(toolDone ? '  // ── Toast' : '  // ── Projects', start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const script = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const { pushToast, clearNativePermissionSlot, resolvePaneQuestion } = await import('./toast')
  const host = await import('./permission-refusal-host')
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {},
    clearNativePermissionSlot, resolvePaneQuestion,
    settleCoordinatorPermission: (await import('./permission-coordinator')).settleCoordinatorPermission,
    pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: vi.fn(), isResumeIdleNudge: () => false,
    ptyManager: { takeInboxForHook: () => null, clearAgentBlockedOnToolUse: () => {}, setAgentHookState: (...a: unknown[]) => { f.hookState.push(a) }, getSpawnedAt: () => 1 },
    resolveAgentPane: () => undefined, callerSession: () => 'amira-live',
    tabStore: (await import('./tab-store')).tabStore,
    hookCaller: (await import('./hook-inbox-routes')).hookCaller,
    stopRefusal: host.stopRefusal, refusalToast: host.refusalToast, refusalToolRan: host.refusalToolRan,
    PERMISSION_DENIED_EVENT, refusalIncident,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handle({ body, header: () => undefined }, res)
  expect(res.status).not.toHaveBeenCalled()
  return res
}
const stop = (lastMessage: string, extra: Record<string, unknown> = {}) => route('toast', { paneId: 'amira-live', agent: 'claude', kind: 'stop', title: 'Claude done', lastMessage, severity: 'info', ttlMs: 5000, ...extra })
/** Wording B (the founder's pick, 13 Oct): the title names what was blocked; the body says why nobody was asked. */
const TITLE = (what: string) => `Amira (Marketing) needs your answer: Blocked: ${what} was refused`
const BODY = (label = '') => `The permission check refused it${label ? ` (${label})` : ''} and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.`
const cards = () => f.sent.filter(n => !n.resolvedAttentionKey && !n.updateOnly)
const card = () => cards().at(-1)
const resolved = () => f.sent.filter(n => n.resolvedAttentionKey).map(n => n.resolvedAttentionKey)

describe('421: a refused tool call reaches a person', () => {
  it('the control: without the refusal hook, her real final message raises nothing (the 12 Oct silence)', async () => {
    const res = await stop(AMIRA)
    expect(res.json).toHaveBeenCalledWith({ ok: true })
    expect(cards()).toEqual([])
  })

  it('refused once, the turn ends without the action done: ONE item, whatever the closing prose says', async () => {
    expect((await denied(COMMIT)).json).toHaveBeenCalledWith({ ok: true })
    expect(cards()).toEqual([]) // nothing while the turn still runs
    const res = await stop(AMIRA)
    expect(res.json).toHaveBeenCalledWith({ ok: true, awaiting: true })
    expect(cards()).toHaveLength(1)
    expect(card().agentNotice).toMatchObject({ kind: 'question', sourceEvent: PERMISSION_DENIED_EVENT, incidentId: `refusal:${KEY}`, turnWait: { kind: 'refusal', rule: 'permission-denied' } })
    expect(card().detail).toBe(BODY())
    // What the founder reads: the agent by name, then the built line.
    expect(card().title).toBe(TITLE('a git commit (Bash)'))
    expect(card().presentation).toMatchObject({ kind: 'answer', label: 'Needs your answer' })
    expect(card().ttlMs).toBe(0)
    expect(card().source).toMatchObject({ tabId: 'amira-tab' }) // one click opens that pane
    expect(card().actions?.[0]).toEqual({ label: 'Show agent', action: 'show-agent' })
    // The pane itself reads as waiting on a human, not as done.
    expect(f.hookState.at(-1)).toEqual(['amira-live', 'stop', undefined, true, true])
  })

  it('the item carries nothing of her message or command', async () => {
    await denied(COMMIT)
    await stop(AMIRA)
    const shown = JSON.stringify([card().title, card().detail, card().agentNotice.turnWait])
    for (const part of ['route-move', 'compare page', 'SEO-NOTES', 'Lena']) expect(shown, part).not.toContain(part)
  })

  // 441 r3 (founder, 18 Oct, ruling a): this reverses 421's "other tools running do not close it". An agent that
  // completed a later tool call has moved on, and its refusal raises nothing.
  it('441 r3: a turn that carried on with other tools raises nothing: the agent moved on', async () => {
    await denied({ ...COMMIT, action: 'delete', label: 'Irreversible Local Destruction' })
    await route('tool-done', { paneId: 'amira-live', toolKey: 'ffffffffffffffffffffffff' })
    await route('tool-done', { paneId: 'amira-live', toolKey: 'eeeeeeeeeeeeeeeeeeeeeeee' })
    await stop('I wrote `free-disk.sh` for you to run and carried on with the review. DELIVERED: review notes in REVIEW.md.')
    expect(cards()).toEqual([])
  })

  it('a refusal the turn ends on, with no later call, still raises: the delete is the founder\'s', async () => {
    await denied({ ...COMMIT, action: 'delete', label: 'Irreversible Local Destruction' })
    await stop('I wrote `free-disk.sh` for you to run. DELIVERED: review notes in REVIEW.md.')
    expect(cards()).toHaveLength(1)
    expect(card().title).toBe(TITLE('a delete (Bash)'))
    expect(card().detail).toBe(BODY('Irreversible Local Destruction'))
    // A delete is the founder's to allow: addressed to him, with the reason it skipped the lead.
    expect(card().attention).toMatchObject({ to: 'founder', rule: 'refusal:founder-only' })
    expect(card().intendedResponder).toMatchObject({ kind: 'human' })
  })

  it('a refusal the agent got round in the same turn (the same call ran) is not an ask', async () => {
    await denied(COMMIT)
    await route('tool-done', { paneId: 'amira-live', toolKey: KEY })
    const res = await stop('Done: the commit is in. DELIVERED: route move committed.')
    expect(res.json).toHaveBeenCalledWith({ ok: true })
    expect(cards()).toEqual([])
  })

  it('the second refusal of the same action raises at once, and the turn end does not raise a second item', async () => {
    await denied(COMMIT)
    const second = await denied(COMMIT)
    expect(second.json).toHaveBeenCalledWith({ ok: true, raised: true })
    expect(cards()).toHaveLength(1)
    expect(card().detail).toContain('It was refused 2 times.')
    const key = card().attentionKey
    await stop(AMIRA)
    expect(cards()).toHaveLength(1)
    expect(resolved()).not.toContain(key)
  })

  it('it stays open across later turns in which the agent only restates the block (her case)', async () => {
    await denied(COMMIT)
    await stop(AMIRA)
    const key = card().attentionKey
    expect(key).toBeTruthy()
    // A woken turn: more text, another end, no tool call. Nobody typed.
    await stop('Still blocked on the same commit; nothing new from my side.')
    await stop(AMIRA)
    expect(resolved()).not.toContain(key)
    expect(cards()).toHaveLength(1)
  })

  it('441 r3: it closes when the agent completes a later tool call, and is never raised again', async () => {
    await denied({ ...COMMIT, callId: '1111aaaa2222bbbb' })
    await stop(AMIRA)
    const key = card().attentionKey
    await route('tool-done', { paneId: 'amira-live', toolKey: 'dddddddddddddddddddddddd' })
    expect(resolved()).toContain(key)
    // A later Stop's transcript read still lists the same refused call: it is not raised again (ruling d).
    await stop(AMIRA, { turnRefusals: [{ tool: 'Bash', key: KEY, action: 'git-commit', callIds: ['1111aaaa2222bbbb'] }] })
    expect(cards()).toHaveLength(1)
  })

  it('it closes when the same action later succeeds', async () => {
    await denied(COMMIT)
    await stop(AMIRA)
    const key = card().attentionKey
    await route('tool-done', { paneId: 'amira-live', toolKey: KEY })
    expect(resolved()).toContain(key)
  })

  it('it closes when the human typed in that pane after it, at the pane\'s next boundary', async () => {
    await denied(COMMIT)
    await stop(AMIRA)
    const key = card().attentionKey
    f.typedAt = Date.now() + 1000
    await route('tool-done', { paneId: 'amira-live', toolKey: 'dddddddddddddddddddddddd' })
    expect(resolved()).toContain(key)
  })

  it('a subagent\'s refusal, a foreign pane and a malformed report raise nothing', async () => {
    expect((await denied({ ...COMMIT, subagent: true })).json).toHaveBeenCalledWith({ ok: true, suppressed: 'subagent' })
    expect((await denied({ ...COMMIT, paneId: 'someone-elses-pty' })).json).toHaveBeenCalledWith({ ok: true, suppressed: 'unknown-pane' })
    expect((await denied({ ...COMMIT, key: 'git commit -m secret' })).status).toHaveBeenCalledWith(400)
    await stop(AMIRA)
    expect(cards()).toEqual([])
  })

  it('a hostile action or label from the hook never reaches the item', async () => {
    await denied({ ...COMMIT, action: 'rm -rf /Users/x', label: 'TOKEN=sk_live_9' })
    await stop(AMIRA)
    expect(card().title).toBe(TITLE('a Bash command'))
    expect(card().detail).toBe(BODY())
  })

  // ── r2: the same item when the PermissionDenied hook never fired (the Stop hook read the refusal in the transcript) ──
  const ID_A = '1111aaaa2222bbbb', ID_B = '3333cccc4444dddd'
  const fromTranscript = (extra: Record<string, unknown> = {}) => ({ tool: 'Bash', key: KEY, action: 'git-commit', callIds: [ID_A], ...extra })

  it('r2: no hook at all: the Stop\'s transcript read raises the SAME item for her real closing message', async () => {
    const res = await stop(AMIRA, { turnRefusals: [fromTranscript({ label: 'Production Deploy' })] })
    expect(res.json).toHaveBeenCalledWith({ ok: true, awaiting: true })
    expect(cards()).toHaveLength(1)
    expect(card().agentNotice).toMatchObject({ kind: 'question', sourceEvent: PERMISSION_DENIED_EVENT, incidentId: `refusal:${KEY}`, turnWait: { kind: 'refusal', rule: 'permission-denied' } })
    expect(card().title).toBe(TITLE('a git commit (Bash)'))
    expect(card().detail).toBe(BODY('Production Deploy'))
  })

  // r3 (review 6): A and B were refused in ONE turn. Before, the item showed B and marked A told with it, unseen.
  it('r3: the real refusals A and B of 12 Oct (two deletes in one turn): ONE item that counts both, the founder\'s', async () => {
    await stop('I wrote `free-disk.sh` for you to run and carried on. DELIVERED: REVIEW.md.', { turnRefusals: [
      { tool: 'Bash', key: 'aaaaaaaaaaaaaaaaaaaaaaaa', action: 'delete', label: 'Irreversible Local Destruction', callIds: [ID_A] },
      { tool: 'Bash', key: 'bbbbbbbbbbbbbbbbbbbbbbbb', action: 'delete', callIds: [ID_B] },
    ] })
    expect(cards()).toHaveLength(1)
    expect(card().title).toBe('Amira (Marketing) needs your answer: Blocked: 2 actions were refused')
    expect(card().detail).toBe('The permission check refused a delete (Bash) (2 different calls) and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.')
    // Filed under B, the newer of the two.
    expect(card().agentNotice.incidentId).toBe('refusal:bbbbbbbbbbbbbbbbbbbbbbbb')
    expect(card().attention).toMatchObject({ to: 'founder', rule: 'refusal:founder-only' })
  })

  it('r2: the real refusal C of 12 Oct (an MCP tool): its name without the server, so the line still ends on "was refused"', async () => {
    await stop('I could not relay the go.', { turnRefusals: [{ tool: 'mcp__hormesis-workspace__workspace_agents_queueInput', key: 'cccccccccccccccccccccccc', callIds: ['5555eeee6666ffff'] }] })
    expect(cards()).toHaveLength(1)
    expect(card().title).toBe(TITLE('workspace_agents_queueInput'))
    expect(card().detail).toBe(BODY())
  })

  it('r3: an ordinary commit and a delete refused in one turn: one item naming both, straight to the founder (the delete is his)', async () => {
    const DEL = 'dddddddddddddddddddddddd'
    await stop(AMIRA, { turnRefusals: [{ tool: 'Bash', key: DEL, action: 'delete', callIds: [ID_A] }, fromTranscript({ callIds: [ID_B] })] })
    expect(cards()).toHaveLength(1)
    expect(card().title).toBe('Amira (Marketing) needs your answer: Blocked: 2 actions were refused')
    expect(card().detail).toBe('The permission check refused a delete (Bash) and a git commit (Bash) and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.')
    expect(card().attention).toMatchObject({ to: 'founder', rule: 'refusal:founder-only' })
    const both = card().attentionKey
    // 441 r3 (ruling a): the commit runs: the agent moved on, so the item closes, and nothing is raised for the delete.
    await route('tool-done', { paneId: 'amira-live', toolKey: KEY })
    await vi.advanceTimersByTimeAsync(1)
    expect(resolved()).toContain(both)
    expect(cards()).toHaveLength(1)
  })

  // r3 (review 3): the turn's closing words are not a second question beside the refusal's item, and a question in a
  // LATER turn that has no refusal of its own is not swallowed by it.
  it('r3: the item already up stays the one item whatever this turn\'s closing words; the pane reads as waiting', async () => {
    await denied({ ...COMMIT, callId: ID_A })
    await denied({ ...COMMIT, callId: ID_B })
    expect(cards()).toHaveLength(1)
    const key = card().attentionKey
    f.hookState = []
    for (const words of ['Can you approve this action?', 'Should I try the push another way, or will you run it?', AMIRA]) {
      const res = await stop(words, { turnRefusals: [fromTranscript({ callIds: [ID_A, ID_B] })] })
      expect(res.json).toHaveBeenCalledWith({ ok: true, awaiting: true })
    }
    expect(cards()).toHaveLength(1)
    expect(f.sent.filter(n => n.updateOnly)).toEqual([])
    expect(resolved()).not.toContain(key)
    expect(f.hookState.at(-1)).toEqual(['amira-live', 'stop', undefined, true, true])
    // Its close on success is intact.
    await route('tool-done', { paneId: 'amira-live', toolKey: KEY })
    expect(resolved()).toContain(key)
  })

  it('r3: a question in a LATER turn, with no refusal of its own, is an ordinary question and is raised', async () => {
    await denied({ ...COMMIT, callId: ID_A })
    await stop(AMIRA, { turnRefusals: [fromTranscript()] })
    expect(card().agentNotice.sourceEvent).toBe(PERMISSION_DENIED_EVENT)
    await stop('Which of the two headlines do you want on the landing page?')
    expect(cards()).toHaveLength(2)
    expect(card().agentNotice).toMatchObject({ kind: 'question', sourceEvent: 'claude-hook:stop' })
    expect(card().title).not.toContain('refused')
  })

  it('r2: a refusal heard by the hook AND read in the transcript counts once; a second Stop of the same turn adds nothing', async () => {
    await denied({ ...COMMIT, callId: ID_A })
    await stop(AMIRA, { turnRefusals: [fromTranscript()] })
    expect(cards()).toHaveLength(1)
    expect(card().detail).not.toContain('times')
    await stop(AMIRA, { turnRefusals: [fromTranscript()], stopHookActive: true })
    expect(cards()).toHaveLength(1)
  })

  it('r2: refused again in a later turn (transcript only): the same item is updated with the count, not a second one', async () => {
    await stop(AMIRA, { turnRefusals: [fromTranscript()] })
    const key = card().attentionKey
    await stop(AMIRA, { turnRefusals: [fromTranscript({ callIds: [ID_B] })] })
    // An update of the card already up (no second card, no new sound), carrying the count.
    expect(cards()).toHaveLength(1)
    const update = f.sent.filter(n => n.updateOnly).at(-1)
    expect(update.attentionKey).toBe(key)
    expect(update.detail).toContain('It was refused 2 times.')
    expect(resolved()).not.toContain(key)
  })

  it('r2: it closes when the same call later runs, and stays open across turns that only restate the block', async () => {
    await stop(AMIRA, { turnRefusals: [fromTranscript()] })
    const key = card().attentionKey
    await stop('Still blocked on the same commit; nothing new from my side.')
    expect(resolved()).not.toContain(key)
    expect(cards()).toHaveLength(1)
    await route('tool-done', { paneId: 'amira-live', toolKey: KEY })
    expect(resolved()).toContain(key)
  })

  it('r2: a malformed or hostile transcript report raises nothing and shows nothing of itself', async () => {
    await stop(AMIRA, { turnRefusals: 'rm -rf /' })
    await stop(AMIRA, { turnRefusals: [{ tool: 'Bash', key: 'git commit -m secret', callIds: [ID_A] }, { tool: 'Bash', key: KEY }, { tool: 'Bash', key: KEY, callIds: ['../../etc'] }, null] })
    expect(cards()).toEqual([])
    await stop(AMIRA, { turnRefusals: [fromTranscript({ action: 'rm -rf /Users/x', label: 'TOKEN=sk_live_9' })] })
    expect(card().title).toBe(TITLE('a Bash command'))
    expect(card().detail).toBe(BODY())
  })

  it('r2: a read-only tool refused once in the transcript is not an ask', async () => {
    const res = await stop('I read it another way. DELIVERED: notes.', { turnRefusals: [{ tool: 'Read', key: KEY, callIds: [ID_A] }] })
    expect(res.json).toHaveBeenCalledWith({ ok: true })
    expect(cards()).toEqual([])
  })

  it('192\'s transcript path is unchanged when the hook reported nothing (an install from before this build)', async () => {
    const DENIAL = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Interfere With Workloads]. If you have other tasks that don\'t depend on this action, continue working on those.'
    await stop('The sandbox refused the cleanup. Either run the rm yourself or grant the permission and I\'ll finish the cleanup.', { turnDenial: DENIAL })
    expect(card().agentNotice).toMatchObject({ sourceEvent: 'claude-hook:stop', turnWait: { kind: 'refusal', rule: 'refusal-handoff' } })
  })
})

// r3: the agent's review probes (uma-final-evidence/uma421-route.test.ts.txt), as she wrote them.
it('Uma: the refusal already raised by the hook remains the one item when Stop ends in a question',async()=>{
 await denied({...COMMIT,callId:'1111222233334444'});await denied({...COMMIT,callId:'5555666677778888'});const key=card().attentionKey;await stop('Can you approve this action?',{turnRefusals:[{tool:'Bash',key:KEY,action:'git-commit',callIds:['1111222233334444','5555666677778888']}]});expect(cards(),'same refusal, hook plus Stop').toHaveLength(1);expect(resolved()).not.toContain(key)
})
it('Uma: a bracketed command or secret cannot appear in a displayed refusal',async()=>{
 await denied({...COMMIT,label:'password swordfish'});await stop(AMIRA);expect(card().detail).not.toContain('swordfish')
})
