import { describe, expect, it } from 'vitest'
import { constraintKey, findMatches, headerKeyOf, homeShortcut, inspectorEdit, inspectorSubject, memberStates, parseInspectorValue, resolveScope, scopeLabel, scopeQualifier, stateCounts, stepInspectorValue } from './inspector-model'
import type { HomeContainer } from '../home-containers'
import type { HomeMapNode } from '../home-map-model'

const agent = (id: string, over: Partial<HomeMapNode> = {}): HomeMapNode => ({ id, title: id, project: 'HW', state: 'working', x: 100, y: 100, kind: 'agent', projectKey: 'hw', projectId: 'hw', agent: { sessionId: `${id}-s`, paneId: `${id}-p`, title: id, state: 'working', group: 'Backend' } as HomeMapNode['agent'], ...over })
const nodes: HomeMapNode[] = [agent('sam'), agent('kip', { agent: { sessionId: 'k', paneId: 'kip-p', title: 'kip', state: 'idle', group: 'Backend' } as HomeMapNode['agent'] }), agent('lior', { leadership: true, agent: { sessionId: 'l', paneId: 'lior-p', title: 'lior', state: 'working', group: 'Lead' } as HomeMapNode['agent'] })]
const group: HomeContainer = { key: 'header:["group","hw::Backend"]', sizeKey: 'x', title: 'Backend', kind: 'group', projectKey: 'hw', left: 48, top: 276, right: 632, bottom: 480, minWidth: 584, minHeight: 170 }
const project: HomeContainer = { key: 'header:["project","hw"]', sizeKey: 'y', title: 'HW', kind: 'project', projectKey: 'hw', left: 32, top: 28, right: 648, bottom: 644, minWidth: 616, minHeight: 560 }
const base = { containers: [group, project], nodes, fitMode: () => 'fit-content' as const, collapsedGroups: [] as string[], constraints: { locked: new Set(['project:hw']), pinned: new Set<string>() }, badges: { human: new Map(), waits: new Map() }, contentBox: (n: HomeMapNode) => ({ left: n.x - 20, top: n.y - 10, right: n.x + 20, bottom: n.y + 10 }) }

describe('inspector-model', () => {
  it('parses header keys and derives constraint keys', () => {
    expect(headerKeyOf(group.key)).toBe('hw::Backend')
    expect(headerKeyOf('node:["pane","p"]')).toBeUndefined()
    expect(constraintKey(group)).toBe('group:hw::Backend')
    expect(constraintKey(project)).toBe('project:hw')
    expect(constraintKey({ kind: 'run', key: 'x', projectKey: 'hw' })).toBeUndefined()
  })
  it('counts a container\'s members from the map nodes', () => {
    expect(memberStates(group, nodes)).toEqual(['working', 'idle'])
    expect(memberStates(project, nodes)).toEqual(['working', 'idle', 'working'])
    expect(stateCounts(['working', 'idle', 'idle', 'gone', 'blocked'])).toEqual([{ icon: 'working', n: 1 }, { icon: 'idle', n: 2 }, { icon: 'no-updates', n: 1 }])
  })
  it('describes the selected container: rect, smallest size, fit mode, members, constraints', () => {
    const s = inspectorSubject({ ...base, selectedKeys: new Set([project.key]) })!
    expect(s).toMatchObject({ kind: 'project', title: 'HW', rect: { x: 32, y: 28, w: 616, h: 616 }, minSize: { w: 616, h: 560 }, fitMode: 'fit-content', locked: true, pinned: false })
    expect(s.members).toEqual([{ icon: 'working', n: 2 }, { icon: 'idle', n: 1 }, { icon: 'no-updates', n: 0 }])
    const g = inspectorSubject({ ...base, selectedKeys: new Set([group.key]), collapsedGroups: ['hw::Backend'] })!
    expect(g).toMatchObject({ kind: 'group', collapsed: true, locked: false })
  })
  it('falls back to the active card and to nothing', () => {
    const a = inspectorSubject({ ...base, selectedKeys: new Set(), active: nodes[0] })!
    expect(a).toMatchObject({ kind: 'agent', title: 'sam', rect: { x: 80, y: 90, w: 40, h: 20 } })
    expect(a.minSize).toBeUndefined()
    expect(inspectorSubject({ ...base, selectedKeys: new Set() })).toBeUndefined()
    expect(inspectorSubject({ ...base, selectedKeys: new Set(['header:["group","x"]', 'header:["group","y"]']) })).toBeUndefined()
  })
  it('resolves scope: selection, then focused project, then all', () => {
    const one = resolveScope({ selectedKeys: new Set([project.key]), containers: base.containers, projects: 4 })
    expect(scopeLabel(one)).toBe('HW'); expect(scopeQualifier(one)).toBe('selected')
    const many = resolveScope({ selectedKeys: new Set(['a', 'b']), containers: base.containers, projects: 4 })
    expect(scopeLabel(many)).toBe('2 selected')
    const focused = resolveScope({ selectedKeys: new Set(), containers: base.containers, focusedProject: { id: 'hw', name: 'HW' }, projects: 4 })
    expect(scopeLabel(focused)).toBe('HW'); expect(scopeQualifier(focused)).toBe('focused')
    expect(scopeLabel(resolveScope({ selectedKeys: new Set(), containers: base.containers, projects: 4 }))).toBe('All projects')
  })
  it('finds matches the way the map dims, and reads the shell shortcuts', () => {
    expect(findMatches(nodes, 'KIP').map(n => n.id)).toEqual(['kip'])
    expect(findMatches(nodes, '')).toEqual([])
    const ev = (over: Partial<KeyboardEvent>) => ({ key: 'f', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, target: null, ...over })
    expect(homeShortcut(ev({}), 'MacIntel')).toBe('find')
    expect(homeShortcut(ev({ key: 'i', altKey: true }), 'MacIntel')).toBe('inspector')
    expect(homeShortcut(ev({ key: 'z' }), 'MacIntel')).toBe('undo')
    expect(homeShortcut(ev({ key: 'z', shiftKey: true }), 'MacIntel')).toBeUndefined()
    expect(homeShortcut(ev({ metaKey: false, ctrlKey: true }), 'Win32')).toBe('find')
    expect(homeShortcut(ev({ metaKey: false }), 'MacIntel')).toBeUndefined()
    // §30.9 view keys: ⌘= / ⌘+ / ⌘− / ⌘0 zoom about the centre; ⇧1 fit, ⇧2 frame the selection; never inside a field.
    expect(homeShortcut(ev({ key: '=' }), 'MacIntel')).toBe('zoom-in')
    expect(homeShortcut(ev({ key: '+', shiftKey: true }), 'MacIntel')).toBe('zoom-in')
    expect(homeShortcut(ev({ key: '-' }), 'MacIntel')).toBe('zoom-out')
    expect(homeShortcut(ev({ key: '0' }), 'MacIntel')).toBe('zoom-100')
    expect(homeShortcut(ev({ key: '=', metaKey: false, ctrlKey: true }), 'Win32')).toBe('zoom-in')
    expect(homeShortcut(ev({ key: '!', code: 'Digit1', metaKey: false, shiftKey: true }), 'MacIntel')).toBe('zoom-fit')
    expect(homeShortcut(ev({ key: '@', code: 'Digit2', metaKey: false, shiftKey: true }), 'MacIntel')).toBe('zoom-selection')
    expect(homeShortcut(ev({ key: '@', code: 'Digit2', metaKey: false, shiftKey: true, target: Object.assign(document.createElement('input'), {}) }), 'MacIntel')).toBeUndefined()
    expect(homeShortcut(ev({ key: '2', code: 'Digit2', metaKey: false }), 'MacIntel')).toBeUndefined()
  })
})

