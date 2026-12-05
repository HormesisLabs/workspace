import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { writeFileSync } from 'node:fs'
import type { Domain } from '../../../shared/types'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'

let renders = 0
let mounts = 0
let unmounts = 0
vi.mock('./TerminalPane', () => ({ TerminalPane: ({ paneId, userTitle }: { paneId: string; userTitle?: string }) => {
  renders++
  useEffect(() => { mounts++; return () => { unmounts++ } }, [])
  return <textarea data-pane={paneId} data-title={userTitle} defaultValue={`unsubmitted ${paneId}`} />
} }))
const { TerminalGrid } = await import('./TerminalGrid')
afterEach(cleanup)

it('isolates warm switching from the other 98 terminals and retains drafts', () => {
  renders = mounts = unmounts = 0
  Object.assign(window.workspace, { listAgentAdapters: vi.fn(async () => []) })
  const tabs: Record<string, TerminalTab> = {}
  for (let i = 0; i < 100; i++) tabs[`t${i}`] = {
    id: `t${i}`, domainId: 'd', cwd: '/w', title: `agent ${i}`, activePaneId: `p${i}`,
    tree: { kind: 'leaf', id: `p${i}`, sessionId: `s${i}`, paneKind: i % 2 ? 'codex' : 'claude' },
  }
  useTerminalStore.getState().hydrate({ tabs, tabsByDomain: { d: Object.keys(tabs) }, activeTabByDomain: { d: 't0' } })
  const dock = (n: number) => <TerminalGrid domain={{ id: 'd', name: 'test' } as Domain} focusTabId={`t${n}`} focusPaneId={`p${n}`} />
  const start = performance.now()
  const view = render(dock(0))
  const coldMs = performance.now() - start
  const draft = document.querySelector<HTMLTextAreaElement>('[data-pane="p0"]')!
  draft.value = 'human draft, not submitted'
  renders = 0
  const samples: number[] = []
  for (let i = 0; i < 40; i++) {
    const now = performance.now()
    view.rerender(dock((i + 1) % 2))
    samples.push(performance.now() - now)
  }
  samples.sort((a, b) => a - b)
  const metrics = { harness: 'happy-dom, real Grid/SplitTree; stub terminal; 100 agents, 40 warm switches', coldMs, warmMedianMs: samples[20], warmP95Ms: samples[38], renders, mounts, unmounts }
  console.log(JSON.stringify(metrics))
  if (process.env.FELIX_METRICS) writeFileSync(process.env.FELIX_METRICS, JSON.stringify(metrics, null, 2) + '\n')
  expect(mounts).toBe(100)
  expect(unmounts).toBe(0)
  expect(document.querySelector('[data-pane="p0"]')).toBe(draft)
  expect(draft.value).toBe('human draft, not submitted')
  expect(window.workspace.writeTerminal).not.toHaveBeenCalled()
  expect(window.workspace.resizeTerminal).not.toHaveBeenCalled()
  if (!process.env.FELIX_BASELINE) expect(renders).toBe(80)
  // Memoization must still deliver updates to an offscreen agent.
  const beforeUpdate = renders
  act(() => useTerminalStore.setState({ tabs: { ...tabs, t50: { ...tabs.t50,
    tree: { ...tabs.t50.tree, userTitle: 'updated while hidden' } as TerminalTab['tree'],
  } } }))
  expect(document.querySelector('[data-pane="p50"]')?.getAttribute('data-title')).toBe('updated while hidden')
  if (!process.env.FELIX_BASELINE) expect(renders).toBe(beforeUpdate + 1)
})
