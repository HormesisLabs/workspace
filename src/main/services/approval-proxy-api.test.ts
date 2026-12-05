import { beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ lead: true, revoked: [] as string[] }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [{ sessionId: 'caller', paneId: 'pane', group: f.lead ? 'Lead' : 'Backend' }] } }))
vi.mock('./settings', () => ({ getApprovalProxyPrefsSync: () => ({ revoked: f.revoked }), revokeApprovalProxyRule: async (id: string) => { f.revoked.push(id) } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {} }) }))
import { approvalProxyRequest } from './approval-proxy-api'
beforeEach(() => { f.lead = true; f.revoked = [] })
it('only a recorded lead can revoke a known rule', async () => {
  expect((await approvalProxyRequest(null, { action: 'revoke', rule: 'npm-test' })).status).toBe(403)
  f.lead = false; expect((await approvalProxyRequest('caller', { action: 'revoke', rule: 'npm-test' })).status).toBe(403)
  expect(f.revoked).toEqual([])
  f.lead = true; expect((await approvalProxyRequest('caller', { action: 'revoke', rule: 'npm-test' })).status).toBe(200)
  expect(f.revoked).toEqual(['npm-test'])
})
it('cannot enable rules or change policy through revocation', async () => {
  expect((await approvalProxyRequest('caller', { action: 'enable', rule: 'npm-test' })).status).toBe(400)
  expect((await approvalProxyRequest('caller', { action: 'revoke', rule: 'sudo' })).status).toBe(400)
  expect(f.revoked).toEqual([])
})
