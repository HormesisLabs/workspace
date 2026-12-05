import { describe, expect, it, vi } from 'vitest'
import type { HomeContainer } from '../home-containers'
import type { LayoutItem, LayoutTree } from '../home-layout-engine'
import { groupBodyAt, joinHitAt, type JoinHit } from '../useHomeLayout'
import { addAgentSpot, effectiveTool, groupNameOf, isTypingTarget, spawnTargetOf, toolCursor, toolShortcut } from './map-tools'
import { mapSpawnCommand, spawnMapAgent } from './map-spawn'
import { popoverPosition } from './AddAgentPopover'

const key = (e: Partial<Parameters<typeof toolShortcut>[0]>) => toolShortcut({ key: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target: document.body, ...e })
const c = (kind: HomeContainer['kind'], k: string, projectKey: string, left: number, top: number, right: number, bottom: number, title = k): HomeContainer =>
  ({ key: `header:${JSON.stringify([kind === 'run' ? 'node' : kind, k])}`, sizeKey: '', title, kind, projectKey, left, top, right, bottom, minWidth: 0, minHeight: 0 })
const containers = [
  c('project', 'bb', 'bb', 0, 0, 1000, 800, 'BirdBite'),
  c('group', 'bb::Backend', 'bb', 20, 40, 500, 300, 'Backend'),
  c('group', 'bb::@leadership', 'bb', 520, 40, 980, 300, 'Leadership'),
  c('group', 'bb::Ungrouped', 'bb', 20, 320, 500, 500, 'Ungrouped'),
  c('run', 'run-1', 'bb', 520, 320, 980, 600, 'Nightly'),
  c('group', 'bb::Design', 'bb', 20, 620, 316, 664, 'Design'),
  c('project', 'orphan', 'orphan', 2000, 0, 2600, 400, 'Unassigned'),
]
/** The same boxes as the layout tree a drag builds: a group's header is its top 44, Design is collapsed (header only). */
const item = (x: HomeContainer): LayoutItem => ({ key: x.key, kind: x.kind === 'run' ? 'run' : x.kind, rect: { left: x.left, top: x.top, right: x.right, bottom: x.bottom }, head: { left: x.left, top: x.top, right: x.right, bottom: x.top + 44 }, ...(x.title === 'Design' ? { collapsed: true } : {}) })
const tree: LayoutTree = { edges: [], items: containers.filter(x => x.kind === 'project').map(p => ({ ...item(p), children: containers.filter(x => x.kind !== 'project' && x.projectKey === p.projectKey).map(item) })) } as LayoutTree
const spawnTargetAt = (at: { x: number; y: number }) => spawnTargetOf(joinHitAt(tree, at), containers, projects)
const projects = [{ key: 'bb', projectId: 'bb', title: 'BirdBite' }, { key: 'orphan', projectId: null, title: 'Unassigned' }]

