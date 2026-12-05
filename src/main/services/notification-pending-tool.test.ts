import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'
import * as crypto from 'node:crypto'
import { notificationContext } from '../../shared/agent-notification-policy'
import { finalMessageAsksQuestion, awaitingToast } from '../../shared/agent-question'
import { isBlockingNotification, isQuestionNotification } from '../../shared/agent-busy'

// 196: the founder's approval card read "The request did not include the
// command" because Claude's Notification hook can carry only the bare "Claude
// needs your permission" (and Codex's hook its own fallback line). The pending
// tool call is in the pane's own transcript: the last tool_use with no
// tool_result. Actual producers (/api/toast callback, Codex hook script and
// observer), routing and presentation; transcripts are real files on disk.
type Pane = { paneId: string; sessionId: string; kind: string; tabId: string; name?: string; claudeSessionId?: string; codexSessionId?: string }
const f = vi.hoisted(() => ({
  userData: '', sent: [] as any[], panes: {} as Record<string, Pane>, transcripts: {} as Record<string, string>, pending: {} as Record<string, string[]>,
  /** Called when main resolves a transcript: a late write is timed from the LOOKUP, not from test start (verifier C). */
  onLookup: undefined as undefined | ((sessionId: string) => void),
}))
vi.mock('electron', () => {
  const win = { isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, restore() {}, show() {}, focus() {},
    webContents: { send: (channel: string, p: any) => { if (channel === 'toast:push') f.sent.push(p) } } }
  return {
    BrowserWindow: { getAllWindows: () => [win] },
    Notification: class { constructor(public options: any) {} static isSupported() { return false } on() {} close() {} show() {} },
    app: { getName: () => 'Workspace', getPath: () => f.userData, focus() {} },
    nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
  }
})
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'Workspace', icon: null, iconDataUrl: null }) }) }) }) }) }))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({
  getAgentApprovalSync: () => 'manual',
  getNotificationPrefsSync: () => ({ nativeEnabled: false, minSeverity: 'info', muteAll: false, agentModes: {}, agentRelationships: {} }),
}))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ list: async () => [] }) }))
// Transcripts are resolved to fixture files; reading them is the real service.
vi.mock('./conversation-tail', async (orig) => ({
  ...(await orig<typeof import('./conversation-tail')>()),
  resolveConversationPath: async ({ sessionId }: { sessionId: string }) => { f.onLookup?.(sessionId); return f.transcripts[sessionId] ?? null },
}))
vi.mock('./codex-discovery', async (orig) => ({
  ...(await orig<typeof import('./codex-discovery')>()),
  resolveCodexRolloutPath: (_path: string | undefined, sessionId: string) => { f.onLookup?.(sessionId); return f.transcripts[sessionId] ?? null },
}))
vi.mock('./pty-manager', () => ({
  ptyManager: {
    getAgentStates: () => ({}),
    getSpawnedAt: () => 1,
    getCodexPendingRequests: (id: string) => f.pending[id] ? [...f.pending[id]] : undefined,
    setCodexLifecycle: (id: string, _state: string, hook?: { event?: string; toolUseId?: string }) => {
      const calls = f.pending[id] ??= []
      if (hook?.event === 'PermissionRequest' && hook.toolUseId && !calls.includes(`call:${hook.toolUseId}`)) calls.push(`call:${hook.toolUseId}`)
      return true
    },
  },
}))
vi.mock('./tab-store', () => {
  const leaf = (p: Pane) => ({ tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId, paneKind: p.kind, cwd: '/repo',
    claudeSessionId: p.claudeSessionId, codexSessionId: p.codexSessionId, agentIdentity: p.name ? { name: p.name, role: 'Backend', source: 'automatic' } : undefined } })
  return { tabStore: {
    findPaneBySessionId: (id: string) => { const p = Object.values(f.panes).find(x => x.sessionId === id); return p ? leaf(p) : undefined },
    findPaneById: (id: string) => f.panes[id] ? leaf(f.panes[id]) : undefined,
    findLeafBySession: (id: string) => { const p = Object.values(f.panes).find(x => x.sessionId === id); return p ? { tabId: p.tabId, paneId: p.paneId } : null },
    listActiveAgentPanes: () => [],
    get: () => ({ domainId: 'project' }),
    getTabDisplayName: () => undefined,
    getTabDomainId: () => 'project',
    setLeafCodexSessionId: () => {},
  } }
})

