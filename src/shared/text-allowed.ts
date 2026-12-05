/** The fail-closed text rule of 417 (Work rows), in shared code since 429: main applies the same rule to the line it
 *  sends a lead about a finished turn. Moved from `renderer/views/home/work-row-words.ts` unchanged; its cases are
 *  pinned by the `work-row-*.417.test.*` files there. */
/** A plain http(s) URL with no userinfo, query or fragment: allowed in a row's words (its segments still face the
 *  length and key rules). */
const PLAIN_URL = /\bhttps?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~%!$&'()*+,;-]*)*(?=$|[\s.,;:!)])/g
/** r8: anything with a scheme, to the next space; and what a WHOLE plain URL is (sentence punctuation after it apart). */
const ANY_URL = /[a-z][a-z0-9+.-]*:\/\/\S*/gi
const WHOLE_PLAIN_URL = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~%!$&'()*+,;-]*)*$/
/** A word that names a secret outright: anything after it is taken for the secret. */
const CREDENTIAL_WORD = /\b(?:password|passwd|pass[ -]?phrase|passcode|pwd|pw|secret|bearer)s?\b/gi
/** A word that is a credential's name only sometimes ("session restore", "key bindings", "pass it on"): it blocks
 *  only before something value-like. */
const MAYBE_CREDENTIAL_WORD = /\b(?:pass|token|key|api[_ -]?key|apikey|auth|cookie|session|credentials?|private)s?\b/gi
const valueLike = (rest: string): boolean => {
  if (/^\s*[:="'“”‘’`]/.test(rest)) return true
  const token = rest.match(/^\s*(\S+)/)?.[1] ?? ''
  return /\d/.test(token) || (token.length >= 12 && /[a-z]/.test(token) && /[A-Z]/.test(token))
}
/** Two plain words joined by one slash ("PASS/FAIL", "and/or", "3/4"): the only slash that is not a path. */
const WORD_SLASH_WORD = /^[("'“‘]*[A-Za-z0-9]+\/[A-Za-z0-9]+[)"'”’.,;:!?]*$/
const KEY_PREFIX = /(?<![A-Za-z0-9])(?:sk|pk|rk)[-_]|sk[-_]ant|ghp_|gho_|ghu_|ghs_|ghr_|github_pat|glpat-|xox[abprs]-|AKIA[0-9A-Z]|AIza[0-9A-Za-z]|eyJ[A-Za-z0-9]/
/**
 * 417 r4 (PM ruling: FAIL CLOSED). May text taken from a brief or a report be shown as a row's title or outcome? Only
 * when nothing in it could be a path, a credential or a key: no "/" (outside a plain URL), "\", "~", "file:", drive
 * letter or "=" (r7: one slash between two plain words is not a path: "PASS/FAIL", "3/4"); no URL with userinfo, query
 * or fragment, nor any other scheme; no word that names a secret followed by anything ("password sunshine"), and (r7)
 * no word that may name one followed by something value-like ("token: x", "key = y", "PASS hunter2", "token abc123";
 * "session restore" and "key bindings" pass); no run of 20+ characters
 * without a space (a plain URL's segments count); no known key prefix. A file NAME passes. When this says no, the row
 * shows what it showed before 417, and nothing from the brief.
 */
export function textAllowed(text: string | undefined): boolean {
  if (!text) return false
  // r6: "@" inside a word is an address (an email, a user at a host): refused whatever its length.
  if (KEY_PREFIX.test(text) || /[\\~=]|\S@\S|\bfile:|\b[A-Za-z]:[\\/]/i.test(text)) return false
  // r8: each URL is judged as a whole token, never by a plain prefix of it: userinfo, a query ("?" with or without
  // "="), a fragment or another scheme anywhere in the token refuses the whole text.
  for (const m of text.matchAll(ANY_URL)) if (!WHOLE_PLAIN_URL.test(m[0].replace(/[.,;:!)]+$/, ''))) return false
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(text.replace(PLAIN_URL, ''))) return false
  const words = text.replace(PLAIN_URL, url => url.replace(/[/:.]+/g, ' '))
  if (/\S{20,}/.test(words) || words.split(/\s+/).some(w => w.includes('/') && !WORD_SLASH_WORD.test(w))) return false
  for (const m of text.matchAll(CREDENTIAL_WORD)) {
    if (/^\s*["'“”‘’`]?\s*[:=]?\s*["'“”‘’`]?\s*[^\s.!?]/.test(text.slice(m.index! + m[0].length))) return false
  }
  for (const m of text.matchAll(MAYBE_CREDENTIAL_WORD)) if (valueLike(text.slice(m.index! + m[0].length))) return false
  return true
}
