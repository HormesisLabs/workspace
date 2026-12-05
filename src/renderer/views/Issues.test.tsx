import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { IssuesView } from './Issues'
import { useTerminalStore } from '../stores/terminalStore'

vi.mock('../../shared/feature-flags', () => ({ FEATURES: { agentGraphs: true } }))
afterEach(cleanup)

function setup() {
  const createTerminal = vi.fn(async () => 'pty')
  const typeSubmitTerminal = vi.fn(async () => {})
  const createTemplate = vi.fn(async () => ({ id: 'issue-41' }))
  Object.assign(window.workspace, {
    createTerminal, typeSubmitTerminal,
    listDomains: vi.fn(async () => [{ id: 'project', projectPath: '/repo' }]),
    getIssuesUser: vi.fn(async () => null),
    listIssues: vi.fn(async () => ({ ok: true, provider: 'github', repo: 'owner/repo', issues: [{
      number: 41, title: 'Fix focus', body: 'Keep `$(whoami)` literal', url: 'https://github.com/owner/repo/issues/41',
      state: 'open', labels: [], assignees: [], updatedAt: new Date().toISOString(), author: null,
    }] })),
    graph: { createTemplate },
    tabs: { add: vi.fn(async () => ({ id: 'worker' })), createViewPane: vi.fn(async () => ({ id: 'graph-view' })) },
  })
  useTerminalStore.setState({ tabs: {}, tabsByDomain: {} })
  render(<IssuesView tabId="issues" paneId="p" visible state={{ projectId: 'project' }} />)
  return { createTerminal, typeSubmitTerminal, createTemplate }
}

it('searches issues and creates a graph with source context and the chosen template', async () => {
  const { createTemplate } = setup()
  await screen.findByText('Fix focus')
  fireEvent.change(screen.getByLabelText('Search issues'), { target: { value: 'missing' } })
  expect(screen.queryByText('Fix focus')).toBeNull()
  fireEvent.change(screen.getByLabelText('Search issues'), { target: { value: '#41' } })
  fireEvent.click(screen.getByText('Fix focus'))
  fireEvent.change(screen.getByLabelText('Graph template'), { target: { value: 'claude-code-review' } })
  fireEvent.click(screen.getByText('Create graph'))
  await waitFor(() => expect(createTemplate).toHaveBeenCalledWith(expect.objectContaining({
    root: '/repo', template: 'claude-code-review', task: expect.stringContaining('https://github.com/owner/repo/issues/41'),
  })))
})

it('delivers an issue through the guarded queue instead of the shell launch command', async () => {
  const { createTerminal, typeSubmitTerminal } = setup()
  fireEvent.click(await screen.findByText('Fix focus'))
  fireEvent.click(screen.getByText(/Solve with/))
  await waitFor(() => expect(typeSubmitTerminal).toHaveBeenCalledWith('pty', expect.stringContaining('`$(whoami)`')))
  expect(createTerminal).toHaveBeenCalledWith(expect.objectContaining({ autoCommand: 'claude' }))
})
