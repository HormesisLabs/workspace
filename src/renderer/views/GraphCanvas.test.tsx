import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { GraphCanvas, rankNodes, zoomCamera } from './GraphCanvas'

const nodes = {
  implement: { state: 'running', attempts: 0, agent: 'codex', paneId: 'pty-1', brief: 'Fix the queue' },
  review: { state: 'pending', attempts: 0, agent: 'claude' },
}
const edges = { implement: [], review: ['implement'] }
const verifies = { review: 'implement' }

it('animates only the executing handoff and stops motion when the worker needs input', () => {
  const current = { implement: { ...nodes.implement, state: 'awaiting-verify' }, review: { ...nodes.review, state: 'running', agentState: 'working' } }
  const view = render(<GraphCanvas nodes={current} edges={edges} verifies={verifies} />)
  expect(view.container.querySelector('[data-edge="implement:review"]')).toHaveAttribute('data-flowing', 'true')
  expect(screen.getByRole('button', { name: 'review: Working' })).toHaveAttribute('data-activity', 'working')
  view.rerender(<GraphCanvas nodes={{ ...current, review: { ...current.review, agentState: 'awaiting' } }} edges={edges} verifies={verifies} />)
  expect(view.container.querySelector('[data-edge="implement:review"]')).toHaveAttribute('data-flowing', 'false')
  expect(screen.getByRole('button', { name: 'review: Needs your answer' })).toHaveAttribute('data-activity', 'attention')
  expect(screen.getByLabelText('Flow progress')).toHaveTextContent('1 need you')
})

it('shows a reported update directly on the node and the delivered instruction in expanded details', () => {
  render(<GraphCanvas nodes={{ implement: { ...nodes.implement, latestReport: 'Reproduced duplicate queue deliveries', latestPrompt: 'Investigate job 42' } }} edges={{}} verifies={{}} />)
  expect(screen.getByRole('button', { name: 'implement: Working' })).toHaveTextContent('Reproduced duplicate queue deliveries')
  fireEvent.click(screen.getByRole('button', { name: 'implement: Working' }))
  fireEvent.click(screen.getByRole('button', { name: /^Prompt$/ }))
  expect(screen.getByRole('complementary', { name: 'Node inspector' })).toHaveTextContent('Investigate job 42')
})

