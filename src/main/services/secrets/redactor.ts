/**
 * 306: every stored secret value, replaced by `[secret:NAME]` wherever HW writes or returns text.
 *
 * A LEAF module (no imports): the logger, toast, the scrollback journal and the API server all call it, and
 * none of them may pull the secrets store (or Electron) in through it.
 *
 * Forms matched, per value: raw; JSON-string-escaped (an API body is JSON, so a value with a quote or a
 * backslash appears escaped there); URL-encoded; base64 (with and without padding). Any other transform
 * (`rev`, hex, splitting) is NOT caught — DESIGN.md's threat model says so plainly.
 *
 * r2 (F7): no regular expression. One combined pattern over long values exceeded V8's regex size limit and its
 * SyntaxError carried the whole value. Matching is plain substring search, so it works for every accepted value and
 * store size, and nothing here builds an error that contains a value. If redaction itself fails, the text is
 * withheld, never returned raw (fail closed). 587 r3: every occurrence of every form is found in the ORIGINAL text,
 * the covered stretches are merged, and the text is rewritten once (`coverOf`), so one replacement can never break
 * another's match; a stream carries the coverage of its held-back tail.
 *
 * r4 (F4, PM ruling): the boot state ('none' | 'pending' | 'failed') only says whether the store has unlocked
 * SUCCESSFULLY. It changes no text: while locked the secrets feature is off (no value can be injected), and the
 * only thing held back is the scrollback journal of panes that used a secret before (`journalWithheld`).
 *
 * Values stay here for the life of the process, revoked ones included: output produced before a revoke can
 * still be on its way out.
 */

const names = new Map<string, string>() // form → name
let forms: string[] = [] // longest first
let longest = 0
type Boot = 'none' | 'pending' | 'failed'
let boot: Boot = 'none'
let bootWait: Promise<void> | null = null

export const REDACTION_WITHHELD = '[output withheld: secret redaction failed]'
const PLACEHOLDER = (name: string) => `[secret:${name}]`

function formsOf(value: string): string[] {
  const out = new Set<string>([value])
  out.add(JSON.stringify(value).slice(1, -1))
  try { out.add(encodeURIComponent(value)) } catch { /* lone surrogate: other forms only */ }
  const b64 = Buffer.from(value, 'utf8').toString('base64')
  out.add(b64)
  out.add(b64.replace(/=+$/, ''))
  // A form shorter than the raw minimum would over-match ordinary text.
  return [...out].filter((f) => f.length >= 8)
}

/** Register (or re-register after a rotate) a value under its name. */
export function addSecretForRedaction(name: string, value: string): void {
  addSecretsForRedaction(name, [value])
}

/** 587: several pieces of one secret (a file's lines) under one name, sorted once. */
export function addSecretsForRedaction(name: string, values: readonly string[]): void {
  for (const value of values) for (const f of formsOf(value)) names.set(f, name)
  forms = [...names.keys()].sort((a, b) => b.length - a.length)
  longest = forms[0]?.length ?? 0
}

/** True when any sink must run through `redactSecrets`: a value is known. */
export function hasSecretsToRedact(): boolean {
  return forms.length > 0
}

/** Length of the longest form a value can take: a stream must hold back one less than this to catch a value
 *  split across two chunks. 0 when nothing is stored. */
export function longestSecretForm(): number {
  return longest
}

/**
 * r2 (F3): the length of the longest suffix of `text` that is the BEGINNING of some stored form (a proper prefix).
 * A stream (the scrollback journal) holds that suffix back until the next chunk shows whether it completes a value,
 * so a value split across two PTY chunks is redacted whole. 0 when nothing could be continuing.
 */
export function partialSecretSuffix(text: string): number {
  if (!forms.length || !text) return 0
  let best = 0
  for (const f of forms) {
    const from = Math.max(0, text.length - (f.length - 1))
    for (let i = text.indexOf(f[0], from); i !== -1 && text.length - i > best; i = text.indexOf(f[0], i + 1)) {
      if (f.startsWith(text.slice(i))) { best = text.length - i; break }
    }
  }
  return best
}

/** A stretch of text some stored form covers: [start, end) and the name it shows as. */
type Cover = { start: number; end: number; name: string }

