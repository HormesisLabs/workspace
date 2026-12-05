import { expect, it } from 'vitest'
import { applyAgentApproval } from './agent-approval'
it('uses automatic review for both providers and bounded no-prompt modes', () => {
  expect(applyAgentApproval('claude', 'claude', 'auto')).toBe('claude --permission-mode auto')
  expect(applyAgentApproval('codex', 'codex', 'auto')).toBe('codex --approve-for-me')
  expect(applyAgentApproval('codex', 'codex', 'never')).toBe('codex --ask-for-approval never --sandbox workspace-write')
  expect(applyAgentApproval('claude', 'claude', 'never')).toBe('claude --permission-mode dontAsk')
})
it('preserves explicit commands and appends policy to exact resumes', () => {
  for (const cmd of ['claude --permission-mode plan', 'codex --sandbox read-only', 'codex; echo hi']) expect(applyAgentApproval(cmd, cmd.startsWith('claude') ? 'claude' : 'codex', 'auto')).toBe(cmd)
  expect(applyAgentApproval('claude --resume 12345678-1234-1234-1234-123456789abc', 'claude', 'auto')).toContain('--permission-mode auto')
  expect(applyAgentApproval('codex', 'codex', 'manual')).toBe('codex')
})
