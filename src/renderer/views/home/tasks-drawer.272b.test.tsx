import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HomeDrawer } from './HomeDrawer'
import { LeadTasks } from './LeadTasks'
import { TASKS_DRAWER_ID, openTaskCount, tasksDrawerSpec } from './tasks-drawer'
import { HOME_TOOLBAR_PRIORITY } from '../HomeMapToolbar'
import type { HomeTaskRow } from '../home-task-rows'
import type { HomeAgent } from '../home-map-model'

/**
 * 272b · The task view (founder, 1 Oct: "where the heck is the task view?"). Measured on the live fleet: the PM's lead
 * hosted 25 tasks and the map showed a 12 px "▣ 12" whose click left the map for the Work rail. The view is now a Tasks
 * drawer on the map: a toolbar chip, and the lead's own "N tasks" chip opening it with that lead first.
 * The rendered contract (no rect moves, AA, selection, Esc) is probe-272b.mjs in tmp/next191/272-mock-parity.
 */
const agents: HomeAgent[] = [
  { paneId: 'pm', sessionId: 's0', title: 'Hormesis Workpace PM', displayName: 'Hormesis Workpace PM' } as HomeAgent,
  { paneId: 'kip', sessionId: 's1', title: 'x', displayName: 'Kip L. — Agent', agentIdentity: { name: 'Kip L. — Agent', role: 'Agent' } } as HomeAgent,
  { paneId: 'bb', sessionId: 's2', title: 'BirdBite BigLead', displayName: 'BirdBite BigLead' } as HomeAgent,
]
const row = (id: string, host: string | undefined, state: HomeTaskRow['state'], glyph: HomeTaskRow['glyph'], title = id): HomeTaskRow =>
  ({ id, workRowIds: [`w:${id}`], title, state, glyph, direction: 'out', hostPaneId: host, assignees: ['kip'], at: 0, orderKey: 0 } as unknown as HomeTaskRow)
const rows = [
  row('a', 'pm', 'Working', 'working', '273 · zoom ramp'), row('b', 'pm', 'Done today', 'done'),
  row('c', 'bb', 'Needs you', 'needs-you'), row('d', undefined, 'Working', 'working'),
]
const spec = (extra: Partial<Parameters<typeof tasksDrawerSpec>[0]> = {}) =>
  tasksDrawerSpec({ rows, agents, now: 0, onSelect: vi.fn(), onOpenInWork: vi.fn(), ...extra })

describe('272b · the Tasks drawer', () => {
  it('counts OPEN tasks (closed today is listed, never counted, 213 B)', () => {
    const s = spec()
    expect(s.id).toBe(TASKS_DRAWER_ID)
    expect(s.count).toBe(3)
    expect(openTaskCount(rows)).toBe(3)
    expect(s.groups.flatMap(g => g.rows)).toHaveLength(4)
  })

  it('groups by host: the lead that asked first, then needs-you, then the rest, "No lead" last', () => {
    expect(spec().groups.map(g => g.key)).toEqual(['bb', 'pm', 'no-lead'])
    expect(spec({ firstHost: 'pm' }).groups.map(g => g.key)).toEqual(['pm', 'bb', 'no-lead'])
  })

  it('renders the mock grammar: square glyph, title, state · who it waits on (no role suffix); click selects, double-click opens Work', () => {
    const onSelect = vi.fn(), onOpenInWork = vi.fn()
    render(<HomeDrawer spec={spec({ onSelect, onOpenInWork, selectedId: 'a' })} onClose={() => {}} />)
    const r = screen.getByRole('button', { name: 'Task: 273 · zoom ramp, running, assigned to Kip L., <1m' })
    expect(r.querySelector('.home-task-glyph')).not.toBeNull()
    expect(r.textContent).toContain('waiting on Kip L.')
    expect(r.textContent).not.toContain('— Agent')
    expect(r.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(r); expect(onSelect).toHaveBeenCalledWith(rows[0])
    fireEvent.doubleClick(r); expect(onOpenInWork).toHaveBeenCalledWith(rows[0])
  })

  it('keeps the 213 E path to Work from each lead group', () => {
    const onOpenHostInWork = vi.fn()
    render(<HomeDrawer spec={spec({ onOpenHostInWork })} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: "Open Hormesis Workpace PM's tasks in Work" }))
    expect(onOpenHostInWork).toHaveBeenCalledWith('pm')
  })

  it('ranks its toolbar chip right after the counters, so it is never folded into ⋯ before past runs', () => {
    const p = HOME_TOOLBAR_PRIORITY as readonly string[]
    expect(p.indexOf('drawer-tasks')).toBe(p.indexOf('counts') + 1)
    expect(p.indexOf('drawer-tasks')).toBeLessThan(p.indexOf('drawer-requests'))
  })
})

describe('272b · the lead chip says what it counts and opens the drawer', () => {
  it('opensIn="drawer": "N tasks" and a Show tooltip; the default stays "Open … in Work" (213 E)', () => {
    const onShowAll = vi.fn()
    const { rerender } = render(<LeadTasks rows={rows} mode="chip" shown={0} agents={agents} now={0} hostName="Lena T." opensIn="drawer" onShowAll={onShowAll} />)
    const chip = screen.getByRole('button', { name: '4 tasks, 1 blocked on you' })
    expect(chip.textContent).toBe('3tasks')
    expect(chip.getAttribute('title')).toBe("Show Lena T.'s 4 tasks")
    fireEvent.click(chip); expect(onShowAll).toHaveBeenCalledWith(rows)
    rerender(<LeadTasks rows={rows} mode="chip" shown={0} agents={agents} now={0} hostName="Lena T." onShowAll={onShowAll} />)
    expect(screen.getByRole('button', { name: '4 tasks, 1 blocked on you' }).getAttribute('title')).toBe("Open Lena T.'s 4 tasks in Work")
  })
})

describe('272b · drawer text clears AA on --bg-elev (computed pairs from the tokens)', () => {
  const index = readFileSync(join(__dirname, '..', '..', 'index.css'), 'utf8')
  const drawerCss = readFileSync(join(__dirname, 'drawer.css'), 'utf8')
  const lightAt = index.indexOf(":root[data-theme='light']")
  const blocks = { dark: index.slice(0, lightAt), light: index.slice(lightAt, index.indexOf('@layer base')) }
  const tok = (b: string, n: string) => b.match(new RegExp(`--${n}:\\s*(\\d+) (\\d+) (\\d+)`))!.slice(1, 4).map(Number)
  const lum = (c: number[]) => c.map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0)
  const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
  it.each(['light', 'dark'] as const)('%s: the drawer\'s small numbers and meta text use a token that passes', theme => {
    const bg = tok(blocks[theme], 'bg-elev')
    for (const sel of ['.home-drawer-group-n', '.home-drawer-row .home-drawer-age', '.home-drawer-row .home-drawer-meta']) {
      const rule = drawerCss.split('\n').find(l => l.startsWith(sel + ' {'))
      const name = rule?.match(/color: rgb\(var\(--([\w-]+)\)\)/)?.[1]
      expect(name, sel).toBeDefined()
      expect(ratio(tok(blocks[theme], name!), bg), `${sel} (--${name}) on --bg-elev`).toBeGreaterThanOrEqual(4.5)
    }
  })
})
