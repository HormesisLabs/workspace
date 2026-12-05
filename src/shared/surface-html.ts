/**
 * The HTML document a surface is served as, over `hw-surface://` (see
 * main/services/hw-surface-protocol.ts). Built here so main (which serves it
 * with the CSP as a RESPONSE HEADER — the one that binds) and tests share it.
 *
 * Assembly is fixed: doctype, head with the CSP meta as the first element,
 * the palette, the data script, then the agent's markup inside <body>. The
 * agent's bytes are never scanned or spliced, so `<!-- <head> -->` or a
 * `<head>` inside a script string cannot move the policy. A full document
 * from the agent nests inside ours; browsers tolerate that, and the header
 * CSP governs regardless.
 */

/** No network of any kind (`default-src 'none'` covers connect/fetch/ws and
 *  frames), inline styles and scripts allowed so a template can render its
 *  data, fonts only as data: URIs, images as data: URIs or the surface's own
 *  snapshotted assets (374: `hw-surface://surface/<id>/<v>/asset/<n>`, served
 *  from userData only — never a live path). */
export const SURFACE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: hw-surface:; font-src data:; frame-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; navigate-to 'none'"

/** An asset response (an image the surface's HTML references): inert if navigated to (`sandbox`), no scripts. */
export const SURFACE_ASSET_CSP = "default-src 'none'; img-src data: hw-surface:; style-src 'unsafe-inline'; sandbox"

/** The iframe sandbox: scripts yes, same-origin NO — the document is an opaque
 *  origin with no access to the workspace page, its storage or Electron
 *  (contextIsolation stays on and there is no preload in the frame). */
export const SURFACE_IFRAME_SANDBOX = 'allow-scripts'

/** `mark` is the Workspace accent (gold) highlight (P-V4); an agent's own css, appended after, can restyle it. */
const PALETTE = `:root{color-scheme:light dark}body{margin:0;padding:12px;font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:transparent}img{max-width:100%}mark{background:rgb(212 165 116 / .38);color:inherit;padding:0 .15em;border-radius:3px;box-shadow:inset 0 -2px 0 rgb(212 165 116)}`

/** 374: "click an image to open it at full size". A link to one of the surface's own image assets opens that image
 *  in an overlay inside the frame (click or Esc closes it), instead of navigating the sandboxed frame away from the
 *  surface with no way back. Ours, not the agent's: it runs before the agent's markup and only reads hrefs. */
const LIGHTBOX = `(function(){var A='hw-surface://surface/';function close(){var o=document.getElementById('hw-lightbox');if(o)o.remove()}document.addEventListener('click',function(e){var t=e.target;var a=t&&t.closest?t.closest('a[href]'):null;if(!a)return;var h=a.getAttribute('href')||'';if(h.indexOf(A)!==0||h.indexOf('/asset/')<0)return;e.preventDefault();close();var o=document.createElement('div');o.id='hw-lightbox';o.setAttribute('role','dialog');o.setAttribute('aria-label','Full size image');o.style.cssText='position:fixed;inset:0;z-index:2147483647;background:rgb(0 0 0 / .82);display:flex;align-items:center;justify-content:center;cursor:zoom-out;overflow:auto';var i=document.createElement('img');i.src=h;i.alt=(a.textContent||'').trim();i.style.cssText='max-width:96vw;max-height:96vh;object-fit:contain;background:#fff';o.appendChild(i);o.addEventListener('click',close);document.body.appendChild(o)},true);document.addEventListener('keydown',function(e){if(e.key==='Escape')close()})})();`

export function surfaceHtmlDocument(html: string, data: unknown, css?: string | null): string {
  const dataJson = JSON.stringify(data ?? null).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  return [
    '<!doctype html><html><head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${SURFACE_CSP}">`,
    `<style>${PALETTE}${(css ?? '').replace(/<\/style/gi, '<\\/style')}</style>`,
    `<script>window.SURFACE=${dataJson};${LIGHTBOX}</script>`,
    '</head><body>',
    html,
    '</body></html>',
  ].join('')
}

/** `hw-surface://surface/<id>/<version>` — the scheme is STANDARD, so a fixed
 *  host (`surface`) carries the path. */
export function surfaceUrl(id: string, version: number): string {
  return `hw-surface://surface/${encodeURIComponent(id)}/${version}`
}

/** One snapshotted asset of a surface version (374): `hw-surface://surface/<id>/<version>/asset/<index>`. */
export function surfaceAssetUrl(id: string, version: number, index: number): string {
  return `${surfaceUrl(id, version)}/asset/${index}`
}

/** The document (`asset` absent) or one of its assets. Anything else under the path is refused, so a relative
 *  reference the snapshot did not take can never be served as the document again. */
export function parseSurfaceUrl(url: string): { id: string; version: number; asset?: number } | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'hw-surface:' || u.hostname !== 'surface') return null
    const [, id, v, kind, n, ...rest] = u.pathname.split('/')
    const version = Number(v)
    if (!id || !Number.isInteger(version) || version < 1) return null
    if (kind === undefined) return { id: decodeURIComponent(id), version }
    const asset = Number(n)
    if (kind !== 'asset' || rest.length || !/^\d+$/.test(n ?? '') || !Number.isSafeInteger(asset)) return null
    return { id: decodeURIComponent(id), version, asset }
  } catch {
    return null
  }
}

// ── local assets of an HTML surface (374) ───────────────────────────────────
/** `src` / `href` / `poster` attribute values, quoted or not. Group 1 = the prefix up to the value. */
const REF_ATTR = /(\s(?:src|href|poster)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi
const decodeEntities = (s: string) => s.replace(/&(amp|quot|apos|#39|lt|gt);/g, (_m, e: string) => ({ amp: '&', quot: '"', apos: "'", '#39': "'", lt: '<', gt: '>' } as Record<string, string>)[e])

/** A reference to a LOCAL file, as the HTML spells it after entity decoding: a relative path, an absolute path or a
 *  `file:` URL. Null for anything else (a URL with another scheme, `//host`, a fragment, empty). */
export function localAssetRef(raw: string): string | null {
  const v = decodeEntities(raw).trim()
  if (!v || v.startsWith('#') || v.startsWith('//')) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^file:/i.test(v)) return null
  return v
}

/** Every distinct local reference in `html`, in order of appearance. */
export function collectAssetRefs(html: string): string[] {
  const out = new Set<string>()
  for (const m of html.matchAll(REF_ATTR)) {
    const ref = localAssetRef(m[2] ?? m[3] ?? m[4] ?? '')
    if (ref) out.add(ref)
  }
  return [...out]
}

/** Point every reference that has a snapshot at its asset URL; every other byte is left as the agent wrote it. */
export function rewriteAssetRefs(html: string, urlFor: (ref: string) => string | null): string {
  return html.replace(REF_ATTR, (whole, prefix: string, dq?: string, sq?: string, bare?: string) => {
    const raw = dq ?? sq ?? bare ?? ''
    const ref = localAssetRef(raw)
    const url = ref ? urlFor(ref) : null
    return url ? `${prefix}"${url}"` : whole
  })
}
