import { expect, it } from 'vitest'
import { loadHandbook, handbookDir } from './agent-handbook'
import { selectGuide } from '../../shared/agent-handbook'
import { HELPER_BRIEF } from './approval-helper-host'
const files = loadHandbook(handbookDir(process.cwd()))
// 505 (founder, 26 Oct; widened 19:55): Fable and Codex panes never settle routine asks; an approvals helper does (T-65DHC7: Sonnet by default, Opus as the option, so the guides no longer name a model).
it.each(['everyone', 'lead', 'worker'] as const)('505: the %s guide says Fable/Codex hand routine asks to an approvals helper', role => {
  const guide = selectGuide(files, { role })
  for (const phrase of ['Fable/Codex', 'approvals helper']) expect(guide.ok && guide.text, phrase).toContain(phrase)
  expect(files.roles[role].length).toBeLessThanOrEqual(4500)
})
it('505: the lead guide keeps the decide path for Opus/Sonnet leads and says real decisions come batched', () => {
  expect(files.roles.lead).toContain('`workspace.approvals.list`, then `decide` within authorized scope')
  expect(files.roles.lead).toContain('batching real decisions')
  expect(files.roles.lead).toContain('Fable/Codex leads design and coordinate')
})
it('505: the helper\'s own brief names its tools, its limits and the escalation call', () => {
  for (const phrase of ['workspace.approvals.list/decide', 'Codex native reviewers and classifier denials stay authoritative', 'workspace.approvals.proxy({ action: "escalate"', 'workspace.heavy'])
    expect(HELPER_BRIEF, phrase).toContain(phrase)
})
