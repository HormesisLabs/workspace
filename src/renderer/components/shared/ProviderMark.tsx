import type { ReactElement, ReactNode } from 'react'
import { FEATURES } from '../../../shared/feature-flags'
import { providerMarkFiles } from './provider-mark-files'
import './provider-mark.css'

export type Provider = 'claude' | 'codex' | 'antigravity' | 'unknown'

/** The provider of a pane kind / provenance field. Anything that is not an agent kind is `unknown`, never a guess. */
export function toProvider(kind: string | null | undefined): Provider {
  return kind === 'claude' || kind === 'codex' || (kind === 'antigravity' && FEATURES.antigravity) ? kind : 'unknown'
}

export const PROVIDER_NAME: Record<Provider, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', unknown: 'Unknown provider' }

// 24-unit grid. Distinct silhouettes so the mark reads without colour (196):
// Claude a four-point spark (concave sides), Codex a solid diamond (straight sides),
// unknown a hollow diamond. The shapes the pane frame used as ✦/◆ since before 196, drawn
// as SVG so every font renders them the same.
const SHAPE: Record<Provider, ReactElement> = {
  claude: <path d="M12 1.5C12.9 8.4 15.6 11.1 22.5 12C15.6 12.9 12.9 15.6 12 22.5C11.1 15.6 8.4 12.9 1.5 12C8.4 11.1 11.1 8.4 12 1.5Z" fill="currentColor" />,
  antigravity: <path d="M12 3L22 21H2Z" fill="none" stroke="currentColor" strokeWidth="2" />,
  codex: <path d="M12 3L21 12L12 21L3 12Z" fill="currentColor" />,
  unknown: <path d="M12 4.5L19.5 12L12 19.5L4.5 12Z" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinejoin="round" />,
}

/**
 * 280: the providers' official marks, used only while `FEATURES.officialProviderMarks` is on (it needs both companies'
 * written permission: docs/legal/PROVIDER-MARKS.md). The files are the press/brand-kit SVGs byte for byte, drawn as
 * images so nothing can recolour, crop or restyle them (both owners forbid alterations). Claude's Spark comes in one
 * colour (Clay) that reads on both themes; OpenAI's Blossom has no colour, only black or white, so it carries one
 * file per theme. The Blossom file holds its own prescribed clear space (the flower is 2/3 of the canvas), so its
 * box is 1.5em and the flower itself lands at the text size, like the Spark (provider-mark.css).
 * 359: the files are on the founder line only (founder builds turn the switch on); the public source has none of them,
 * and there every provider keeps its glyph whatever the switch says.
 */
type OfficialMark = { src: string; theme?: 'light' | 'dark' }
type OfficialProvider = 'claude' | 'codex' | 'antigravity'
/** The files each official mark needs (src/renderer/assets/provider-marks/). The Blossom needs both themes' files. */
const MARK_FILES: Record<OfficialProvider, ReadonlyArray<{ file: string; theme?: 'light' | 'dark' }>> = {
  antigravity: [{ file: 'antigravity-app.svg' }],
  claude: [{ file: 'claude-spark-clay.svg' }],
  codex: [{ file: 'openai-blossom-black.svg', theme: 'light' }, { file: 'openai-blossom-white.svg', theme: 'dark' }],
}
/**
 * Pure: the marks a set of files (name → SVG text) can draw. A provider gets its official mark only when every file it
 * needs is there; otherwise its list is empty and it keeps its glyph (359: the public source has no logo files at all).
 */
export function marksFromFiles(files: Readonly<Record<string, string>>): Record<OfficialProvider, ReadonlyArray<OfficialMark>> {
  const marks = (p: OfficialProvider) => MARK_FILES[p].every(m => typeof files[m.file] === 'string')
    ? MARK_FILES[p].map(m => ({ src: /* @__PURE__ */ svgData(files[m.file]), theme: m.theme }))
    : []
  return { antigravity: marks('antigravity'), claude: marks('claude'), codex: marks('codex') }
}
let official: Record<OfficialProvider, ReadonlyArray<OfficialMark>> | null = null
/**
 * Built lazily, on the first call behind the switch (280-r3, verifier F1): with `officialProviderMarks` false nothing
 * reaches this, so the bundler drops it and the `?raw` imports of provider-mark-files.ts with it — no byte of any owner's
 * artwork is in a default build (assertNoProviderMarks, scripts/public-release.mjs, greps `dist/renderer` for it).
 */
export function officialMarks(): Record<OfficialProvider, ReadonlyArray<OfficialMark>> {
  return official ??= marksFromFiles(providerMarkFiles())
}