describe('tool shortcuts', () => {
  it('V / H / A pick Select / Hand / Add agent; modifiers, repeats and typing targets never do', () => {
    expect([key({ key: 'v' }), key({ key: 'H' }), key({ key: 'a' })]).toEqual(['select', 'hand', 'add-agent'])
    expect(key({ key: 'x', code: 'KeyA' })).toBe('add-agent') // a non-Latin layout still sends the physical key
    for (const mod of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey', 'repeat'] as const) expect(key({ key: 'a', [mod]: true })).toBeUndefined()
    const input = document.createElement('input'), ta = document.createElement('textarea'), edit = document.createElement('div'), term = document.createElement('div'), inTerm = document.createElement('span')
    edit.contentEditable = 'true'; term.className = 'xterm'; term.appendChild(inTerm); document.body.append(edit, term)
    for (const target of [input, ta, edit, inTerm, document.createElement('select')]) { expect(isTypingTarget(target)).toBe(true); expect(key({ key: 'h', target })).toBeUndefined() }
    expect(isTypingTarget(document.body)).toBe(false)
    edit.remove(); term.remove()
  })
  it('Space held is the Hand whatever is picked; cursors follow the tool in force', () => {
    expect(effectiveTool('add-agent', true)).toBe('hand'); expect(effectiveTool('add-agent', false)).toBe('add-agent')
    expect([toolCursor('select'), toolCursor('hand'), toolCursor('hand', { grabbing: true }), toolCursor('add-agent'), toolCursor('add-agent', { blocked: true })]).toEqual(['default', 'grab', 'grabbing', 'crosshair', 'not-allowed'])
  })
})

describe('where a new agent goes', () => {
  it('the group whose body holds the point (the drop rule); Leadership files under Lead; Ungrouped and bare project space are loose', () => {
    expect(spawnTargetAt({ x: 100, y: 100 })).toEqual({ ok: true, target: { projectKey: 'bb', projectId: 'bb', projectTitle: 'BirdBite', group: 'Backend', groupTitle: 'Backend', groupKey: 'bb::Backend' } })
    expect(spawnTargetAt({ x: 600, y: 100 })).toMatchObject({ ok: true, target: { group: 'Lead', groupTitle: 'Leadership', groupKey: 'bb::@leadership' } })
    for (const p of [{ x: 100, y: 400 }, { x: 100, y: 700 }]) {
      const r = spawnTargetAt(p)
      expect(r).toMatchObject({ ok: true, target: { projectId: 'bb', groupKey: 'bb::Ungrouped' } })
      expect(r.ok && r.target.group).toBeUndefined()
    }
  })
  it('refuses, with the reason, a run, empty canvas and a project with no folder', () => {
    expect(spawnTargetAt({ x: 600, y: 400 })).toEqual({ ok: false, reason: 'Runs hold their own steps · click outside the run' })
    expect(spawnTargetAt({ x: 1500, y: 100 })).toEqual({ ok: false, reason: 'Click inside a project to add an agent there' })
    expect(spawnTargetAt({ x: 2100, y: 100 })).toEqual({ ok: false, reason: 'Unassigned has no folder to start an agent in' })
  })
  it('a group\'s header and a collapsed group refuse, as a drop there would not join them; Leads is Add agent\'s only', () => {
    expect(spawnTargetAt({ x: 100, y: 60 })).toEqual({ ok: false, reason: "Click below Backend's header to add an agent in it" })
    expect(spawnTargetAt({ x: 100, y: 640 })).toEqual({ ok: false, reason: 'Design is collapsed · open it to add an agent there' })
    const hit: JoinHit = joinHitAt(tree, { x: 100, y: 100 })
    expect(hit).toEqual({ project: 'header:["project","bb"]', group: 'header:["group","bb::Backend"]' })
    // One rule with the drop: the same body test, Leads excluded for a drag only.
    expect(groupBodyAt(tree.items[0], { x: 100, y: 100 })?.key).toBe(hit.group)
    expect(groupBodyAt(tree.items[0], { x: 600, y: 100 })).toBeUndefined()
    expect(groupBodyAt(tree.items[0], { x: 600, y: 100 }, true)?.key).toBe('header:["group","bb::@leadership"]')
  })
  it('reads a group name from its container key, only inside its own project', () => {
    expect(groupNameOf('header:["group","bb::Front::end"]', 'bb')).toBe('Front::end')
    expect(groupNameOf('header:["group","other::X"]', 'bb')).toBeUndefined()
    expect(groupNameOf('header:["project","bb"]', 'bb')).toBeUndefined()
    expect(groupNameOf('garbage', 'bb')).toBeUndefined()
  })
})

describe('665: the click "+ Agent" makes for the human', () => {
  const inProject = (at: { x: number; y: number }) => { const r = spawnTargetAt(at); return r.ok && r.target.projectKey === 'bb' ? (r.target.group ? 'group' as const : 'loose' as const) : false }
  const bb = containers[0]
  it('loose space in the project, clear of its cards: never a group, a run, a header or another project', () => {
    const cards = [{ left: 30, top: 340, right: 330, bottom: 460 }]
    const at = addAgentSpot(bb, cards, inProject)!
    const hit = spawnTargetAt(at)
    expect(hit).toMatchObject({ ok: true, target: { projectId: 'bb', groupKey: 'bb::Ungrouped' } })
    expect(hit.ok && hit.target.group).toBeUndefined()
    const w = 300, h = 120
    expect(cards.some(c => at.x - w / 2 < c.right && at.x + w / 2 > c.left && at.y - h / 2 < c.bottom && at.y + h / 2 > c.top), `(${at.x}, ${at.y}) leaves the card clear`).toBe(false)
  })
  it('loose space under a card is still loose: it never moves to a group to find room', () => {
    const everywhere = [{ left: -5000, top: -5000, right: 5000, bottom: 5000 }]
    const hit = spawnTargetAt(addAgentSpot(bb, everywhere, inProject, { width: 40, height: 40 })!)
    expect(hit.ok && hit.target.group).toBeUndefined()
  })
  it('with no loose space, a group of the project; with nowhere the tool takes a click, nothing', () => {
    const onlyGroups = (at: { x: number; y: number }) => inProject(at) === 'group' ? 'group' as const : false
    const hit = spawnTargetAt(addAgentSpot(bb, [], onlyGroups)!)
    expect(hit).toMatchObject({ ok: true, target: { projectId: 'bb' } })
    expect(hit.ok && hit.target.group).toBeTruthy()
    expect(addAgentSpot(bb, [], () => false)).toBeUndefined()
    expect(addAgentSpot(containers[6], [], inProject)).toBeUndefined() // a project with no folder: the tool refuses everywhere
  })
})

describe('spawning from the map', () => {
  it('the brief is the opening prompt, quoted; no brief is the plain start command', () => {
    expect(mapSpawnCommand('codex', '', 'dark')).toBe('codex')
    expect(mapSpawnCommand('codex', "don't stop", 'dark')).toMatch(/^codex '.*stop'$/)
    expect(mapSpawnCommand('claude', '  ', 'light')).toMatch(/claude --settings '\{"theme":"light"\}'$/)
    expect(mapSpawnCommand('claude', 'ship it; rm -rf /', 'dark')).toMatch(/claude --settings '\{"theme":"dark"\}' 'ship it; rm -rf \/'$/)
  })
  it('places before it files: onPlaced sees the pane before the group and the name are written', async () => {
    const order: string[] = []
    const bridge = { createTerminal: vi.fn(async () => { order.push('terminal'); return 'pty' }), tabs: { add: vi.fn(async () => { order.push('tab'); return { id: 't', activePaneId: 'p' } }), setGroup: vi.fn(async () => { order.push('group') }), renamePane: vi.fn(async () => { order.push('name') }) } }
    await expect(spawnMapAgent({ projectId: 'bb', cwd: '/r', projectTitle: 'BirdBite', provider: 'claude', group: 'Backend', name: ' Ada ' }, bridge, 'dark', id => order.push(`placed ${id}`))).resolves.toEqual({ tabId: 't', paneId: 'p' })
    expect(order).toEqual(['terminal', 'tab', 'placed p', 'group', 'name'])
    expect(bridge.tabs.renamePane).toHaveBeenCalledWith('t', 'p', 'Ada')
  })
  it('D1: only a terminal that never started throws; once it runs, a later step that fails is reported, never thrown', async () => {
    const req = { projectId: 'bb', cwd: '/r', projectTitle: 'BirdBite', provider: 'codex' as const, group: 'Team', name: 'Ada' }
    const dead = { createTerminal: vi.fn(async () => { throw new Error('Host is busy') }), tabs: { add: vi.fn(), setGroup: vi.fn(), renamePane: vi.fn() } }
    await expect(spawnMapAgent(req, dead, 'dark')).rejects.toThrow('Host is busy')
    const noTab = { createTerminal: vi.fn(async () => 'pty'), tabs: { add: vi.fn(async () => null), setGroup: vi.fn(), renamePane: vi.fn() } }
    await expect(spawnMapAgent(req, noTab, 'dark')).resolves.toEqual({ failed: { step: 'recording its tab', message: 'no tab came back' } })
    const addThrows = { createTerminal: vi.fn(async () => 'pty'), tabs: { add: vi.fn(async () => { throw new Error('store locked') }), setGroup: vi.fn(), renamePane: vi.fn() } }
    await expect(spawnMapAgent(req, addThrows, 'dark')).resolves.toEqual({ failed: { step: 'recording its tab', message: 'store locked' } })
    const groupThrows = { createTerminal: vi.fn(async () => 'pty'), tabs: { add: vi.fn(async () => ({ id: 't', activePaneId: 'p' })), setGroup: vi.fn(async () => { throw new Error('tabs busy') }), renamePane: vi.fn(async () => undefined) } }
    const placed = vi.fn()
    await expect(spawnMapAgent(req, groupThrows, 'dark', placed)).resolves.toEqual({ tabId: 't', paneId: 'p', failed: { step: 'filing it in Team', message: 'tabs busy' } })
    expect(placed).toHaveBeenCalledWith('p')
    expect(groupThrows.tabs.renamePane).toHaveBeenCalledWith('t', 'p', 'Ada') // the name is still written
  })
})

describe('popover position', () => {
  it('beside the click, flipped to stay inside the surface', () => {
    expect(popoverPosition({ x: 100, y: 100 }, { width: 900, height: 550 })).toEqual({ left: 114, top: 80 })
    expect(popoverPosition({ x: 800, y: 540 }, { width: 900, height: 550 })).toEqual({ left: 496, top: 342 })
  })
})