/**
 * 587 r3 (Codex r2): EVERY occurrence of every form in the ORIGINAL text, overlapping ones too, merged where they
 * overlap. Before r3 the forms were replaced one after another, so a form that recurs at another offset (periodic
 * content, a file taught as tiles) could be replaced first and break the match of the next one, leaving its characters
 * visible. Merging first means a character any form covers is always covered. Adjacent stretches stay apart (two
 * values side by side still read as two names); a merged stretch shows the name of the occurrence that starts it
 * (the longest, at a tie). Sorted by start.
 */
function coverOf(text: string, carried: readonly Cover[] = []): Cover[] {
  const all: Cover[] = [...carried]
  for (const f of forms) {
    let i = text.indexOf(f)
    if (i === -1) continue
    const name = names.get(f) ?? 'unknown'
    // One form's own overlapping run (aaaa… against aaa) is merged as it is found: memory grows with stretches, not hits.
    let start = i
    let end = i + f.length
    for (i = text.indexOf(f, i + 1); i !== -1; i = text.indexOf(f, i + 1)) {
      if (i < end) { end = i + f.length; continue }
      all.push({ start, end, name })
      start = i
      end = i + f.length
    }
    all.push({ start, end, name })
  }
  all.sort((a, b) => a.start - b.start || b.end - a.end)
  const out: Cover[] = []
  for (const c of all) {
    const last = out[out.length - 1]
    if (last && c.start < last.end) { if (c.end > last.end) last.end = c.end } else out.push({ ...c })
  }
  return out
}

/** `text[from, to)` with each covered stretch (clipped to the range) shown as its name. */
function render(text: string, cover: readonly Cover[], from = 0, to = text.length): string {
  let out = ''
  let at = from
  for (const c of cover) {
    const s = Math.max(c.start, from)
    const e = Math.min(c.end, to)
    if (e <= s) continue
    out += text.slice(at, s) + PLACEHOLDER(c.name)
    at = e
  }
  return out + text.slice(at, to)
}

/** `text` with every known value replaced by its name. Fast path when nothing is stored. Never throws. */
export function redactSecrets(text: string): string {
  if (!text || !forms.length) return text
  try {
    const cover = coverOf(text)
    return cover.length ? render(text, cover) : text
  } catch {
    return REDACTION_WITHHELD
  }
}

/** How many stretches `redactSecrets` would replace (for an exec result's `redacted` count). */
export function countSecrets(text: string): number {
  if (!forms.length || !text) return 0
  return coverOf(text).length
}

/** A plain data value with every string in it redacted; the SAME reference back when nothing matched
 *  (callers compare by identity to skip work). Depth-capped; cycles are left alone. */
export function redactDeep<T>(value: T, depth = 0): T {
  if (!hasSecretsToRedact()) return value
  if (typeof value === 'string') return redactSecrets(value) as T
  if (!value || typeof value !== 'object' || depth > 8) return value
  if (Array.isArray(value)) {
    let changed = false
    const out = value.map((v) => { const r = redactDeep(v, depth + 1); if (r !== v) changed = true; return r })
    return (changed ? out : value) as T
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return value
  let out: Record<string, unknown> | null = null
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const r = redactDeep(v, depth + 1)
    if (r !== v) { out ??= { ...(value as Record<string, unknown>) }; out[k] = r }
  }
  return (out ?? value) as T
}

/** electron-log hook body: every argument of a log call, redacted (Errors by message and stack). */
export function redactLogData(data: unknown[]): unknown[] {
  if (!hasSecretsToRedact()) return data
  return data.map((d) => {
    if (typeof d === 'string') return redactSecrets(d)
    if (d instanceof Error) {
      const message = redactSecrets(d.message)
      const stack = d.stack ? redactSecrets(d.stack) : d.stack
      if (message === d.message && stack === d.stack) return d
      const copy = new Error(message)
      copy.stack = stack
      return copy
    }
    if (d && typeof d === 'object') {
      let text: string | undefined
      try { text = JSON.stringify(d) } catch { return d }
      if (text === undefined) return d
      const out = redactSecrets(text)
      return out !== text ? out : d
    }
    return d
  })
}

/** Boot (F4): the store holds values the redactor has not loaded yet. Blocked until `ready` FULFILS; a rejection
 *  leaves it blocked ('failed') for the session, until `markRedactionReady` (the store is healthy again). */
