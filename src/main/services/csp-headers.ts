/**
 * Which Content-Security-Policy a response leaves the app with (packaged
 * build; dev skips the hook for HMR). The app policy is appended to every
 * response EXCEPT a `hw-surface://` document, which carries its own strict
 * policy as a header from the protocol handler — that policy must not be
 * overwritten by the looser app one (which allows 'self' scripts, hw-file:
 * images, and the loopback API), and it must not be dropped either.
 * Pure, so the packaged behaviour is testable without Electron.
 */
export const SURFACE_SCHEME = 'hw-surface:'

/** Chromium's own pages. The built-in PDF viewer is a `chrome-extension://`
 *  page that loads its code from `chrome://resources`; given the app policy
 *  (`script-src 'self'`) every one of those scripts was blocked and PDFs
 *  previewed blank in packaged builds (12 Oct 2026). They keep their own.
 *  Only the viewer's extension origin: any other extension gets the app policy. */
const PDF_VIEWER_ID = 'mhjfbmdgcfjbbpaeojofohoefgiehjai'
const CHROMIUM_INTERNAL = new RegExp(`^(chrome:|devtools:|chrome-extension://${PDF_VIEWER_ID}/)`)

export function cspHeadersFor(url: string, responseHeaders: Record<string, string | string[]> | undefined, appCsp: string): Record<string, string | string[]> {
  const headers = { ...(responseHeaders ?? {}) }
  if (CHROMIUM_INTERNAL.test(url)) return headers
  if (url.startsWith(`${SURFACE_SCHEME}//`)) {
    // Keep the protocol's own policy under the canonical header name; never
    // let an unexpectedly missing one fall open to "no policy".
    const own = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-security-policy')?.[1]
    for (const k of Object.keys(headers)) if (k.toLowerCase() === 'content-security-policy') delete headers[k]
    headers['Content-Security-Policy'] = own ?? ["default-src 'none'"]
    return headers
  }
  headers['Content-Security-Policy'] = [appCsp]
  return headers
}
