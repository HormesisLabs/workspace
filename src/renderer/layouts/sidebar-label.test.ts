/** hr-live-2 §9 (revised): a sidebar row is named for what it is — never the raw prompt, never the project again. */
import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../stores/terminalStore'
import { basename, foregroundCommand, sidebarTabLabel } from './sidebar-label'

const shell = (leaf: Record<string, unknown>, tab: Partial<TerminalTab> = {}) => ({ title: 'alexmorgan@Morgans-MBP:~/Work/HormesisLabs', cwd: '/Users/a/Work/HormesisLabs', tree: { kind: 'leaf', id: 'p', sessionId: 's', paneKind: 'shell', ...leaf } as TerminalTab['tree'], ...tab })
const ctx = { projectPath: '/Users/a/Work/HormesisLabs', projectName: 'HormesisLabs' }
const agent = (leaf: Record<string, unknown>, title = 'Worker') => ({ title, cwd: '/w', tree: { kind: 'leaf', id: 'p', sessionId: 's', paneKind: 'claude', ...leaf } as TerminalTab['tree'] })

describe('sidebarTabLabel', () => {
  it('shell at a prompt in the project root → Terminal (not the prompt, not the project name)', () => {
    expect(sidebarTabLabel(shell({ title: 'alexmorgan@Morgans-MBP:~/Work/HormesisLabs', cwd: '/Users/a/Work/HormesisLabs' }), ctx)).toBe('Terminal')
    expect(sidebarTabLabel(shell({ title: '~/Work/HormesisLabs' }), ctx)).toBe('Terminal')
    expect(sidebarTabLabel(shell({ title: '-zsh' }), ctx)).toBe('Terminal')
  })
  it('shell in another folder → Terminal · folder', () => {
    expect(sidebarTabLabel(shell({ title: 'alexmorgan@mbp:~/x/web', cwd: '/Users/a/Work/HormesisLabs/web' }), ctx)).toBe('Terminal · web')
  })
  it('the running command wins over the folder; the user title wins over everything', () => {
    expect(sidebarTabLabel(shell({ title: 'npm run dev', cwd: '/Users/a/Work/HormesisLabs/web' }), ctx)).toBe('npm run dev')
    expect(sidebarTabLabel(shell({ title: 'npm run dev', userTitle: 'API server' }), ctx)).toBe('API server')
    expect(sidebarTabLabel(shell({ title: 'vite' }, { userRenamed: true, title: 'Docs site' }), ctx)).toBe('Docs site')
  })
  it('a user title is shown as typed, even when it equals the project name; ssh panes read ssh <target>', () => {
    expect(sidebarTabLabel(shell({ userTitle: 'HormesisLabs' }), ctx)).toBe('HormesisLabs')
    expect(sidebarTabLabel(shell({ paneKind: 'ssh', sshTarget: 'prod-1' }), ctx)).toBe('ssh prod-1')
  })
  it('agent → its agent name, else its title; never the project name when something else exists', () => {
    expect(sidebarTabLabel(agent({ agentIdentity: { name: 'Priya Z.', role: 'Reviewer', source: 'user' } }), ctx)).toBe('Priya Z.')
    expect(sidebarTabLabel(agent({}, 'HormesisLabs'), ctx)).toBe('HormesisLabs')
    expect(sidebarTabLabel(agent({ userTitle: 'Lead' }, 'HormesisLabs'), ctx)).toBe('Lead')
  })
  it('a rename after the agent got its identity wins (founder: a user rename always wins)', () => {
    const identity = { agentIdentity: { name: 'Nora C.', role: 'Agent', source: 'automatic' } }
    expect(sidebarTabLabel(agent(identity, 'Nora C. — Agent'), ctx)).toBe('Nora C.')
    // Renamed through the pane (setLeafUserTitle writes the leaf's userTitle, and the tab title + userRenamed on a sole pane).
    expect(sidebarTabLabel({ ...agent({ ...identity, userTitle: 'FOUNDER136 SMOKE AGENT' }, 'FOUNDER136 SMOKE AGENT'), userRenamed: true }, ctx)).toBe('FOUNDER136 SMOKE AGENT')
    // Renamed through the tab only.
    expect(sidebarTabLabel({ ...agent(identity, 'FOUNDER136 SMOKE AGENT'), userRenamed: true }, ctx)).toBe('FOUNDER136 SMOKE AGENT')
    // A rename to the project's own name is still the human's choice.
    expect(sidebarTabLabel(agent({ ...identity, userTitle: 'HormesisLabs' }), ctx)).toBe('HormesisLabs')
  })
  it('helpers', () => {
    expect(basename('/a/b/')).toBe('b'); expect(basename('')).toBe('')
    expect(foregroundCommand('user@host:~/x')).toBeUndefined(); expect(foregroundCommand('/usr/bin')).toBeUndefined(); expect(foregroundCommand('bash')).toBeUndefined()
    expect(foregroundCommand('ssh host')).toBe('ssh host')
  })
})
