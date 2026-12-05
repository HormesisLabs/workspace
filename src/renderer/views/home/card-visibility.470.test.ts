import { expect, it, vi } from 'vitest'
import { cardVisibilityFailures, cardVisibilityReporter, type CardVisibilityInput } from './card-visibility'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { homeContainers } from '../home-containers'

const lead: HomeAgent = { paneId: 'lena', sessionId: 'pty-new', accountProfileId: 'account-new', group: 'Lead', agentIdentity: null, projectId: 'hw', title: 'Lead', state: 'queued', availability: 'launch-deferred' }
function input(): CardVisibilityInput {
  const model = homeMapModel([], [lead], [])
  const n = model.nodes.find(n => n.agent?.paneId === 'lena')!
  n.x = 100; n.y = 100
  const frame = { ...homeContainers(model, undefined).find(c => c.kind === 'project')!, left: 0, top: 0, right: 400, bottom: 300 }
  return { agents: [lead], projected: [lead], folded: [], raw: model, model, containers: [frame],
    layout: { version: 1, positions: { 'node:["pane","lena"]': { x: 100, y: 100, parents: [] } } },
    viewport: { left: 0, top: 0, right: 1512, bottom: 900 }, boxOf: node => ({ left: node.x - 40, top: node.y - 20, right: node.x + 40, bottom: node.y + 20 }), painted: () => true, dom: () => 'visible' }
}
it('accepts a visible queued role-null Lead after a PTY/account move', () => {
  expect(cardVisibilityFailures(input())).toEqual([])
})
it('detects a dropped live roster entry even when the projected roster also omitted it', () => {
  const i = input(); i.projected = []; i.model = { ...i.model, nodes: [] }
  expect(cardVisibilityFailures(i)).toEqual([expect.objectContaining({ reason: 'missing-model', paneId: 'lena', sessionId: 'pty-new', accountProfileId: 'account-new', state: 'queued', availability: 'launch-deferred', anchor: null, saved: { x: 100, y: 100 }, frame: { left: 0, top: 0, right: 400, bottom: 300 }, viewport: i.viewport })])
})
it('records a late card below its visible project frame even when outside the camera', () => {
  const i = input(), n = i.model.nodes.find(n => n.agent)!
  n.y = 1200
  expect(cardVisibilityFailures(i)[0]).toMatchObject({ reason: 'outside-project', anchor: { x: 100, y: 1200 }, saved: { x: 100, y: 100 }, card: { left: 60, top: 1180, right: 140, bottom: 1220 } })
})
it.each(['missing', 'hidden'] as const)('detects %s DOM despite a correct model/anchor', dom => {
  const i = input(); i.dom = () => dom
  expect(cardVisibilityFailures(i)[0]?.reason).toBe(`${dom}-dom`)
})
it.each(['folded', 'capped', 'collapsed', 'lod', 'off-camera', 'off-project'] as const)('does not call intentional %s disclosure a disappearance', reason => {
  const i = input(), dom = vi.fn(() => 'missing' as const); i.dom = dom
  if (reason === 'folded') i.folded = [lead]
  if (reason === 'capped') i.raw = { ...i.raw, capped: ['node:["pane","lena"]'] }
  if (reason === 'collapsed') i.raw = { ...i.raw, groups: i.raw.groups.map(g => ({ ...g, collapsed: true })) }
  if (reason === 'lod') i.painted = () => false
  if (reason === 'off-camera') i.viewport = { left: 200, top: 0, right: 1512, bottom: 900 }
  if (reason === 'off-project') i.viewport = { left: 500, top: 0, right: 1512, bottom: 900 }
  expect(cardVisibilityFailures(i)).toEqual([])
  expect(dom).not.toHaveBeenCalled()
})
it('logs once per failure lifecycle, re-arms after recovery, and includes coordinates', () => {
  const log = vi.fn(), report = cardVisibilityReporter(log), i = input(); i.dom = () => 'missing'
  const faults = cardVisibilityFailures(i)
  report(faults); report(faults)
  expect(log).toHaveBeenCalledTimes(1)
  expect(log.mock.calls[0][0]).toContain('"anchor":{"x":100,"y":100}')
  report([]); report(faults)
  expect(log).toHaveBeenCalledTimes(2)
  report(faults.map(f => ({ ...f, sessionId: 'pty-next' })))
  expect(log).toHaveBeenCalledTimes(3)
})
