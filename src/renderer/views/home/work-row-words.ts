/**
 * 417 (founder, 11 Oct: "work sometimes doesn't provide real info about what the work was"): what a Work row SAYS.
 * Pure: no React, no stores. Three questions, each answered from text the row's record already holds:
 *
 * - WHAT was asked (`handoffWhat`): the brief's own words, after its sender's prefix ("From the agent:", "PM Roboshop:")
 *   and a courtesy sentence; with the lane and its round in front when the brief names a lane folder. Never the sender's
 *   name alone, never a path (a file's NAME at most, and only a plain one), never a token-shaped string.
 * - WHAT a graph step is (`nodeWhat`): its graph and its step, in plain words. A graph node has no label.
 * - HOW it ended (`outcomeOf`): the report's DELIVERED / VERDICT line, else its first sentence.
 * - WHO did a graph step whose pane is gone (`identityName`): the name in the identity line Workspace wrote.
 *
 * Every string returned here is WHOLE (the row clamps it, `fitWords` cuts it at a word; the tooltip shows all of it) and
 * SANITISED (`safeRowText`): the title promotes brief text the folder title never showed. WorkPanel applies
 * `safeRowText` again to every string it draws, whatever the source (PM ruling, r3).
 *
 * `workTaskTitle` (home-work-model.ts) is unchanged: the map's task rows and its lane matching still read it.
 */
import { answerLine } from './wait-closes'
import { textAllowed } from '../../../shared/text-allowed'

