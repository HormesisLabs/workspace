/**
 * 357 Part 5 (founder on card v2: the Working dot's glow "cut … to the left"): a glow or a soft shadow is paint outside its
 * element's box, and any ancestor that clips (overflow other than visible; an inner <svg> clips by default) cuts it in a hard
 * line. Run `GLOW_ROOM` in a Chromium page: for every element whose computed `filter` has a drop-shadow, or whose
 * `box-shadow` has an outer blur, it grows the element's box by the shadow's reach (offset + spread + 1.5 × blur: three
 * standard deviations, past which the shadow has no visible ink) and lists every side a clipping ancestor cuts by more than
 * half a px, counting that ancestor's `overflow-clip-margin`. It stops at `stop` (a selector: the viewport that is meant to
 * clip, e.g. the map surface). Pixel proof for the card dot lives in needs-you-one-hand.357; this is the sweep.
 */
export const GLOW_ROOM = `(stop) => {
  const px = s => parseFloat(s) || 0
  const shadows = s => { const out = []; let d = 0, cur = ''; for (const ch of s + ',') { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && d === 0) { out.push(cur.trim()); cur = '' } else cur += ch } return out.filter(Boolean) }
  const reach = (x, y, blur, spread) => { const r = spread + 1.5 * blur; return { l: r - x, r: r + x, t: r - y, b: r + y } }
  const reachOf = cs => {
    const all = []
    for (const m of cs.filter.matchAll(/drop-shadow\\((.*?\\))?([^()]*)\\)/g)) { const n = (m[2] || '').match(/-?[\\d.]+px/g) || []; all.push(reach(px(n[0]), px(n[1]), px(n[2]), 0)) }
    if (cs.boxShadow && cs.boxShadow !== 'none') for (const sh of shadows(cs.boxShadow)) { if (/\\binset\\b/.test(sh)) continue; const n = sh.replace(/rgba?\\([^)]*\\)/, '').match(/-?[\\d.]+px/g) || []; if (px(n[2]) <= 0) continue; all.push(reach(px(n[0]), px(n[1]), px(n[2]), px(n[3]))) }
    if (!all.length) return null
    return { l: Math.max(...all.map(a => a.l)), r: Math.max(...all.map(a => a.r)), t: Math.max(...all.map(a => a.t)), b: Math.max(...all.map(a => a.b)) }
  }
  const name = e => e.tagName.toLowerCase() + ((e.getAttribute('class') || '').trim() ? '.' + e.getAttribute('class').trim().split(/\\s+/).slice(0, 2).join('.') : '')
  const cuts = [], seen = []
  for (const e of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden') continue
    const g = reachOf(cs); if (!g) continue
    const b = e.getBoundingClientRect(); if (!b.width || !b.height) continue
    const want = { l: b.left - g.l, r: b.right + g.r, t: b.top - g.t, b: b.bottom + g.b }
    seen.push(name(e))
    for (let a = e.parentElement; a && a !== document.body && !(stop && a.matches(stop)); a = a.parentElement) {
      const ac = getComputedStyle(a); if (ac.overflowX === 'visible' && ac.overflowY === 'visible') continue
      const ab = a.getBoundingClientRect(), m = (ac.overflowX === 'clip' || ac.overflowY === 'clip') ? px(ac.overflowClipMargin) : 0
      const box = { l: ab.left + px(ac.borderLeftWidth) - (ac.overflowX === 'clip' ? m : 0), r: ab.right - px(ac.borderRightWidth) + (ac.overflowX === 'clip' ? m : 0), t: ab.top + px(ac.borderTopWidth) - (ac.overflowY === 'clip' ? m : 0), b: ab.bottom - px(ac.borderBottomWidth) + (ac.overflowY === 'clip' ? m : 0) }
      const over = { left: box.l - want.l, right: want.r - box.r, top: box.t - want.t, bottom: want.b - box.b }
      for (const [side, v] of Object.entries(over)) if (v > .5) cuts.push(name(e) + ' cut on its ' + side + ' by ' + name(a) + ' (' + v.toFixed(1) + ' px)')
    }
  }
  return { cuts: [...new Set(cuts)], seen: [...new Set(seen)] }
}`