const FALLBACK = 'Open the agent to see what it wants to run'
const alerts = () => f.sent.filter(n => !n.quiet && !n.resolvedAttentionKey)
const jsonl = (...records: unknown[]) => records.map(r => JSON.stringify(r)).join('\n') + '\n'
const assistant = (...content: unknown[]) => ({ type: 'assistant', message: { role: 'assistant', content } })
const results = (...ids: string[]) => ({ type: 'user', message: { role: 'user', content: ids.map(id => ({ type: 'tool_result', tool_use_id: id, content: 'ok' })) } })
/** Rewrite a transcript `ms` after main first looks it up — the measured hook→disk lag. */
function afterLookup(sessionId: string, ms: number, body: string) {
  let timer: ReturnType<typeof setTimeout> | undefined, armedAt = 0
  f.onLookup = id => { if (id === sessionId && !timer) { armedAt = Date.now(); timer = setTimeout(() => writeFileSync(f.transcripts[sessionId], body), ms) } }
  return { armedAt: () => armedAt, cancel: () => clearTimeout(timer) }
}
function transcript(sessionId: string, body: string) {
  const path = join(f.userData, `${sessionId}.jsonl`)
  writeFileSync(path, body)
  f.transcripts[sessionId] = path
}

beforeEach(() => {
  vi.resetModules()
  f.userData = mkdtempSync(join(tmpdir(), 'notif196-'))
  f.sent = []; f.transcripts = {}; f.pending = {}; f.onLookup = undefined
  f.panes = {
    'ada-pane': { paneId: 'ada-pane', sessionId: 'ada-live', kind: 'claude', tabId: 'ada-tab', name: 'Ada', claudeSessionId: 'ada-conv' },
    'lior-pane': { paneId: 'lior-pane', sessionId: 'lior-live', kind: 'codex', tabId: 'lior-tab', name: 'Lior', codexSessionId: 'lior-conv' },
  }
})
afterEach(() => { rmSync(f.userData, { recursive: true, force: true }) })

/** The actual /api/toast callback, as Claude's Notification hook reaches it. */
async function claudeToast(detail: string, sessionId = 'ada-live') {
  const source = readFileSync(resolve('src/main/services/api-server.ts'), 'utf8')
  const start = source.indexOf("app.post('/api/toast'")
  const script = ts.transpileModule(source.slice(start, source.indexOf('  // ── Projects', start)), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  let handle: any
  const { pushToast, clearNativePermissionSlot, resolvePaneQuestion } = await import('./toast')
  const bindings = {
    app: { post: (_p: string, _a: unknown, h: any) => { handle = h } }, requireAuth: () => {},
    clearNativePermissionSlot, resolvePaneQuestion, settleCoordinatorPermission: (await import('./permission-coordinator')).settleCoordinatorPermission,
    applyCodexLifecycle: (await import('./agent-state-route')).applyCodexLifecycle,
    pushToast, pushAttributedAgentToast: (await import('./agent-toast-routing')).pushAttributedAgentToast,
    finalMessageAsksQuestion, awaitingToast, isBlockingNotification, isQuestionNotification, notificationContext,
    graphStatus: () => [], graphAgentStopped: vi.fn(), isResumeIdleNudge: () => false,
    ptyManager: { takeInboxForHook: () => null, setAgentHookState: vi.fn(), setCodexLifecycle: vi.fn(), getSpawnedAt: () => 1 },
    resolveAgentPane: () => undefined, callerSession: () => sessionId, tabStore: (await import('./tab-store')).tabStore,
  }
  new Function(...Object.keys(bindings), script)(...Object.values(bindings))
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handle({ body: { paneId: sessionId, agent: 'claude', kind: 'notification', notificationType: 'permission_prompt',
    title: 'Claude needs you', detail, severity: 'warn', ttlMs: 0 }, header: () => undefined }, res)
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }))
}
/** The ACTUAL installed Codex hook script → the observer endpoint. */
async function codexHook(payload: Record<string, unknown>, paneId = 'lior-live') {
  const { codexStateScript } = await import('./codex-hooks')
  const callbacks: Record<string, (data?: string) => void> = {}
  let body: any
  runInNewContext(codexStateScript('/fixture-key', 7020), {
    setTimeout: () => 1, process: { env: { HORMESIS_PANE_ID: paneId }, exit: () => {}, stdin: { setEncoding: () => {}, on: (name: string, cb: any) => { callbacks[name] = cb } } },
    require: (name: string) => name === 'node:crypto' ? crypto : name === 'node:fs' ? { readFileSync: () => 'fixture-key' } : { request: () => ({ on: () => {}, end: (raw: string) => { body = JSON.parse(raw) } }) },
  })
  callbacks.data(JSON.stringify(payload)); callbacks.end()
  const { handleAgentState } = await import('./agent-state-route')
  const res = { json: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() }
  await handleAgentState({ body } as never, res as never)
  return body
}

