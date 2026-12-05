import { describe, expect, it } from 'vitest'
import { providerOf, providerResolver } from './provider-of'
import type { TerminalTab } from '../stores/terminalStore'
import type { SplitNode } from '../../shared/splitTree'

/** 624 (release332, typing slow while agents message each other): the Work rail, Needs-you rows and status boards ask
 *  each row's agent mark on every render, and each ask scanned every tab (3,011 for the founder; a closed pane, the
 *  common case in a message list, scans them all and finds nothing). The resolver must answer exactly as `providerOf`
 *  and read the tabs at most once for any number of asks. */
const TABS = 3011
const leaf = (id: string, sessionId: string, paneKind: string) => ({ kind: 'leaf', id, sessionId, paneKind }) as unknown as SplitNode

function fleet() {
  let reads = 0
  const tabs: Record<string, TerminalTab> = {}
  for (let i = 0; i < TABS; i++) {
    const kind = i % 7 === 0 ? 'codex' : i % 5 === 0 ? 'shell' : 'claude'
    const tree: SplitNode = i % 10 === 0
      ? { kind: 'branch', id: `b-${i}`, direction: 'right', a: leaf(`pane-${i}`, `pty-${i}`, kind), b: leaf(`shell-${i}`, `pty-s-${i}`, 'shell') } as unknown as SplitNode
      : leaf(`pane-${i}`, `pty-${i}`, kind)
    const tab = { id: `tab-${i}`, domainId: null, cwd: '/w', title: `t${i}`, activePaneId: `pane-${i}` } as unknown as TerminalTab
    Object.defineProperty(tab, 'tree', { get: () => { reads++; return tree }, enumerable: true })
    tabs[tab.id] = tab
  }
  // Two leaves share an id across tabs (a stale record): the first tab in order answers.
  tabs['tab-dup'] = { id: 'tab-dup', domainId: null, cwd: '/w', title: 'dup', activePaneId: 'x', tree: leaf('x', 'pty-12', 'codex') } as unknown as TerminalTab
  // An unreadable tree is skipped, never thrown.
  tabs['tab-broken'] = { id: 'tab-broken', title: 'broken', get tree(): SplitNode { throw new Error('bad tree') } } as unknown as TerminalTab
  const rows = [
    { paneId: 'pane-14', sessionId: 'pty-14', provider: 'codex' as const }, // overrides the leaf's kind
    { paneId: 'pane-21', sessionId: 'pty-21', provider: undefined }, // no provider recorded: the leaf answers
    { paneId: 'pane-22', sessionId: 'pty-22', provider: 'antigravity' as const },
    { paneId: 'pane-23', sessionId: 'pty-22', provider: 'claude' as const }, // same session as the row before: the first wins
    { paneId: 'live-only', sessionId: 'pty-live-only', provider: 'claude' as const },
  ]
  return { tabs, rows, reads: () => reads }
}

describe('624 · providerResolver answers as providerOf, reading the tabs once', () => {
  const ids = ['pane-1', 'pty-1', 'pane-5', 'pty-s-10', 'shell-10', 'pane-14', 'pty-21', 'pty-22', 'pane-23', 'live-only', 'pty-12', 'x',
    'closed-pane', 'pty-gone', '', null, undefined, 'pane-3010', 'pty-3010', ...Array.from({ length: 200 }, (_, k) => `closed-${k}`)]

  it('the same provider for every id', () => {
    const { tabs, rows } = fleet()
    const resolve = providerResolver(rows, tabs)
    for (const id of ids) expect(resolve(id), String(id)).toBe(providerOf(id, rows, tabs))
    expect(resolve('pane-14')).toBe('codex')
    expect(resolve('pane-5')).toBeNull()
    expect(resolve('pty-12')).toBe('claude')
  })

  it('any number of asks reads each tab at most twice (the existing safeLeaves read), not once per ask', () => {
    const { tabs, rows, reads } = fleet()
    const resolve = providerResolver(rows, tabs)
    for (const id of ids) resolve(id)
    expect(reads()).toBeLessThanOrEqual(2 * TABS)
    const before = reads()
    for (const id of ids) providerOf(id, rows, tabs)
    console.info(`[624] ${ids.length} asks over ${TABS} tabs: resolver ${before} tree reads, per-ask scans ${reads() - before}`)
    expect(reads() - before).toBeGreaterThan(100 * TABS)
  })

  it('asks answered by a live row never read the tabs', () => {
    const { tabs, rows, reads } = fleet()
    const resolve = providerResolver(rows, tabs)
    expect(resolve('pane-14')).toBe('codex')
    expect(resolve('live-only')).toBe('claude')
    expect(reads()).toBe(0)
  })
})