const HIDDEN = '[hidden]'
/** Key-shaped strings by their well-known prefixes. Conservative on purpose: a title may lose a word, never show a key. */
const KEYED = /sk[-_]ant[-_][A-Za-z0-9_-]{8,}|(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat)[-_][A-Za-z0-9_-]{8,}|xox[abprs]-[A-Za-z0-9-]{8,}|(?<![A-Za-z0-9])(?:(?:sk|pk|rk)[-_](?:(?:ant|live|test|proj|or)[-_])?[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)*)|\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi
/** "password: hunter2", "api_key=abc", "token = xyz": the value after a credential word and a colon or equals sign. */
const NAMED_VALUE = /\b((?:pass(?:word|wd|phrase)?|pwd|secret|token|key|api[-_ ]?key|apikey|access[-_ ]?key|auth|bearer|cookie|session|credentials?|private)s?["'“”‘’`]?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|“[^”\n]*”|‘[^’\n]*’|`[^`\n]*`|[^\s,;]+)/gi
const kind = (c: string) => (/[0-9]/.test(c) ? 'd' : /[a-z]/.test(c) ? 'l' : /[A-Z]/.test(c) ? 'u' : '')
/** A long run that reads like noise, not words: 32+ hex, or 24+ characters mixing digits and letters again and again
 *  ("417-work-row-says-what-the-work-was" is words: one switch). */
function noisy(run: string): boolean {
  if (/^[0-9a-f]{32,}$/i.test(run)) return true
  let switches = 0, last = ''
  for (const c of run) { const k = kind(c); if (k && last && k !== last) switches++; if (k) last = k }
  return (run.match(/[0-9]/g)?.length ?? 0) >= 3 && switches >= 6
}
/** Token-shaped text is replaced by "[hidden]". By SHAPE only (the secrets store's own redaction knows registered
 *  values): it cannot know an arbitrary secret that looks like a word. */
function maskSecrets(text: string): string {
  return text.replace(KEYED, HIDDEN).replace(NAMED_VALUE, `$1${HIDDEN}`).replace(/[A-Za-z0-9_+=-]{24,}/g, run => (noisy(run) ? HIDDEN : run))
}

const ROLE = /^(?:PM|Lead|Agent|Reviewer)$/
const NAME_WORDS = /^(?:[A-Z][\p{L}\p{N}.'’-]*\s+){0,3}[A-Z][\p{L}\p{N}.'’-]*$/u
/** The brief minus who speaks: "From the agent: …", the receipt's own sender or recipient ("PM Roboshop: …" from the pane
 *  "PM Roboshop Claude"), or a name that is plainly a person or a role ("the agent:", "Hormesis Workspace PM:"). An ordinary
 *  label ("Build Status:", "Test Plan:", "Fix:") is the brief's own words and stays. */
function withoutSender(line: string, names: readonly (string | undefined)[]): string {
  const from = line.match(/^From\s+[A-Z][^:\n]{0,40}:\s+/)
  if (from) return line.slice(from[0].length)
  const m = line.match(/^([^:\n]{2,48}?)\s*:\s+/)
  if (!m) return line
  const who = m[1].trim(), w = who.toLowerCase(), parts = who.split(/\s+/)
  const known = names.some(n => { const full = (n ?? '').trim().toLowerCase(); return w.length >= 3 && !!full && (full === w || full.startsWith(`${w} `)) })
  const shaped = NAME_WORDS.test(who) && (ROLE.test(parts[0]) && parts.length > 1 || ROLE.test(parts[parts.length - 1]) && parts.length > 1 || /^[A-Z]\.$/.test(parts[parts.length - 1]))
  return known || shaped ? line.slice(m[0].length) : line
}
const FOLDER = /\btmp\/next\d+\/(\d+[a-z0-9]*)-([a-z0-9][a-z0-9-]*[a-z0-9])(?:\/(r\d+[a-z]?)(?=\/))?/gi
const URL_TOKEN = /\bhttps?:\/\/[^\s<>"'`)\]⟦⟧]*[^\s<>"'`)\]⟦⟧.,;:!?]/gi
/** A URL keeps its meaning and loses what it must not show: "user:password@", the query and the fragment. */
const safeUrl = (url: string) => url.replace(/^(https?:\/\/)[^/\s]*@/i, '$1').replace(/[?#].*$/, '')
const lastPart = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? ''
/** A path is shown by its file's NAME, and only a plain one: a name with an extension, not a dot-file, not a key or
 *  credential by name or by shape. Anything else is dropped: never a folder, never the tail of a path. */
function fileName(path: string): string {
  const name = lastPart(path)
  if (!/^[A-Za-z0-9_-][\w.-]{0,60}\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(name)) return ''
  if (/secret|token|passw|credential|private|key|\.pem$|\.p12$|\.env\b|id_[rd]sa|id_ed25519/i.test(name)) return ''
  return maskSecrets(name) === name ? name : ''
}
const QUOTES = String.raw`"'` + '`“”‘’'
/** Any run without spaces that has a slash in it; `isPath` says whether it is a path or a word ("and/or", "3/4"). */
const SLASHED = new RegExp(String.raw`(?<![\w:/.~@-])[^\s${QUOTES}<>()\[\]{},;!?|:⟦⟧/]*\/[^\s${QUOTES}<>()\[\]{},;!?|:⟦⟧]*`, 'g')
/** A whole quoted path, spaces and all: "<home>/Client A/review.txt". */
const QUOTED = new RegExp(String.raw`[${QUOTES}]([^${QUOTES}\n]*\/[^${QUOTES}\n]*)[${QUOTES}]`, 'g')
/** "C:\Users\Example\notes.txt", "\\server\share\x.txt". */
const WINDOWS = new RegExp(String.raw`(?<![A-Za-z0-9])(?:[A-Za-z]:|\\)\\[^\s${QUOTES}<>|,;]+`, 'g')
/** A quoted path of either kind, spaces and all. */
const QUOTED_ANY = new RegExp(String.raw`[${QUOTES}]([^${QUOTES}\n]*[\\/][^${QUOTES}\n]*)[${QUOTES}]`, 'g')
/** "file:///…", "file:C:\…": a file URL is a path. */
const FILE_URL = new RegExp(String.raw`\bfile:[^\s${QUOTES}<>]*`, 'gi')
/** Absolute, home or dot-relative; or two folders deep; or one folder and a file name ("docs/review.md"). Words with a
 *  slash ("and/or", "PASS/FAIL", "3/4", "2026/10/11") are not paths. */
function isPath(token: string): boolean {
  if (/^[\d/.-]+$/.test(token)) return false
  return /^(?:~|\.{1,2})?\//.test(token) || token.split('/').length >= 3 || /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(token)
}
const slashes = (s: string) => s.replace(/\\/g, '/')
function pathsToNames(text: string): string {
  return text.replace(QUOTED_ANY, (whole, inner: string) => (/\\/.test(inner) || isPath(inner.trim()) ? fileName(slashes(inner.trim())) : whole))
    .replace(FILE_URL, token => fileName(slashes(token.replace(/^file:\/*/i, '/')).replace(/\.+$/, '')))
    .replace(WINDOWS, token => fileName(slashes(token).replace(/\.+$/, '')))
    // Whatever still carries a backslash is a path piece: its name or nothing.
    .replace(/[^\s]*\\[^\s]*/g, token => fileName(slashes(token).replace(/[.,;:!?)]+$/, '')))
    .replace(QUOTED, (whole, inner: string) => (isPath(inner.trim()) ? fileName(inner.trim()) : whole))
    .replace(SLASHED, token => { const dots = token.match(/\.+$/)?.[0] ?? '', path = dots ? token.slice(0, -dots.length) : token; return isPath(path) ? `${fileName(path)}${dots}` : token })
}
/** 417 r6: the title of a row whose own (pre-417) title fails the allow test. That title is brief text too when the
 *  brief names no lane folder, so it is not drawn: the row says only what kind of thing it is. */
export const HIDDEN_TITLE = { delivery: 'Hand-off', other: 'Task' } as const
export function rowTitle(what: string | undefined, task: string | undefined, source?: string): string {
  if (rowTextAllowed(what)) return what!
  return rowTextAllowed(task) ? safeRowText(task) : source === 'delivery' ? HIDDEN_TITLE.delivery : HIDDEN_TITLE.other
}

/** 417's allow test (`shared/text-allowed.ts`, shared with main since 429). */
export const rowTextAllowed = textAllowed

/**
 * THE sanitiser (PM ruling, 417 r3): every string the Work panel draws for a row goes through this, at the panel's edge,
 * whatever its source (brief, graph step, question, close record, fallback). URLs lose credentials and query; any path,
 * absolute or relative, quoted or not, becomes its plain file NAME or nothing; token-shaped text becomes "[hidden]".
 * Idempotent. Costs accepted for RC3: route-like text ("/api/views") is dropped, UUIDs and long hex read "[hidden]".
 */
export function safeRowText(text: string | undefined): string {
  if (!text) return ''
  const urls: string[] = []
  const held = text.replace(URL_TOKEN, u => `⟦${urls.push(safeUrl(u)) - 1}⟧`)
  return maskSecrets(pathsToNames(held).replace(/⟦(\d+)⟧/g, (_, i) => urls[+i] ?? ''))
    .replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,;:.!?)])/g, '$1').replace(/\(\s*\)/g, '').replace(/[ \t]+$/gm, '').trim()
}
const sentenceCase = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The brief's first line that is not its "You are <name>." identity line, whole. */
function firstLine(text: string): string {
  const lines = text.replace(/```[\s\S]*?```/g, ' ').split('\n').map(l => l.trim()).filter(Boolean)
  return (lines.length > 1 && /^you are\b.{1,60}$/i.test(lines[0]) ? lines[1] : lines[0]) ?? ''
}

/** What a hand-off asked, for the Work list (417 r5, PM FINAL RULING). The SOURCE is one sentence of the brief's first
 *  line, raw: the sentence about the lane the brief points at, else the first one that is not thanks for the last job.
 *  `rowTextAllowed` judges that raw sentence BEFORE anything is stripped or cleaned; if it fails, there is no 417 title
 *  (the row keeps its pre-417 one). Only a sentence that passes is then trimmed: its sender's prefix (`names` are the
 *  receipt's sender and recipient) and the lane's own name go, the lane and its round go in front. Nothing is redacted. */
export function handoffWhat(text: string | undefined, names: readonly (string | undefined)[] = []): string | undefined {
  const line = firstLine(text ?? '')
  if (!line) return undefined
  const sentences = line.split(/(?<=[a-z0-9)]|[A-Z]{2})[.!?]\s+/).map(s => s.trim()).filter(Boolean)
  const thanks = (s: string) => /\b(?:thank you|thanks)[.!]?$/i.test(s)
  const folders = [...(text ?? '').matchAll(FOLDER)].map(m => ({ lane: m[1], round: m[3] }))
  const mentions = (s: string, lane: string) => new RegExp(String.raw`\b${esc(lane)}\b`, 'i').test(s)
  const candidates = sentences.filter(s => !thanks(withoutSender(s, names)))
  const folder = folders.find(f => candidates.some(s => mentions(s, f.lane)))
  const source = (folder && candidates.find(s => mentions(s, folder.lane))) || candidates[0]
  if (!source || !rowTextAllowed(source)) return undefined
  let words = withoutSender(source, names).replace(/[.!?]+$/, '')
  if (folder) {
    const key = String.raw`${esc(folder.lane)}(?:\s+r\d+[a-z]?)?\b`
    words = words.replace(new RegExp(String.raw`^(?:lane\s+)?${key}\s*(?:is\s+|are\s+|[:·—–-]\s*)?`, 'i'), '')
      .replace(new RegExp(String.raw`(?:\s+(?:in|for|on|of))?,?\s*\blane\s+${key}`, 'gi'), '').replace(new RegExp(String.raw`,?\s*\b${key}`, 'gi'), '')
  }
  words = words.replace(/\s+([,;:)])/g, '$1').replace(/\(\s*\)/g, '').replace(/[\s,;:]+$/, '').replace(/\s{2,}/g, ' ').trim()
  if (words.split(/\s+/).filter(Boolean).length < 3) return undefined
  const round = folder && (folder.round ?? line.match(new RegExp(String.raw`\b${esc(folder.lane)}\s+(r\d+[a-z]?)\b`, 'i'))?.[1])
  return folder ? `${folder.lane}${round ? ` ${round}` : ''} · ${sentenceCase(words)}` : sentenceCase(words)
}

const plain = (id: string) => id.replace(/[-_]+/g, ' ').trim()
/** A graph step: "Prod queue watch · check". Its id is its only short name (a node has no label). */
export function nodeWhat(graph: string | undefined, nodeId: string): string {
  const g = plain(graph ?? '')
  return g ? `${sentenceCase(g)} · ${plain(nodeId)}` : sentenceCase(plain(nodeId))
}

/** 417 r5 (PM FINAL RULING): the outcome line says ONE fixed word, from the completion line's keyword only. Nothing after
 *  the keyword is ever drawn. */
export const OUTCOME = { delivered: 'Delivered', done: 'Done', passed: 'Passed', failed: 'Failed', notDelivered: 'Not delivered' } as const
export const PANE_CLOSED_WORD = 'Pane closed, no result recorded'
export const REPORTED_WORD = 'Reported, not marked done'
/** Every word an outcome line may show; WorkPanel draws nothing else. */
export const OUTCOME_WORDS: ReadonlySet<string> = new Set([...Object.values(OUTCOME), PANE_CLOSED_WORD, REPORTED_WORD])
/** How it ended, from the worker's final message or a close's recorded evidence ("turn: DONE: …"): its last DELIVERED /
 *  NOT DELIVERED / VERDICT / DONE line, as a fixed word. A verdict that is neither a pass nor a fail, or no such line:
 *  undefined (no outcome line). */
export function outcomeOf(report: string | null | undefined): string | undefined {
  const lines = (report ?? '').replace(/```[\s\S]*?```/g, ' ').split('\n').map(l => l.trim().replace(/^(?:turn|toast|message):\s*/i, '')).filter(Boolean)
  for (const l of [...lines].reverse()) {
    if (/^(?:[-*>\s]|#{1,6}\s)*[*_`]*DONE\b[*_`]*\s*:/.test(l)) return OUTCOME.done
    const a = answerLine(l)
    if (a && a.kind !== 'ack') {
      if (a.kind === 'not-delivered') return OUTCOME.notDelivered
      if (a.kind !== 'verdict') return OUTCOME.delivered
      const word = l.match(/\bVERDICT\b[^A-Za-z]*([A-Za-z]+)/i)?.[1]?.toUpperCase()
      return word && /^(?:PASS|PASSED|ACCEPT|ACCEPTED|APPROVE|APPROVED)$/.test(word) ? OUTCOME.passed
        : word && /^(?:FAIL|FAILED|REJECT|REJECTED)$/.test(word) ? OUTCOME.failed : undefined
    }
  }
  return undefined
}

/** "You are the agent — Agent.\n\n…" → "the agent — Agent": the name Workspace gave the pane, from the prompt it wrote. */
export function identityName(prompt: string | undefined): string | undefined {
  const m = (prompt ?? '').trimStart().split('\n')[0]?.trim().match(/^You are\s+(.{1,60}?)\.$/)
  return m && !/[,:;]/.test(m[1]) ? m[1].trim() : undefined
}

/** The longest run of whole words that `fits` (the row's two lines), with a marked "…"; the text itself when it fits.
 *  One word that does not fit stays (the row lets a single over-long word break). Self-contained: tests run it in a page. */
export function fitWords(text: string, fits: (shown: string) => boolean): string {
  if (fits(text)) return text
  const words = text.split(/\s+/)
  const cut = (n: number) => `${words.slice(0, n).join(' ').replace(/[\s,;:·—–(-]+$/, '')}…`
  let lo = 1, hi = Math.max(1, words.length - 1)
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(cut(mid))) lo = mid; else hi = mid - 1 }
  return cut(lo)
}
