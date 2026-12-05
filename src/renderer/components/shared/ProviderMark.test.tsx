import { FEATURES } from '../../../shared/feature-flags'
import { readFileSync } from 'node:fs'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ProviderMark, toProvider, withProviderMark } from './ProviderMark'
import { notificationProvider, providerOf, providerOfTab } from '../../lib/provider-of'
import { waitingBadgeParts, waitingBadgeText, type PaneWait } from '../../../shared/pane-wait'
import type { TerminalTab } from '../../stores/terminalStore'

/** 196: one provider mark, everywhere an agent is named. These pin the mark itself and where its provider comes from. */

// Leaves in order, as a right-leaning chain of binary branches (leaves() walks a before b).
const chain = (id: string, kinds: Array<'claude' | 'codex' | 'shell'>, i = 0): unknown => i === kinds.length - 1
  ? { kind: 'leaf', id: `${id}-${i}`, sessionId: `${id}-s${i}`, paneKind: kinds[i] }
  : { kind: 'branch', id: `${id}-b${i}`, direction: 'right', a: { kind: 'leaf', id: `${id}-${i}`, sessionId: `${id}-s${i}`, paneKind: kinds[i] }, b: chain(id, kinds, i + 1) }
const tab = (id: string, ...kinds: Array<'claude' | 'codex' | 'shell'>): TerminalTab =>
  ({ id, domainId: 'd', cwd: '/w', title: `${id} title`, activePaneId: `${id}-0`, tree: chain(id, kinds) } as unknown as TerminalTab)

describe('ProviderMark', () => {
  it.each([['claude', 'Claude'], ['codex', 'Codex'], ['unknown', 'Unknown provider']] as const)('%s: an image named %s, with the name as its tooltip', (provider, name) => {
    const { container } = render(<ProviderMark provider={provider} />)
    const mark = container.querySelector('[data-provider-mark]')!
    expect(mark.getAttribute('data-provider-mark')).toBe(provider)
    expect(mark.getAttribute('role')).toBe('img')
    expect(mark.getAttribute('aria-label')).toBe(name)
    expect(mark.getAttribute('title')).toBe(name)
  })

  it('adds no text: the name never leaks into a row\'s copy-paste or text match', () => {
    const { container } = render(<p><ProviderMark provider="claude" />Lena T.</p>)
    expect(container.querySelector('p')!.textContent).toBe('Lena T.')
  })

  it('inside an SVG scene it is a bare svg whose <title> is the tooltip', () => {
    const { container } = render(<svg><ProviderMark provider="codex" inSvg /></svg>)
    const mark = container.querySelector('svg [data-provider-mark]')!
    expect(mark.tagName.toLowerCase()).toBe('svg')
    expect(mark.querySelector('title')?.textContent).toBe('Codex')
  })

  it('draws the selected artwork, keeping unknown a neutral outline', () => {
    if (FEATURES.officialProviderMarks) {
      for (const provider of ['claude', 'codex'] as const) {
        const mark = render(<ProviderMark provider={provider} />).container.querySelector('[data-provider-mark]')!
        expect(mark).toHaveAttribute('data-official')
        const files = provider === 'claude' ? ['claude-spark-clay.svg'] : ['openai-blossom-black.svg', 'openai-blossom-white.svg']
        const images = [...mark.querySelectorAll('img')]
        expect(images).toHaveLength(files.length)
        images.forEach((img, i) => expect(img.src).toBe('data:image/svg+xml;base64,' + readFileSync('src/renderer/assets/provider-marks/' + files[i]).toString('base64')))
        expect(images.map(img => img.dataset.themeOnly)).toEqual(provider === 'claude' ? [undefined] : ['light', 'dark'])
      }
      const unknown = render(<ProviderMark provider="unknown" />).container.querySelector('[data-provider-mark]')!
      expect(unknown).not.toHaveAttribute('data-official')
      expect(unknown.querySelector('path')).toHaveAttribute('fill', 'none')
      return
    }
    const drawing = (p: 'claude' | 'codex' | 'unknown') => render(<ProviderMark provider={p} />).container.querySelector('svg')!
    const [c, x, u] = [drawing('claude'), drawing('codex'), drawing('unknown')]
    expect(new Set([c.innerHTML, x.innerHTML, u.innerHTML]).size).toBe(3)
    // Claude a filled spark, Codex a filled diamond, unknown an outlined diamond.
    expect(c.querySelector('path')!.getAttribute('fill')).toBe('currentColor')
    expect(x.querySelector('path')!.getAttribute('fill')).toBe('currentColor')
    expect(u.querySelector('path')!.getAttribute('fill')).toBe('none')
    // Monochrome: every paint is the text colour or none.
    for (const svg of [c, x, u]) for (const el of svg.querySelectorAll('*'))
      for (const attr of ['fill', 'stroke']) { const v = el.getAttribute(attr); if (v) expect(['currentColor', 'none']).toContain(v) }
  })

  it('uses em sizing, including the official Blossom clear space', () => {
    const mark = render(<ProviderMark provider="codex" />).container.querySelector('[data-provider-mark]')!
    // 227: 1em as ATTRIBUTES too, so the size survives a lost CSS rule and Chromium's nested-svg layout.
    if (FEATURES.officialProviderMarks) {
      expect(mark.querySelectorAll('img')).toHaveLength(2)
      for (const img of mark.querySelectorAll('img')) {
        expect(img.style.width).toBe('1.5em')
        expect(img.style.height).toBe('1.5em')
      }
    } else {
      expect(mark.querySelector('svg')!.getAttribute('width')).toBe('1em')
      expect(mark.querySelector('svg')!.getAttribute('height')).toBe('1em')
    }
    expect(mark.classList.contains('provider-mark')).toBe(true)
  })

  it('a missing provider is unknown, never a guess', () => {
    expect(toProvider(undefined)).toBe('unknown')
    expect(toProvider('shell')).toBe('unknown')
    expect(render(<ProviderMark provider={null} />).container.querySelector('[data-provider-mark]')!.getAttribute('data-provider-mark')).toBe('unknown')
  })

  it('withProviderMark with no provider is the sentence alone', () => {
    expect(withProviderMark('Waiting for Lena T.', 'Lena T.', null)).toBe('Waiting for Lena T.')
  })

  it('withProviderMark puts the mark directly before the named agent', () => {
    const { container } = render(<p>{withProviderMark('Waiting for Lena T.: review', 'Lena T.', 'codex')}</p>)
    const p = container.querySelector('p')!
    expect(p.firstChild?.textContent).toBe('Waiting for ')
    expect((p.childNodes[1] as Element).getAttribute('data-provider-mark')).toBe('codex')
    expect(p.childNodes[2].textContent).toBe('Lena T.: review')
  })
})

