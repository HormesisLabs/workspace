/** The fit ladder measures several CSS forms. Only its in-flow inputs may invalidate it;
 * popovers and resize-handle feedback are not part of those forms. */
const OMIT = '.rp-pop, [role="dialog"], [data-status-resize], [data-status-fit-ignore]'
const OUTPUT_ATTRS = new Set(['data-segment-w', 'data-segment-empty', 'data-segment-min', 'data-segment-max',
  'data-has-strip', 'data-has-notice', 'data-has-accounts-fold', 'data-acct-w', 'data-mon-w',
  'data-lead-w', 'data-lead-strip-out', 'data-lead-empty', 'data-seg-measure', 'data-squeeze',
  'data-acct', 'data-mon', 'data-lead-measure', 'data-fit', 'data-fit-n'])
const OUTPUT_STYLE = new Set(['--lead-w', '--lead-notice-min', '--lead-strip-min', '--acct-w', '--mon-w', '--segment-w'])
const inputAttribute = (name: string) => !OUTPUT_ATTRS.has(name) && name !== 'title' && !name.startsWith('aria-')

/**
 * 553 cut 3: the ladder (`fitStatusBar`: every form of every segment measured, ~20 forced layouts, ~20 ms a run on a
 * full bar) ran after EVERY text or attribute change in the bar: a count going 10 → 11, a chip's % ticking, a tone. Its
 * answer is a function of the forms' widths and the room, so a change that moves no width cannot change it. Now, in the
 * same frame as before (before paint, so a painted frame is always fitted):
 *   - a change of STRUCTURE (an element added or removed, an input attribute on the footer itself such as a saved
 *     reservation) runs the ladder, as before;
 *   - any other change reads the width of every element of the bar as laid out now (one layout) and runs the ladder
 *     only when one of them differs from the last fit's (a bar with no layout, hidden or in a test DOM, fits as before);
 *   - a change inside a form the bar is not showing (folded away: no width now) is fitted `SETTLE_MS` later, if the
 *     bar's inputs still differ from the last fit's.
 */
export const SETTLE_MS = 10_000

function inputs(footer: HTMLElement): string {
  const parts: string[] = []
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { parts.push(node.textContent ?? ''); return }
    if (!(node instanceof Element) || node.matches(OMIT)) return
    parts.push(node.tagName)
    for (const attr of [...node.attributes].sort((a, b) => a.name.localeCompare(b.name))) {
      if (!inputAttribute(attr.name)) continue
      if (attr.name === 'style') {
        const style = (node as HTMLElement).style
        for (const prop of Array.from(style).filter(p => !OUTPUT_STYLE.has(p)).sort())
          parts.push(prop, style.getPropertyValue(prop), style.getPropertyPriority(prop))
      } else parts.push(attr.name, attr.value)
    }
    for (const child of node.childNodes) visit(child)
    parts.push('/')
  }
  visit(footer)
  return JSON.stringify(parts)
}

/** Every in-flow element's laid-out width and its content's (scrollWidth: the whole of an ellipsised or clipped text),
 *  in document order (one layout, then reads). */
function widthsOf(footer: HTMLElement): number[] {
  const out: number[] = []
  for (const el of footer.querySelectorAll('*')) if (!el.closest(OMIT)) out.push(el.getBoundingClientRect().width, el.scrollWidth)
  return out
}
const sameWidths = (a: number[], b: number[]) => a.length === b.length && a.every((w, i) => Math.abs(w - b[i]) < 0.5)

export function observeStatusBarFit(footer: HTMLElement, fit: (footer: HTMLElement) => unknown, opts: { settleMs?: number } = {}): () => void {
  const settleMs = opts.settleMs ?? SETTLE_MS
  let signature = '', widths: number[] = []
  let frame = 0, structure = false, settle: ReturnType<typeof setTimeout> | 0 = 0
  let disposed = false
  const apply = () => {
    fit(footer)
    signature = inputs(footer); widths = widthsOf(footer)
    if (settle) { clearTimeout(settle); settle = 0 }
  }
  apply()
  const content = new MutationObserver(records => {
    const relevant = records.filter(r => r.type !== 'attributes' || inputAttribute(r.attributeName!))
    if (!relevant.length) return
    if (relevant.some(r => r.type === 'childList' ? [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === Node.ELEMENT_NODE) : r.type === 'attributes' && r.target === footer)) structure = true
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const whole = structure
      structure = false
      if (inputs(footer) === signature) return
      // No layout (a hidden bar, a test DOM): no width can be compared, so fit as before 553.
      if (whole || footer.clientWidth === 0 || !sameWidths(widthsOf(footer), widths)) { apply(); return }
      // Nothing moved. At the widest state every form is on screen, so nothing else can have changed: take the inputs.
      const n = Number(footer.getAttribute('data-fit-n'))
      if (n > 0 && footer.getAttribute('data-fit') === String(n - 1)) { signature = inputs(footer); return }
      // Folded: a form out of sight may have changed. Fit once it settles.
      if (!settle) settle = setTimeout(() => { settle = 0; if (!disposed && inputs(footer) !== signature) apply() }, settleMs)
    })
  })
  content.observe(footer, { childList: true, subtree: true, characterData: true, attributes: true })
  // A resize must fit before paint. Content events in the same frame then see
  // the updated signature and do not repeat the ladder.
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => apply()) : null
  resize?.observe(footer)
  const fonts = () => { if (!disposed) apply() }
  document.fonts?.addEventListener('loadingdone', fonts)
  return () => {
    disposed = true
    content.disconnect(); resize?.disconnect()
    if (frame) cancelAnimationFrame(frame)
    if (settle) clearTimeout(settle)
    document.fonts?.removeEventListener('loadingdone', fonts)
  }
}