describe('L8 inspector precision', () => {
  const g = { kind: 'group' as const, rect: { x: 48, y: 276, w: 584, h: 204 }, minSize: { w: 584, h: 204 }, locked: false }
  it('parse / step: integers in world units; ↑↓ ±1, ⇧ ±10', () => {
    expect(parseInspectorValue(' 120 ')).toBe(120); expect(parseInspectorValue('12.6px')).toBe(13); expect(parseInspectorValue('abc')).toBeUndefined()
    expect(stepInspectorValue(48, 'ArrowUp', false)).toBe(49); expect(stepInspectorValue(48, 'ArrowDown', true)).toBe(38)
  })
  it('x / y edits are a move by the delta; w / h edits are a resize clamped to the minimum; nothing changes → none', () => {
    expect(inspectorEdit(g, 'x', 60)).toEqual({ kind: 'move', dx: 12, dy: 0 })
    expect(inspectorEdit(g, 'y', 250)).toEqual({ kind: 'move', dx: 0, dy: -26 })
    expect(inspectorEdit(g, 'w', 700)).toEqual({ kind: 'resize', w: 700, h: 204 })
    expect(inspectorEdit(g, 'h', 100)).toEqual({ kind: 'none' }) // under the minimum → stays 204 → no change
    expect(inspectorEdit(g, 'x', 48)).toEqual({ kind: 'none' })
    expect(inspectorEdit(g, 'w', undefined)).toEqual({ kind: 'none' })
  })
  it('a locked subject and a card\'s size take no edit', () => {
    expect(inspectorEdit({ ...g, locked: true }, 'x', 60)).toEqual({ kind: 'none' })
    expect(inspectorEdit({ kind: 'agent', rect: { x: 0, y: 0, w: 224, h: 88 }, locked: false }, 'w', 300)).toEqual({ kind: 'none' })
    expect(inspectorEdit({ kind: 'agent', rect: { x: 0, y: 0, w: 224, h: 88 }, locked: false }, 'x', 10)).toEqual({ kind: 'move', dx: 10, dy: 0 })
  })
  it('several selected: a mixed subject — agreeing values shown, disagreeing ones NaN ("—")', () => {
    const s = inspectorSubject({ ...base, selectedKeys: new Set([group.key, project.key]) })!
    expect(s.mixed).toBe(true); expect(s.title).toBe('2 selected')
    expect(Number.isNaN(s.rect.x)).toBe(true); expect(Number.isNaN(s.rect.w)).toBe(true)
    expect(inspectorEdit(s, 'x', 10)).toEqual({ kind: 'none' })
  })
})