it('renders directional verification links and an inspector without activating an agent on selection', () => {
  const activate = vi.fn()
  const { container } = render(<GraphCanvas nodes={nodes} edges={edges} verifies={verifies} onActivate={activate} />)
  expect(container.querySelector('[data-edge="implement:review"]')).toHaveAttribute('stroke-dasharray', '6 5')
  fireEvent.click(screen.getByRole('button', { name: 'implement: Working' }))
  fireEvent.click(screen.getByRole('button', { name: /^Context$/ }))
  expect(screen.getByRole('complementary', { name: 'Node inspector' })).toHaveTextContent('Fix the queue')
  expect(activate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Open agent terminal' }))
  expect(activate).toHaveBeenCalledWith('implement')
})

it('preserves the viewport and selection through a live state update', () => {
  const { rerender } = render(<GraphCanvas nodes={nodes} edges={edges} verifies={verifies} />)
  fireEvent.click(screen.getByRole('button', { name: 'implement: Working' }))
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  fireEvent.keyDown(screen.getByRole('group', { name: 'Graph navigation' }), { key: 'ArrowRight' })
  const transform = screen.getByTestId('canvas-world').style.transform
  rerender(<GraphCanvas nodes={{ ...nodes, implement: { ...nodes.implement, agentState: 'awaiting' } }} edges={{ ...edges }} verifies={{ ...verifies }} />)
  expect(screen.getByTestId('canvas-world').style.transform).toBe(transform)
  expect(screen.getByRole('button', { name: 'implement: Needs your answer' })).toHaveAttribute('aria-pressed', 'true')
})

it('supports expanded canvas and Escape without forwarding Escape to the terminal', () => {
  const parent = vi.fn()
  render(<div onKeyDown={parent}><GraphCanvas nodes={nodes} edges={edges} verifies={verifies} /></div>)
  fireEvent.click(screen.getByRole('button', { name: 'Expand canvas' }))
  fireEvent.keyDown(screen.getByRole('button', { name: 'Collapse canvas' }), { key: 'Escape' })
  expect(screen.getByRole('button', { name: 'Expand canvas' })).toBeInTheDocument()
  expect(screen.getByRole('group', { name: 'Graph navigation' })).toHaveFocus()
  expect(parent).not.toHaveBeenCalled()
})

it('preserves camera position when polling returns the same dependencies in another property order', () => {
  const { rerender } = render(<GraphCanvas nodes={nodes} edges={edges} verifies={verifies} />)
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  const transform = screen.getByTestId('canvas-world').style.transform
  rerender(<GraphCanvas nodes={nodes} edges={{ review: ['implement'], implement: [] }} verifies={verifies} />)
  expect(screen.getByTestId('canvas-world').style.transform).toBe(transform)
})

it('keeps the cursor anchored when zooming and bounds extreme wheel inputs', () => {
  const camera = { x: 35, y: -20, zoom: 0.8 }, anchor = { x: 200, y: 150 }
  const next = zoomCamera(camera, 1.3, anchor)
  expect((anchor.x - next.x) / next.zoom).toBeCloseTo((anchor.x - camera.x) / camera.zoom)
  expect((anchor.y - next.y) / next.zoom).toBeCloseTo((anchor.y - camera.y) / camera.zoom)
  expect(zoomCamera(camera, Infinity, anchor).zoom).toBe(2.5)
  expect(zoomCamera(camera, 0, anchor).zoom).toBe(0.02)
})

it('does not draw phantom nodes for missing dependencies', () => {
  expect(rankNodes(nodes, { implement: ['missing'], review: ['implement'] }).flat().sort()).toEqual(['implement', 'review'])
})

it('closes the expanded overlay when its project view becomes hidden', () => {
  const { rerender } = render(<GraphCanvas nodes={nodes} edges={edges} verifies={verifies} />)
  fireEvent.click(screen.getByRole('button', { name: 'Expand canvas' }))
  rerender(<GraphCanvas visible={false} nodes={nodes} edges={edges} verifies={verifies} />)
  expect(screen.queryByRole('button', { name: 'Collapse canvas' })).toBeNull()
  rerender(<GraphCanvas visible nodes={nodes} edges={edges} verifies={verifies} />)
  expect(screen.getByRole('button', { name: 'Expand canvas' })).toBeInTheDocument()
})

it('keeps activity collapsed until requested and closes it with Escape', () => {
  render(<GraphCanvas nodes={nodes} edges={edges} verifies={verifies} events={[{ at: 1, kind: 'report', node: 'implement', text: 'Evidence received' }]} />)
  expect(screen.queryByRole('complementary')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Run activity' }))
  expect(screen.getByRole('complementary')).toHaveTextContent('Evidence received')
  fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' })
  expect(screen.queryByRole('complementary')).toBeNull()
})
it('can switch inspected agents without closing details or activating a terminal', () => {
  const activate = vi.fn()
  render(<GraphCanvas nodes={nodes} edges={edges} verifies={verifies} onActivate={activate} />)
  fireEvent.click(screen.getByRole('button', { name: 'implement: Working' }))
  fireEvent.click(screen.getByRole('combobox', { name: 'Selected agent' }))
  fireEvent.click(screen.getByRole('option', { name: 'review' }))
  // 196: the provider reads as the Claude mark plus its name, not the raw 'claude' id.
  expect(screen.getByRole('complementary').querySelector('[data-provider-mark="claude"]')).not.toBeNull()
  expect(screen.getByRole('complementary')).toHaveTextContent('Agent:Claude')
  expect(activate).not.toHaveBeenCalled()
})

it('expands an agent to show prompt, context and results together without moving the graph', async () => {
  const memory = { request: vi.fn(async () => ({ role: { name: 'Queue specialist', version: 2 }, createdAt: 1, text: 'Saved lease policy: 60 seconds.', omitted: [] })) }
  Object.assign(window.workspace, { memory })
  render(<GraphCanvas nodes={{ implement: { ...nodes.implement, contextSnapshotId: 'snapshot-1', latestPrompt: 'Check job 42', latestReport: 'Lease race reproduced', lastVerdict: 'PASS' } }} edges={{}} verifies={{}} />)
  fireEvent.click(screen.getByRole('button', { name: 'implement: Working' }))
  const transform = screen.getByTestId('canvas-world').style.transform
  fireEvent.click(screen.getByRole('button', { name: 'Expand agent' }))
  expect(screen.getByRole('complementary')).toHaveClass('inset-0')
  expect(screen.getByRole('heading', { name: 'Base prompt' })).toBeInTheDocument()
  expect(screen.getByText('Check job 42')).toBeInTheDocument()
  expect(screen.getByText('PASS')).toBeInTheDocument()
  expect(await screen.findByText('Saved lease policy: 60 seconds.')).toBeInTheDocument()
  expect(screen.getByTestId('canvas-world').style.transform).toBe(transform)
  fireEvent.keyDown(screen.getByRole('button', { name: 'Collapse agent' }), { key: 'Escape' })
  expect(screen.getByRole('button', { name: 'Expand agent' })).toBeInTheDocument()
  expect(screen.getByRole('complementary')).not.toHaveClass('inset-0')
})

it('keeps completed outcomes prominent despite an idle or restoring worker', () => {
  const view = render(<GraphCanvas nodes={{ review: { state: 'starting', agentState: 'starting', recordedState: 'passed', attempts: 0 } }} edges={{}} verifies={{}} />)
  expect(screen.getByRole('button', { name: 'review: Passed' })).toHaveAttribute('data-activity', 'passed')
  expect(screen.getByText('Passed · Worker: starting')).toBeInTheDocument()
  view.unmount()
})
it('opens tall split-pane graphs at readable scale without a large top gap', async () => {
  const { fitGraphCamera } = await import('./GraphCanvas')
  const points = [{ x: 48, y: 48 }, { x: 428, y: 588 }]
  const camera = fitGraphCamera(points, { width: 600, height: 1400 })
  expect(camera.zoom).toBeGreaterThanOrEqual(.9)
  expect(camera.y + points[0].y * camera.zoom).toBe(24)
  const overview = fitGraphCamera(points, { width: 600, height: 400 }, true)
  expect(overview.zoom).toBeLessThan(camera.zoom)
})