describe('196: a generic permission prompt names the pending tool call from the transcript', () => {
  it("460 human:native-permission: Claude, bare \"needs your permission\", pending Bash → \"Requested: Bash: git push origin main\"", async () => {
    transcript('ada-conv', jsonl(
      assistant({ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: '/repo/README.md' } }),
      results('toolu_read'),
      assistant({ type: 'text', text: 'Pushing now.' }, { type: 'tool_use', id: 'toolu_push', name: 'Bash', input: { command: 'git push origin main', description: 'Push' } }),
    ))
    await claudeToast('Claude needs your permission')
    const card = alerts()[0]
    expect(card.detail).toBe('Requested: Bash: git push origin main')
    expect(card.title).toBe('Ada (Backend) needs approval: Bash: git push origin main')
    expect(card.presentation.action).toBe('Bash: git push origin main')
  })

  it("460 human:native-permission: Claude, pending Edit → the file it wants to change", async () => {
    transcript('ada-conv', jsonl(
      assistant({ type: 'tool_use', id: 'toolu_edit', name: 'Edit', input: { file_path: '/repo/src/app.ts', old_string: 'a', new_string: 'b' } }),
    ))
    await claudeToast('Claude needs your permission')
    expect(alerts()[0].detail).toBe('Requested: Edit: /repo/src/app.ts')
  })

  it("460 human:native-permission: Claude \"…to use Bash\" is filled in with the command when the pending call is that tool", async () => {
    transcript('ada-conv', jsonl(assistant({ type: 'tool_use', id: 'toolu_push', name: 'Bash', input: { command: 'npm publish' } })))
    await claudeToast('Claude needs your permission to use Bash')
    expect(alerts()[0].detail).toBe('Requested: Bash: npm publish')
  })

  it("460 human:native-permission: nothing pending (every tool_use answered; a running subagent is not the asker) → an action, not a complaint", async () => {
    transcript('ada-conv', jsonl(
      assistant({ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: '/repo/README.md' } }),
      results('toolu_read'),
      assistant({ type: 'tool_use', id: 'toolu_sub', name: 'Agent', input: { description: 'Explore', prompt: 'look around' } }),
    ))
    // The transcript can lag the hook, so a miss is retried — in real time, and bounded.
    const t0 = Date.now()
    await claudeToast('Claude needs your permission')
    expect(Date.now() - t0).toBeLessThan(5000)
    const card = alerts()[0]
    expect(card.detail).toBe(FALLBACK)
    expect(card.title).toBe('Ada (Backend) needs approval')
    expect(card.presentation.action).toBeUndefined()
  })

  it("460 human:native-permission: the tool_use lands in the transcript after the hook fired (measured ~0.5s lag) → still named", async () => {
    const read = jsonl(assistant({ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: '/repo/README.md' } }), results('toolu_read'))
    transcript('ada-conv', read)
    const late = afterLookup('ada-conv', 500, read + jsonl(assistant({ type: 'tool_use', id: 'toolu_push', name: 'Bash', input: { command: 'git push origin main' } })))
    await claudeToast('Claude needs your permission')
    expect(late.armedAt()).toBeGreaterThan(0)
    late.cancel()
    expect(alerts()[0].detail).toBe('Requested: Bash: git push origin main')
  })

  it("460 human:native-permission: no transcript at all → the same fallback, delivered without waiting", async () => {
    await claudeToast('Claude needs your permission')
    expect(alerts()[0].detail).toBe(FALLBACK)
  })

  it("460 human:native-permission: Codex code-mode exec with an empty tool_input: the hook sends its fallback line; the card names the command", async () => {
    transcript('lior-conv', jsonl(
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'call_ls', input: 'text(await tools.exec_command({cmd:"ls"}))' } },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call_ls', output: 'a b' } },
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'call_push', input: 'text(await tools.exec_command({cmd:"git push origin main", workdir:"/repo"}))' } },
    ))
    const body = await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'exec', tool_input: {}, tool_use_id: 'call_push' })
    expect(body.detail).toBe('Review the native permission prompt in this agent') // The generic text does reach us from Codex.
    const card = alerts()[0]
    expect(card.detail).toBe('Requested: exec_command: git push origin main')
    expect(card.title).toBe('Lior (Backend) needs approval: exec_command: git push origin main')
  })

  it("460 human:native-permission: Codex function_call (shell argv) pending → the command, without the shell wrapper", async () => {
    transcript('lior-conv', jsonl(
      { type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'call_rm', arguments: JSON.stringify({ command: ['bash', '-lc', 'rm -rf dist'] }) } },
    ))
    await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'shell', tool_input: {}, tool_use_id: 'call_rm' })
    expect(alerts()[0].detail).toBe('Requested: shell: rm -rf dist')
  })

  // r2 (verifier C, VERDICT-196-needs-you.md): with two calls queued the prompt is for the OLDEST, and r1 named the
  // newest — a push approved under a card reading "npm test". A card names a call only when it cannot be the wrong
  // one: the exact call id (Codex's hook carries it), or the only pending call that fits. Otherwise the neutral line.
  it("460 human:native-permission: C1 one pending call among sidechain noise and array tool_result content → named", async () => {
    transcript('ada-conv', jsonl(
      assistant({ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm run build' } }),
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'built' }] }] } },
      { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'side', name: 'Bash', input: { command: 'rm -rf /tmp/scratch' } }] } },
      assistant({ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'npm run deploy -- --prod' } }),
    ))
    await claudeToast('Claude needs your permission')
    expect(alerts()[0].detail).toBe('Requested: Bash: npm run deploy -- --prod')
  })

  it("460 human:native-permission: C2 two Edits queued in one assistant message → the neutral line, never the second file", async () => {
    transcript('ada-conv', jsonl(assistant(
      { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: '/repo/src/a.ts', old_string: 'x', new_string: 'y' } },
      { type: 'tool_use', id: 'e2', name: 'Edit', input: { file_path: '/repo/src/b.ts', old_string: 'x', new_string: 'y' } },
    )))
    await claudeToast('Claude needs your permission')
    expect(alerts()[0].detail).toBe(FALLBACK)
  })

  it("460 human:native-permission: C3 git push then npm test, both Bash, \"…to use Bash\" → the neutral line, never \"npm test\"", async () => {
    transcript('ada-conv', jsonl(
      assistant({ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'git push origin main' } }),
      assistant({ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'npm test' } }),
    ))
    await claudeToast('Claude needs your permission to use Bash')
    expect(alerts()[0].detail).toBe(FALLBACK)
  })

  it("460 human:native-permission: \"…to use Bash\" with a Bash and a newer Read pending → the only Bash", async () => {
    transcript('ada-conv', jsonl(
      assistant({ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'git push origin main' } }),
      assistant({ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/etc/hosts' } }),
    ))
    await claudeToast('Claude needs your permission to use Bash')
    expect(alerts()[0].detail).toBe('Requested: Bash: git push origin main')
  })

  it("460 human:native-permission: C4 Codex, two exec calls pending, the hook names c1 → exactly c1 (the push), never \"ls\"", async () => {
    transcript('lior-conv', jsonl(
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'text(await tools.exec_command({cmd:"git push origin main"}))' } },
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c2', input: 'text(await tools.exec_command({cmd:"ls"}))' } },
    ))
    await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'exec', tool_input: {}, tool_use_id: 'c1' })
    expect(alerts()[0].detail).toBe('Requested: exec_command: git push origin main')
  })

  it("460 human:native-permission: Codex, two pending and no call id on the hook → the neutral line", async () => {
    transcript('lior-conv', jsonl(
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'text(await tools.exec_command({cmd:"git push origin main"}))' } },
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c2', input: 'text(await tools.exec_command({cmd:"ls"}))' } },
    ))
    await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'exec', tool_input: {} })
    expect(alerts()[0].detail).toBe(FALLBACK)
  })

  it("460 human:native-permission: Codex, the hook names a call the rollout does not have yet → the neutral line, not another call", async () => {
    transcript('lior-conv', jsonl(
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c2', input: 'text(await tools.exec_command({cmd:"ls"}))' } },
    ))
    await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'exec', tool_input: {}, tool_use_id: 'c9' })
    expect(alerts()[0].detail).toBe(FALLBACK)
  })

  // r3 (verifier C, VERDICT-196-needs-you-r2.md R9): a call from an EARLIER turn that never got a result (interrupted;
  // 5 of the 300 latest real transcripts have one) was the only candidate while the real asker was still in flight to
  // disk, and was named: a deletion shown for a push. Only calls after the turn's start can be the one asking.
  it("460 human:native-permission: R9 a stale Bash from an earlier turn, the real asker landing 300 ms after the lookup → the real asker", async () => {
    const early = jsonl(
      assistant({ type: 'tool_use', id: 'old', name: 'Bash', input: { command: 'rm -rf build' } }),
      { type: 'user', message: { role: 'user', content: 'never mind that, push the branch instead' } },
      assistant({ type: 'text', text: 'OK, pushing.' }),
    )
    transcript('ada-conv', early)
    const late = afterLookup('ada-conv', 300, early + jsonl(assistant({ type: 'tool_use', id: 'now', name: 'Bash', input: { command: 'git push origin feature' } })))
    await claudeToast('Claude needs your permission')
    expect(late.armedAt()).toBeGreaterThan(0)
    late.cancel()
    expect(alerts()[0].detail).toBe('Requested: Bash: git push origin feature')
  })

  it("460 human:native-permission: R9 a stale call from an earlier turn and nothing in this one → the neutral line, never the stale call", async () => {
    transcript('ada-conv', jsonl(
      assistant({ type: 'tool_use', id: 'old', name: 'Bash', input: { command: 'rm -rf build' } }),
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
      assistant({ type: 'text', text: 'Stopped.' }),
    ))
    await claudeToast('Claude needs your permission to use Bash')
    expect(alerts()[0].detail).toBe(FALLBACK)
  })

  it("460 human:native-permission: R9 Codex: a stale exec from an earlier turn, a new turn started, nothing pending in it → the neutral line", async () => {
    transcript('lior-conv', jsonl(
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'old', input: 'text(await tools.exec_command({cmd:"rm -rf build"}))' } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'push instead' }] } },
    ))
    await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'exec', tool_input: {} })
    expect(alerts()[0].detail).toBe(FALLBACK)
  })

  it("460 human:native-permission: an approval that already names its command is left exactly as it was (no transcript read)", async () => {
    transcript('lior-conv', jsonl({ type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'other', arguments: '{"command":["echo","decoy"]}' } }))
    await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'exec_command', tool_input: { cmd: 'npm test' }, tool_use_id: 'call_t' })
    expect(alerts()[0].detail).toBe('Requested: npm test')
  })
})

// 460: exercise admission with the real policy, rather than a missing-settings fail-open fallback.
vi.mock('./attention-policy-host', async (original) => {
  const { inMemoryAttentionPolicy } = await import('./__fixtures__/attention-policy')
  return inMemoryAttentionPolicy(await original<typeof import('./attention-policy-host')>())
})