export function setRedactionPending(ready: Promise<unknown>): void {
  boot = 'pending'
  const p: Promise<void> = ready.then(
    () => { if (bootWait === p && boot === 'pending') boot = 'none' },
    () => { if (bootWait === p) boot = 'failed' },
  )
  bootWait = p
}

/** The unlock failed, or left a stored value undecryptable: stay blocked. */
export function markRedactionFailed(): void {
  boot = 'failed'
  bootWait = null
}

/** Every stored value is known again (e.g. the undecryptable ones were revoked). */
export function markRedactionReady(): void {
  boot = 'none'
  bootWait = null
}

export function redactionPending(): boolean {
  return boot === 'pending'
}

/** r4 (b): panes that used a secret in an earlier session. While the store is not unlocked, their journals are
 *  neither released nor replayed: the only place an old value could come back from. Set at boot from the store's
 *  plain metadata (no keychain needed). */
let usedPanes = new Set<string>()
export function setSecretUsingPanes(panes: Iterable<string>): void {
  usedPanes = new Set(panes)
}
/** Is this pane's scrollback held back right now? */
export function journalWithheld(paneId: string): boolean {
  return boot !== 'none' && usedPanes.has(paneId)
}

/** Pending or failed: the store has not unlocked successfully. */
export function redactionBlocked(): boolean {
  return boot !== 'none'
}

/** True only once the unlock has SUCCEEDED (at once when nothing is blocked); false on failure or timeout. */
export async function whenRedactionReady(timeoutMs: number): Promise<boolean> {
  if (boot === 'none') return true
  if (boot === 'failed' || !bootWait) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((r) => { timer = setTimeout(r, timeoutMs) })
  try { await Promise.race([bootWait, timeout]) } finally { if (timer) clearTimeout(timer) }
  return (boot as Boot) === 'none' // re-read after the await: the unlock may have settled
}

/**
 * r3 (F7): redaction for a byte stream cut into chunks (a child's stdout, the Railway CLI's output). `push` returns
 * the text that is safe to keep: redacted, minus a withheld tail that could still become a value with the next
 * chunk (the longest suffix that starts a stored form). Truncate
 * only what `push`/`end` returned: it is already redacted, so a cut can never leave a value's prefix.
 * `end` drops a tail that is still a possible value prefix (fail closed).
 */
export class StreamRedactor {
  /** Raw text held back: it could still start a value with the next chunk. */
  private tail = ''
  /** 587 r3: stretches of `tail` that an occurrence already complete before the cut covers. They stay covered next
   *  time, even if the value the tail seemed to start never completes (a periodic text could otherwise leak there). */
  private tailCover: Cover[] = []
  /** Occurrences of stored forms replaced so far (a stretch counts once, when its end is let out). */
  redacted = 0
  /** True if `end` dropped a tail that could have been the start of a value. */
  droppedTail = false

  push(chunk: string): string {
    const text = this.tail + chunk
    const carried = this.tailCover
    this.tail = ''
    this.tailCover = []
    if (!text || !hasSecretsToRedact()) return text
    try {
      const cover = coverOf(text, carried)
      // Hold back the longest RAW suffix that could start a stored form; what is let out is redacted in full.
      const cut = text.length - partialSecretSuffix(text)
      for (const c of cover) {
        if (c.end <= cut) this.redacted++
        else if (c.start < cut) this.tailCover.push({ start: 0, end: c.end - cut, name: c.name })
        else this.tailCover.push({ start: c.start - cut, end: c.end - cut, name: c.name })
      }
      this.tail = text.slice(cut)
      return render(text, cover, 0, cut)
    } catch {
      return REDACTION_WITHHELD
    }
  }

  end(): string {
    const text = this.tail
    const carried = this.tailCover
    this.tail = ''
    this.tailCover = []
    if (!text) return ''
    try {
      const cover = coverOf(text, carried)
      const keep = partialSecretSuffix(text)
      if (keep) this.droppedTail = true
      const cut = text.length - keep
      for (const c of cover) if (c.start < cut) this.redacted++
      return render(text, cover, 0, cut)
    } catch {
      return REDACTION_WITHHELD
    }
  }
}

export function resetRedactorForTest(): void {
  names.clear()
  forms = []
  longest = 0
  boot = 'none'
  bootWait = null
  usedPanes = new Set()
}
