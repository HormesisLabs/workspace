import { beforeEach, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import { handleAgentState } from './agent-state-route'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { pushToast } from './toast'

vi.mock('./pty-manager', () => ({ ptyManager: { setCodexLifecycle: vi.fn(() => true) } }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: vi.fn(() => ({ tabId: 'tab-1', leaf: { id: 'leaf-1' } })),
  get: vi.fn(() => ({ domainId: 'project-1' })),
  bindCodexSessionFromHook: vi.fn(() => 'bound'),
} }))
vi.mock('./toast', () => ({ pushToast: vi.fn() }))
vi.mock('./agent-toast-routing', () => ({ primeInteractionHistory: vi.fn(), pushAttributedAgentToast: (...args: unknown[]) => pushToast(args[0] as Parameters<typeof pushToast>[0]) }))
vi.mock('./settings', () => ({ getAgentApprovalSync: vi.fn(() => 'manual') }))

beforeEach(() => { vi.clearAllMocks() })

async function request(body: unknown) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
  await handleAgentState({ body } as Request, res as unknown as Response)
  return res
}

it.each([
  ['blocked', 'Codex needs approval'],
  ['awaiting', 'Codex asked you something'],
])('delivers a source-linked %s notification and acknowledges the hook', async (state, title) => {
  const res = await request({ paneId: 'pty-1', state, detail: 'Please review', event: 'PreToolUse', toolUseId: 'call-1' })
  expect(res.json).toHaveBeenCalledWith({ ok: true })
  expect(ptyManager.setCodexLifecycle).toHaveBeenCalledWith('pty-1', state, expect.objectContaining({ toolUseId: 'call-1' }))
  expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({
    title, detail: 'Please review', ttlMs: 0,
    source: { tabId: 'tab-1', domainId: 'project-1' },
  }))
})

it('rejects invalid states before changing lifecycle or notifying', async () => {
  const res = await request({ paneId: 'pty-1', state: 'finished-maybe' })
  expect(res.status).toHaveBeenCalledWith(400)
  expect(ptyManager.setCodexLifecycle).not.toHaveBeenCalled()
  expect(pushToast).not.toHaveBeenCalled()
})

it('ignores hooks from unknown or non-Codex sessions', async () => {
  vi.mocked(ptyManager.setCodexLifecycle).mockReturnValueOnce(false)
  expect((await request({ paneId: 'gone', state: 'blocked' })).json).toHaveBeenCalledWith({ ok: false })
  expect(pushToast).not.toHaveBeenCalled()
})

it('tolerates a pane that disappears before notification attribution', async () => {
  vi.mocked(tabStore.findPaneBySessionId).mockReturnValueOnce(null)
  expect((await request({ paneId: 'pty-1', state: 'awaiting' })).json).toHaveBeenCalledWith({ ok: true })
  expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ source: undefined }))
})


it('distinguishes native PermissionRequest from an ambiguous blocked lifecycle state', async () => {
  await request({ paneId: 'pty-1', state: 'blocked', event: 'PermissionRequest' })
  expect(pushToast).toHaveBeenLastCalledWith(expect.objectContaining({ agentNotice: expect.objectContaining({ humanRequest: { basis: 'native-permission', reason: 'Native Codex permission request' } }) }))
  await request({ paneId: 'pty-1', state: 'blocked' })
  expect(pushToast).toHaveBeenLastCalledWith(expect.objectContaining({ agentNotice: expect.objectContaining({ humanRequest: undefined }) }))
})


it("460 admission:no-human-action: auto-mode observations carry no native permission authority", async () => {
  const { getAgentApprovalSync } = await import('./settings')
  vi.mocked(getAgentApprovalSync).mockReturnValueOnce('auto')
  await request({ paneId: 'pty-1', state: 'blocked', event: 'PermissionRequest' })
  expect(pushToast).toHaveBeenLastCalledWith(expect.objectContaining({ quiet: true, agentNotice: expect.objectContaining({ kind: 'routine', humanRequest: undefined }) }))
})

// 269 (#133): the hook runs inside the pane's own Codex, so its root session binds the pane by identity.
it('binds the pane to the root session its own hook reports; never from a child thread or an older hook script', async () => {
  const SESSION = '01a0e8c3-5ff2-7640-b1f7-b8e81e520681'
  await request({ paneId: 'pty-1', state: 'working', event: 'UserPromptSubmit', providerSessionId: SESSION, providerChild: false })
  expect(tabStore.bindCodexSessionFromHook).toHaveBeenCalledWith('pty-1', SESSION)
  vi.mocked(tabStore.bindCodexSessionFromHook).mockClear()
  await request({ paneId: 'pty-1', state: 'working', event: 'PostToolUse', providerSessionId: SESSION, providerChild: true })
  await request({ paneId: 'pty-1', state: 'working', event: 'PostToolUse', providerSessionId: SESSION }) // pre-269 hook script
  await request({ paneId: 'pty-1', state: 'working', event: 'PostToolUse', providerSessionId: 'not-a-session', providerChild: false })
  expect(tabStore.bindCodexSessionFromHook).not.toHaveBeenCalled()
})