describe('provider-of: the provider comes from the pane, never the title', () => {
  const rows = [{ paneId: 'p1', sessionId: 's1', provider: 'codex' as const, title: 'Claude helper' }]
  it('a live row answers by pane or session id', () => {
    expect(providerOf('p1', rows, {})).toBe('codex')
    expect(providerOf('s1', rows, {})).toBe('codex')
  })
  it('falls back to the tab leaf kind; a shell pane, or an id that is no open pane, has no mark', () => {
    const tabs = { t: tab('t', 'shell', 'claude') }
    expect(providerOf('t-1', [], tabs)).toBe('claude')
    expect(providerOf('t-0', [], tabs)).toBeNull()
    expect(providerOf('closed-pane', [], tabs)).toBeNull()
  })
  it('an unreadable tab tree costs the mark, never the surface', () => {
    const broken = { tree: { type: 'leaf' } } as unknown as TerminalTab
    expect(() => providerOf('x', [], { b: broken })).not.toThrow()
    expect(providerOfTab(broken)).toBeNull()
  })
  it('providerOfTab: the first agent leaf (the one that names the row), null without an agent', () => {
    expect(providerOfTab(tab('a', 'shell', 'codex', 'claude'))).toBe('codex')
    expect(providerOfTab(tab('b', 'shell'))).toBeNull()
  })
  it('a notification: its own pane first, else its source tab', () => {
    const of = (id: string) => providerOf(id, rows, {})
    expect(notificationProvider({ agentNotice: { kind: 'question', paneId: 'p1' } }, of, {})).toBe('codex')
    expect(notificationProvider({ source: { tabId: 't' } }, of, { t: tab('t', 'claude') })).toBe('claude')
    expect(notificationProvider({ source: { tabId: 'shell' } }, of, { shell: tab('shell', 'shell') })).toBeNull()
  })
  it('K1: a notice Workspace raises about an agent (its pane in `source` only) is marked by that pane, not the tab\'s first', () => {
    const of = (id: string) => providerOf(id, rows, {})
    // The tab's first agent is Claude; the notice is about its Codex pane p1 ("moved and is waiting").
    expect(notificationProvider({ source: { tabId: 't', paneId: 'p1' } }, of, { t: tab('t', 'claude') })).toBe('codex')
  })
})

describe('waiting badge carries the waited-on pane (A4)', () => {
  const wait = (who: PaneWait['who'], onPaneId?: string): PaneWait => ({ kind: 'question', on: who === 'owner' ? 'Lena T.' : 'you', onPaneId, who, since: 0 })
  it('an agent it waits on has a pane; "you" never does', () => {
    expect(waitingBadgeParts(wait('owner', 'p-lena'), 60_000)).toMatchObject({ on: 'Lena T.', agentPaneId: 'p-lena' })
    expect(waitingBadgeParts(wait('founder', 'p-stale'), 60_000).agentPaneId).toBeUndefined()
  })
  it('the text is unchanged', () => {
    expect(waitingBadgeText(wait('owner', 'p-lena'), 60_000)).toBe('waiting on Lena T. · 1m')
  })
})
