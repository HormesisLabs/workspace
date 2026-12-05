import { beforeEach, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ port: null as any, result: { typed: true, submitted: true, method: 'raw' }, confirm: vi.fn(), late: vi.fn(), watch: vi.fn() }))
vi.mock('./agent-interactions', () => ({ interactions: () => ({ expireOrphans: async () => [] }) }))
vi.mock('./interaction-notices', () => ({ InteractionNoticePump: class {
  constructor(_store: unknown, port: unknown) { m.port = port }
  start() {}
  stop() {}
} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: () => ({ leaf: { sessionId: 'current-sender' } }),
  listActiveAgentPanes: () => [{ paneId: 'sender', sessionId: 'current-sender' }],
} }))
vi.mock('./pty-manager', () => ({ sanitizePasteBody: (text: string) => text, ptyManager: {
  getSession: () => ({}), getAssignedClaudeSessionId: () => 'claude-sender',
  queueInput: (_session: string, _text: string, meta: { beforeDeliver?: () => Promise<void> }) => ({ delivery: (async () => { await meta.beforeDeliver?.(); return m.result })() }),
} }))
vi.mock('./agent-receipt', () => ({ transcriptTargetForPane: () => ({}), watchAgentTranscript: m.watch }))
vi.mock('./queue-input-confirm', () => ({ watchForLateReceipt: m.late }))
vi.mock('./logger', () => ({ getLogger: () => ({ warn: vi.fn() }) }))
import { startInteractionRecovery, stopInteractionRecovery } from './interaction-startup'
beforeEach(() => {
  vi.clearAllMocks()
  stopInteractionRecovery()
  m.result = { typed: true, submitted: true, method: 'raw' }
  m.confirm.mockResolvedValue({ status: 'unconfirmed', reason: 'no receipt' })
  m.late.mockResolvedValue(false)
  m.watch.mockResolvedValue({ confirm: m.confirm })
})
it('does not acknowledge a sender notice merely because Enter was submitted', async () => {
  await startInteractionRecovery(1000)
  expect(await m.port.deliver('current-sender', 'notice')).toBe(false)
})
it('acknowledges hook handover, confirmed transcripts, and late confirmed receipts', async () => {
  await startInteractionRecovery(1000)
  m.result = { typed: false, submitted: false, method: 'hook' }
  expect(await m.port.deliver('current-sender', 'notice')).toBe(true)
  m.result = { typed: true, submitted: true, method: 'raw' }
  m.confirm.mockResolvedValueOnce({ status: 'confirmed', receivedChars: 6 })
  expect(await m.port.deliver('current-sender', 'notice')).toBe(true)
  m.late.mockResolvedValueOnce(true)
  expect(await m.port.deliver('current-sender', 'notice')).toBe(true)
})
