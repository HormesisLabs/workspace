import { FEATURES } from '../../../shared/feature-flags'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HOME_ICONS, HOME_ICON_IDS, iconRowSentence, pressureTone } from './home-icons'
import { HomeIcon, HomeLegend, IconCount, IconRow, PressureIcon, ProviderTile } from './HomeIcon'

afterEach(cleanup)

describe('home icon registry (§18.2)', () => {
  it('covers every legend family the guidelines name', () => {
    for (const id of ['working', 'idle', 'monitoring', 'interrupted', 'starting', 'queued', 'archived', 'lead', 'worker', 'reviewer', 'perma', 'monitor',
      'waits-human', 'waits-agent', 'blocks-others', 'message-waiting', 'pending', 'running', 'awaiting-verify', 'passed', 'failed', 'held', 'project', 'group', 'graph',
      'sends-to', 'receives-from', 'reviews', 'blocks', 'blocked-by', 'coordinates', 'delivered', 'link-pending', 'unconfirmed', 'schedule', 'timer', 'surface',
      'move', 'resize', 'collapse', 'expand', 'scope', 'fit', 'more', 'quota', 'terminals']) expect(HOME_ICON_IDS).toContain(id)
  })
  it('gives every icon a shape, a tone and count words free of banned jargon', () => {
    for (const id of HOME_ICON_IDS) {
      const spec = HOME_ICONS[id]
      expect(spec.shapes.length, id).toBeGreaterThan(0)
      expect(spec.aria(3), id).toMatch(/3/)
      expect(spec.aria(3), id).not.toMatch(/active|unconfirmed|Accepted|Coordinat/)
    }
  })
  it('keeps shapes distinct inside a family, so colour is never the only signal', () => {
    const families = new Map<string, Set<string>>()
    for (const id of HOME_ICON_IDS) {
      const spec = HOME_ICONS[id]
      if (['relation', 'run'].includes(spec.family)) continue // relations deliberately reuse role/dependency shapes
      const key = JSON.stringify(spec.shapes)
      const seen = families.get(spec.family) ?? new Set<string>()
      expect(seen.has(key), `${id} duplicates a ${spec.family} shape`).toBe(false)
      seen.add(key); families.set(spec.family, seen)
    }
  })
  it('reads an icon row as one sentence and omits zeros', () => {
    expect(iconRowSentence([{ icon: 'working', n: 3 }, { icon: 'idle', n: 33 }, { icon: 'waits-human', n: 1 }, { icon: 'no-updates', n: 0 }], 'Backend'))
      .toBe('Backend: 3 working, 33 idle, 1 thing needs you')
    expect(iconRowSentence([{ icon: 'idle', n: 0 }])).toBe('')
  })
  it('grades pressure ok < 60%, warn 60–85%, alert above', () => {
    expect([pressureTone(0.42), pressureTone(0.78), pressureTone(0.91)]).toEqual(['ok', 'warn', 'alert'])
  })
})

describe('icon components', () => {
  it('renders counts as icon + number with the sentence as the accessible name', () => {
    render(<IconRow items={[{ icon: 'working', n: 1 }, { icon: 'idle', n: 2 }, { icon: 'no-updates', n: 0 }]} subject="Leads" />)
    const row = screen.getByRole('img', { name: 'Leads: 1 working, 2 idle' })
    expect(row).toHaveTextContent('12')
    expect(row.querySelectorAll('.hi-count')).toHaveLength(2)
    expect(row).not.toHaveTextContent(/working|idle/)
  })
  it('draws nothing for a zero count or an empty row', () => {
    const { container } = render(<><IconCount icon="failed" n={0} /><IconRow items={[{ icon: 'idle', n: 0 }]} /></>)
    expect(container.innerHTML).toBe('')
  })
  it('labels a standalone icon, hides a decorative one', () => {
    render(<><HomeIcon id="lead" label="Lead" /><HomeIcon id="idle" /></>)
    expect(screen.getByRole('img', { name: 'Lead' })).toHaveAttribute('data-tone', 'fg')
    expect(document.querySelector('[data-icon="idle"]')).toHaveAttribute('aria-hidden', 'true')
  })
  it('uses the selected provider tile and shows pressure level in the shape', () => {
    render(<><ProviderTile provider="codex" /><PressureIcon kind="terminals" used={420} limit={511} /></>)
    const tile = screen.getByRole('img', { name: 'Codex' })
    if (FEATURES.officialProviderMarks) {
      expect(tile).toHaveAttribute('data-official')
      expect(tile.querySelectorAll('img')).toHaveLength(2)
      expect(tile.textContent).toBe('')
    } else {
      expect(tile).not.toHaveAttribute('data-official')
      expect(tile).toHaveTextContent('Cx')
    }
    const terminals = screen.getByRole('img', { name: '420 of 511 terminals open' })
    expect(terminals).toHaveAttribute('data-tone', 'warn')
    expect(terminals).toHaveAttribute('data-level', '82')
  })
  it('renders the legend from the registry', () => {
    render(<HomeLegend />)
    expect(screen.getByRole('list', { name: 'Shapes' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'waits on you' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'held for you' })).toBeInTheDocument()
  })
})

describe('706: Home survives a bad icon id', () => {
  it('draws a fallback for an unknown id and never throws', () => {
    const { container } = render(<HomeIcon id={'nope' as never} tone="incoming" />)
    expect(container.querySelector('svg.hi')?.getAttribute('data-tone')).toBe('incoming')
    expect(container.querySelectorAll('circle').length).toBe(1)
  })
  it('has an icon and a word for every wait kind', async () => {
    const { WAIT_KIND_ICON, WAIT_KIND_WORD } = await import('../../views/home/Badges')
    for (const k of ['handoff', 'review', 'step', 'message', 'lane'] as const) {
      expect(HOME_ICON_IDS, k).toContain(WAIT_KIND_ICON[k])
      expect(WAIT_KIND_WORD[k], k).toBeTruthy()
    }
  })
})