/** The file's own bytes, base64: Vite's inlining would re-serialise the SVG (quotes, whitespace); this cannot. */
function svgData(raw: string): string { return `data:image/svg+xml;base64,${btoa(raw)}` }

/** Which marks draw: the official ones (when allowed and their files are in this tree), or the neutral glyphs. Unknown is
 *  always the ◇ glyph. */
export function officialMarkFor(p: Provider): ReadonlyArray<OfficialMark> | null {
  const marks = FEATURES.officialProviderMarks && (p === 'claude' || p === 'codex' || p === 'antigravity') ? officialMarks()[p] : null
  return marks?.length ? marks : null
}

/**
 * Which provider runs an agent: one small monochrome glyph, sized to the text beside it
 * (1em: R-TYPE-ONE is one text size, so the mark follows it). Name in the tooltip and aria.
 * The provider comes from the pane's kind or a provenance field, never from its title.
 *
 * In HTML the name rides on a wrapping span (`title` + `aria-label`), never as text: an SVG `<title>`
 * is text content, and would put "Claude" into every name's copy-paste and text match. `inSvg` is for
 * a mark drawn inside an SVG scene, where a span cannot live; there the SVG `<title>` is the tooltip.
 *
 * 227: the size is intrinsic — `width`/`height="1em"` attributes on the `<svg>`, not only CSS. Chromium ignores CSS
 * width/height on an `<svg>` nested in another SVG (computed 10px, laid out at 100 % of the scene), so the `inSvg` mark
 * of an off-screen packet's edge marker drew a ✦ the size of the whole map. An attribute-less `<svg>` defaults to
 * 100 % × 100 %; with the attributes, no lost or overridden CSS rule can turn the mark into anything but 1em.
 */
export function ProviderMark({ provider, className, inSvg = false, label = false }: { provider: Provider | null | undefined; className?: string; inSvg?: boolean; label?: boolean }) {
  const p = toProvider(provider)
  const name = PROVIDER_NAME[p]
  const cls = `provider-mark${className ? ` ${className}` : ''}`
  const official = officialMarkFor(p)
  if (official) {
    // The Blossom's 1.5em box, centred on the 24-unit grid: the same flower size as the HTML mark.
    const box = p === 'codex' ? { x: -6, y: -6, width: 36, height: 36 } : { x: 0, y: 0, width: 24, height: 24 }
    const size = p === 'codex' ? '1.5em' : '1em'
    if (inSvg) return <svg className={cls} data-provider-mark={p} data-official="" viewBox="0 0 24 24" width="1em" height="1em" overflow="visible" role="img" aria-label={name}><title>{name}</title>
      {official.map(o => <image key={o.src} href={o.src} {...box} data-theme-only={o.theme} />)}</svg>
    return <span className={cls} data-provider-mark={p} data-official="" role="img" aria-label={name} title={name}>
      {/* Sized inline, like 227's width/height attributes: with every stylesheet lost, the Blossom file would lay out at 721 px. */}
      {/* The light-theme file is `hidden` until the light theme's CSS shows it: with no stylesheet, only the default (dark) one draws. */}
      {official.map(o => <img key={o.src} src={o.src} alt="" aria-hidden draggable={false} data-theme-only={o.theme} hidden={o.theme === 'light'} style={{ width: size, height: size }} />)}
    </span>
  }
  if (inSvg) return <svg className={cls} data-provider-mark={p} viewBox="0 0 24 24" width="1em" height="1em" role="img" aria-label={name}><title>{name}</title>{SHAPE[p]}</svg>
  const glyph = <span className={cls} data-provider-mark={p} role="img" aria-label={name} title={name}>
    <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden focusable="false">{SHAPE[p]}</svg>
  </span>
  // 280: `label` spells the provider out beside a neutral glyph (plain text is what the Claude Code legal page allows
  // without permission). Only where it costs no truncation (the dock header, measured), and never beside an official
  // mark, which is recognisable on its own. aria-hidden: the mark already says the name to a screen reader.
  return label && p !== 'unknown' ? <>{glyph}<span className="provider-mark-label" data-provider-label={p} aria-hidden>{name}</span></> : glyph
}

/** A sentence that names an agent ("Waiting for the agent: review"), with the mark placed just before that name.
 *  The name must appear verbatim; if it doesn't, the mark leads the sentence. No provider (null): the text alone. */
export function withProviderMark(text: string, name: string, provider: Provider | null | undefined): ReactNode {
  if (provider == null) return text
  const at = name ? text.indexOf(name) : -1
  const mark = <ProviderMark provider={provider} className="pm-gap" />
  return at < 0 ? <>{mark}{text}</> : <>{text.slice(0, at)}{mark}{text.slice(at)}</>
}
