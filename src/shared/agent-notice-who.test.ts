import { describe, expect, it } from 'vitest'
import { commandPreview, presentAgentNotice } from './agent-notice-presentation'

/**
 * 201 (founder, 52.png): "the agent — Agent (Agent · BirdBite) needs approval: for uid in …" repeated the role twice
 * and the project the status bar already shows as the prefix. The headline names the agent once.
 */
const permission = { kind: 'permission', paneId: 'p1' } as const
const loop = 'for uid in 914 913 909 906 903; do bash scripts/probe.sh $uid; done'

describe('agent notice: who asked, said once', () => {
  it('drops a generic role, both as the allocator suffix and in parentheses, and the project the prefix shows', () => {
    const r = presentAgentNotice({ notice: permission, title: 'Claude needs approval', detail: loop,
      agent: { name: 'Zoe D. — Agent', role: 'Agent', provider: 'claude' }, project: 'BirdBite' })!
    expect(r.presentation.summary).toBe('Zoe D. needs approval')
    expect(r.title).toBe(`Zoe D. needs approval: ${loop.slice(0, 59).replace(/ \S*$/, '')}…`)
    expect(r.title).not.toMatch(/Agent|BirdBite/)
    expect(r.presentation.agent).toMatchObject({ name: 'Zoe D.', project: 'BirdBite', provider: 'claude' })
  })

  it('keeps a role that is real and not already in the name', () => {
    const r = presentAgentNotice({ notice: permission, title: '', detail: 'git push origin main',
      agent: { name: 'Lior', role: 'Backend' }, project: 'Workspace' })!
    expect(r.presentation.summary).toBe('Lior (Backend) needs approval')
  })

  it('says a real role once when the name already carries it', () => {
    const r = presentAgentNotice({ notice: permission, title: '', detail: 'git push',
      agent: { name: 'Lena T. — PM', role: 'PM' }, project: 'HW' })!
    expect(r.presentation.summary).toBe('Lena T. — PM needs approval')
  })

  it('still says when the project was not recorded, since there is no prefix then', () => {
    const r = presentAgentNotice({ notice: permission, title: 'Codex needs approval', agent: { provider: 'codex' } })!
    expect(r.presentation.summary).toBe('Unnamed Codex agent (project not recorded) needs approval')
  })

  it('carries the command whole for hover and a first-segment preview for the line', () => {
    const multi = '# probe every uid\n\nfor uid in 914 913; do\n  bash scripts/probe.sh $uid\ndone'
    const r = presentAgentNotice({ notice: permission, title: '', detail: multi, agent: { name: 'Zoe D. — Agent', role: 'Agent' }, project: 'BirdBite' })!
    expect(r.presentation.action).toBe('# probe every uid for uid in 914 913; do bash scripts/probe.sh $uid done')
    expect(r.presentation.actionPreview).toBe('for uid in 914 913; do …')
  })
})

describe('commandPreview', () => {
  it('is the command itself when it is one line', () => {
    expect(commandPreview(loop)).toBe(loop)
    expect(commandPreview('git push origin main')).toBe('git push origin main')
  })
  it('skips blank and comment lines and marks what it left out', () => {
    expect(commandPreview('\n# setup\nnpm ci\nnpm test')).toBe('npm ci …')
  })
  it('is empty for nothing', () => {
    expect(commandPreview('  \n ')).toBe('')
  })
})
