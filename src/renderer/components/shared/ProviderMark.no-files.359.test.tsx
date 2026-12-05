import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProviderMark, marksFromFiles, officialMarkFor } from './ProviderMark'
import { ProviderTile } from '../icons/HomeIcon'

/**
 * 359 (founder 5 Dec 2026): the official logo files stay on the founder line only; the public source has no
 * src/renderer/assets/provider-marks/ folder. A tree without it must still draw a mark for every provider: our own glyphs,
 * even with the switch on. The folder is stood in for here, so this runs the same in both trees.
 */
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = (await orig()) as { FEATURES: Record<string, boolean> }
  return { FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'officialProviderMarks' || k === 'antigravity' ? true : t[k as string] }) }
})
vi.mock('./provider-mark-files', () => ({ providerMarkFiles: () => ({}) }))
afterEach(cleanup)

describe('switch on, no logo files in this tree (the public source)', () => {
  it.each([
    ['claude', 'currentColor', 'M12 1.5C'],
    ['codex', 'currentColor', 'M12 3L21 12'],
    ['antigravity', 'none', 'M12 3L22 21H2Z'],
    ['unknown', 'none', 'M12 4.5L19.5'],
  ] as const)('%s draws our own glyph, never an image', (p, fill, d) => {
    const { container } = render(<ProviderMark provider={p} />)
    const mark = container.querySelector(`[data-provider-mark="${p}"]`)!
    expect(mark.hasAttribute('data-official')).toBe(false)
    expect(container.querySelector('img, image')).toBeNull()
    const path = mark.querySelector('svg path')!
    expect(path.getAttribute('fill')).toBe(fill)
    expect(path.getAttribute('d')!.startsWith(d)).toBe(true)
    expect(officialMarkFor(p)).toBeNull()
  })

  it('inside an SVG scene too: the glyph, no <image>', () => {
    const { container } = render(<svg><ProviderMark provider="claude" inSvg /></svg>)
    expect(container.querySelector('[data-provider-mark="claude"]')!.hasAttribute('data-official')).toBe(false)
    expect(container.querySelector('image')).toBeNull()
  })

  it('the map card / legend tile stays the Cl/Cx monogram', () => {
    render(<><ProviderTile provider="claude" /><ProviderTile provider="codex" /></>)
    expect(screen.getByRole('img', { name: 'Claude' })).toHaveTextContent('Cl')
    expect(screen.getByRole('img', { name: 'Codex' })).toHaveTextContent('Cx')
    expect(document.querySelector('[data-official], img')).toBeNull()
  })

  it('the plain-text name still spells the provider out beside the glyph', () => {
    const { container } = render(<ProviderMark provider="codex" label />)
    expect(container.querySelector('[data-provider-label="codex"]')!.textContent).toBe('Codex')
  })
})

describe('marksFromFiles: a provider draws its official mark only when every file it needs is there', () => {
  const svg = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" data-n="${n}"/>`
  const data = (n: number) => `data:image/svg+xml;base64,${btoa(svg(n))}`

  it('no files: no provider has a mark', () => {
    expect(marksFromFiles({})).toEqual({ antigravity: [], claude: [], codex: [] })
  })

  it('all files: each mark is its own file, the Blossom one per theme', () => {
    const m = marksFromFiles({ 'claude-spark-clay.svg': svg(1), 'openai-blossom-black.svg': svg(2), 'openai-blossom-white.svg': svg(3), 'antigravity-app.svg': svg(4) })
    expect(m.claude.map(x => [x.src, x.theme])).toEqual([[data(1), undefined]])
    expect(m.codex.map(x => [x.src, x.theme])).toEqual([[data(2), 'light'], [data(3), 'dark']])
    expect(m.antigravity.map(x => x.src)).toEqual([data(4)])
  })

  it('half a Blossom is no Blossom: one theme would show nothing on the other', () => {
    expect(marksFromFiles({ 'openai-blossom-white.svg': svg(3) }).codex).toEqual([])
    expect(marksFromFiles({ 'openai-blossom-black.svg': svg(2) }).codex).toEqual([])
  })

  it('files are matched by exact name; anything else in the folder is ignored', () => {
    expect(marksFromFiles({ 'claude-spark.svg': svg(1), 'other.svg': svg(5) })).toEqual({ antigravity: [], claude: [], codex: [] })
  })
})
