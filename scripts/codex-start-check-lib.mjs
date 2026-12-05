// 445: the Codex release check's pure parts (codex-start-check.mjs drives real Codex panes; this reads what it saw).
// Tests: codex-start-check.test.mjs (node --test).
import { request as httpRequest } from 'node:http'

/**
 * s2 (release309 attempt 6): one request to the rig app's API, on its OWN connection (`agent: false`). The check
 * blocks its event loop in synchronous steps (lsof took ~30 s there); Node's pooled keep-alive socket was closed by the
 * app meanwhile (its keepAliveTimeout), unseen, and the next request written on it died at once ("socket hang up")
 * without reaching the app. A fresh connection per request cannot be stale. A GET is retried once when the API gives
 * no answer; any other method never is (a POST may type a message or wake a pane). A transport failure that remains
 * is thrown with `transport: true`, naming the call: the check reports it as a rig error, never as a scenario FAIL.
 */
export async function apiRequest({ port, method, path, body = null, headers = {}, timeout = 90_000 }) {
  const once = () => new Promise((res, rej) => {
    const data = body == null ? null : JSON.stringify(body)
    const r = httpRequest({ hostname: '127.0.0.1', port, path, method, timeout, agent: false, headers }, (s) => {
      let buf = ''
      s.on('data', (c) => { buf += c })
      s.on('end', () => { let json; try { json = JSON.parse(buf) } catch { json = buf } res({ status: s.statusCode, json }) })
      s.on('error', rej)
    })
    r.on('timeout', () => r.destroy(new Error('timeout')))
    r.on('error', rej)
    if (data) r.write(data)
    r.end()
  })
  for (let attempt = 1; ; attempt++) {
    try { return await once() } catch (err) {
      if (method === 'GET' && attempt === 1) continue
      throw Object.assign(new Error(`${method} ${path}: ${err.message} (no answer from the app's API${attempt > 1 ? ', also on a retry' : ''})`), { transport: true, cause: err })
    }
  }
}

/** The rig wrapper's log: `<epoch s>\t<pid>\t<HORMESIS_PANE_ID>\t<cwd>\t<\x1f-joined argv>` per launched codex. */
export function parseArgvLog(text) {
  return String(text).split('\n').filter(Boolean).map((l) => {
    const [at, pid, pane, cwd, argv] = l.split('\t')
    return { at: Number(at) * 1000, pid: Number(pid), pane: pane ?? '', cwd: cwd ?? '', argv: String(argv ?? '').split('\x1f').filter((x, i) => i > 0 || x) }
  })
}

/** A pane's scrollback as text: escapes out, cursor-forward as spaces (how Codex draws spaces), moves as line breaks. */
export function plainScreen(raw) {
  return String(raw)
    .replace(/\x1b\[(\d*)C/g, (_, n) => ' '.repeat(Math.min(Number(n || 1), 200)))
    .replace(/\x1b\[[0-9;]*[Hf]/g, '\n')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1bP[^\x1b]*\x1b\\/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-Za-z]|\x1b[=>78NOMcDEHZ]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
}

/** The fatal lines Codex printed on its way out of a failed start (e.g. its TUI bootstrap error). */
export function bootErrors(text) {
  return [...String(text).matchAll(/Error: [^\r\n]{4,}/g)].map((m) => m[0].trim())
}

/** A rollout answer's words: an event_msg's text as is, a response_item's content array as its output_text. */
function answerText(text) {
  try { const c = JSON.parse(text); if (Array.isArray(c)) return c.map((x) => x?.text ?? '').join('').slice(0, 80) } catch { /* plain text */ }
  return String(text ?? '').slice(0, 80)
}

const relaunchNote = (name, errors) =>(errors.length ? { note: `${name}: Codex failed to start ${errors.length} time(s) and was relaunched` } : {})

/**
 * A woken pane: every launch resumed its own conversation, and its answer names its word. `wakeMessage` (a wake BY a
 * message): that message itself must have been answered, by the app's own delivery and retries; a resend by the check
 * is diagnostic only and never turns the scenario green (review r1).
 * r3 (release308): the answer is read from Codex's own record, `rollouts` ({ id, text }: the session_meta id and the
 * last agent message of each rollout the live codex holds open), never from the screen: Codex streams a reply in
 * frames, and the journal held "• CED" then "AR-445B-BACK2" before the finished line. Only the pane's own
 * conversation counts. `said` (the screen) is diagnostic only.
 */
export function resumeVerdict({ name, firstId, word, suffix, rollouts = [], launches, bootErrors: errors = [], wakeMessage }) {
  const proven = resumeEstablishedFailure({ name, firstId, launches, wakeMessage })
  if (proven) return proven
  if (!launches.length) return { pass: false, why: `${name}: no codex was started by its wake` }
  const own = rollouts.filter((r) => !firstId || r.id === firstId)
  if (!own.some((r) => typeof r.text === 'string' && r.text.includes(`${word}${suffix}`))) {
    const last = own.map((r) => answerText(r.text)).filter(Boolean).at(-1)
    return { pass: false, why: `${name}: never answered after its wake (its conversation did not come back, or the message was lost): ${last ? `its conversation's last answer was "${last}"` : 'no rollout of its conversation was open'}` }
  }
  return { pass: true, ...relaunchNote(name, errors) }
}

/**
 * s2 r2 (Codex review): what a wake's evidence has already PROVEN wrong before its answer is read: its waking message
 * went unanswered (`wakeMessage` is passed only once that wait is over), or a launch was not `codex resume <its own
 * id>`. Null when nothing is proven yet: a run stopped before the answer was read must not turn into a FAIL by absence.
 */
export function resumeEstablishedFailure({ name, firstId, launches = [], wakeMessage }) {
  if (wakeMessage && !wakeMessage.answered) {
    return { pass: false, why: `${name}: the message that woke it was never answered${wakeMessage.resentAnswered ? ' (only a resend by the check was)' : ''}: the app lost it` }
  }
  for (const l of launches) {
    if (l.argv[0] !== 'resume' || !l.argv[1] || l.argv[1].startsWith('-')) return { pass: false, why: `${name}: woke as a fresh codex, not \`codex resume <its id>\`` }
    if (firstId && l.argv[1] !== firstId) return { pass: false, why: `${name}: resumed ${l.argv[1]}, not its own ${firstId}` }
  }
  return null
}

/** Codex is up at its prompt in this (stripped) output: a composer or status line, and NOT still loading. Codex 0.166
 *  draws its composer arrow while it still reads "loading" (release332 build 1); a "loading" after the last status line
 *  ("context left", "esc to interrupt") means it is not up yet (Codex review of 62a0c845). */
export function codexReady(text) {
  const t = (text ?? '').slice(-3000)
  if (!/context left|esc to interrupt|›|Ask Codex|\? for shortcuts|send/i.test(t)) return false
  const lower = t.toLowerCase()
  const loading = lower.lastIndexOf('loading')
  if (loading < 0) return true
  return Math.max(lower.lastIndexOf('context left'), lower.lastIndexOf('esc to interrupt')) > loading
}

/** A first start in a subfolder of a trusted folder must have shown "Open restricted" (the rig, as the human, answered it). */
export function restrictedVerdict({ name, answered }) {
  if (answered > 0) return { pass: true }
  return { pass: false, why: `${name}: a Codex start in a subfolder of a trusted folder never showed "Open restricted" (577's wall did not apply)` }
}

/** A freshly spawned pane: its first brief was taken and answered, and its conversation was recorded. */
export function freshVerdict({ name, answered, codexSessionId, bootErrors: errors = [] }) {
  if (!answered) return { pass: false, why: `${name}: its first brief was never answered${errors.length ? ` (Codex: ${errors[0]})` : ''}` }
  if (!codexSessionId) return { pass: false, why: `${name}: answered but no conversation id was recorded for the pane` }
  return { pass: true, ...relaunchNote(name, errors) }
}

export function checkVerdict(results) {
  return {
    pass: results.every((r) => r.pass),
    failures: results.filter((r) => !r.pass).map((r) => r.why),
    notes: results.filter((r) => r.note).map((r) => r.note),
  }
}

/**
 * s2 r2 (Codex review): the exit code of a run that stopped on an error. A scenario FAIL already recorded was measured
 * and stands (1), whatever stopped the run after it; the error is context. A rig error with no FAIL recorded means
 * nothing conclusive was measured (2: "could not run"). Any other error is a FAIL (1).
 */
export function stoppedExitCode({ rigError, results }) {
  if (results.some((r) => !r.pass)) return 1
  return rigError ? 2 : 1
}

// ── 643 (641c): a message to a WORKING Codex pane is typed when the turn ends, with no click ────────────────────────

const rolloutRows = (lines) => lines.map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
const recordAt = (e) => { const t = Date.parse(e?.timestamp ?? ''); return Number.isFinite(t) ? t : null }

/** The turns of a Codex rollout, in order: `event_msg` task_started → task_complete (or turn_aborted), by turn_id, else
 *  in sequence (the shapes agent-last-message.ts reads). `endedAt` null = still running. */
export function codexTurns(lines) {
  const turns = []
  for (const e of rolloutRows(lines)) {
    const p = e.payload ?? {}
    if (e.type !== 'event_msg') continue
    const id = typeof p.turn_id === 'string' ? p.turn_id : null
    if (p.type === 'task_started') turns.push({ turnId: id, startedAt: recordAt(e), endedAt: null })
    else if (p.type === 'task_complete' || p.type === 'turn_aborted') {
      const t = (id ? turns.find((x) => x.turnId === id && x.endedAt == null) : null) ?? turns.find((x) => x.endedAt == null)
      if (t) { t.endedAt = recordAt(e); if (p.type === 'turn_aborted') t.aborted = true }
    }
  }
  return turns
}

const blocksText = (content, types) => (Array.isArray(content) ? content : []).filter((b) => types.includes(b?.type) && typeof b.text === 'string').map((b) => b.text).join('\n')

/** The user prompts of a Codex rollout that carry `needle` (agent-receipt.ts codexPromptsFromRolloutLine's two shapes:
 *  a `response_item` message of role user, and an `item_completed` UserMessage). Codex may write one prompt in both, so
 *  the number of prompts is the larger of the two counts; `prompts` are the response_items (else the others). */
export function codexPromptsWith(lines, needle) {
  const items = [], completed = []
  for (const e of rolloutRows(lines)) {
    const p = e.payload ?? {}
    if (e.type === 'response_item' && p.type === 'message' && p.role === 'user') {
      const text = blocksText(p.content, ['input_text', 'text'])
      if (text.includes(needle)) items.push({ at: recordAt(e), text })
    } else if (e.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage') {
      const text = blocksText(p.item.content, ['text', 'input_text'])
      if (text.includes(needle)) completed.push({ at: recordAt(e), text })
    }
  }
  return { count: Math.max(items.length, completed.length), prompts: items.length ? items : completed }
}

/** How long after the turn's end the message may take to be typed. */
export const TURN_END_WINDOW_MS = 120_000
/** draft-inbox.ts CODEX_WORKING_HOLD: a turn the human (not Workspace) started; its answer must promise `turn-end` (641c). */
const WORKING_HOLD = /^the agent is working/

/**
 * 643 (641c, LIST: "a Codex pane is typed at turn end with no click"). `f` from the check's turnEndDelivery: the message
 * sent while the busy turn ran (`sent`, the API's answer), that turn (`busy`), the prompts that carry its token, and for
 * the draft case the human's text (`draftText`), whether nothing was typed while it stood (`heldWhileDraft`) and whether
 * it was ever submitted. The check never clicks Deliver now.
 * - clean: held at the send, typed exactly once after the turn ended, within TURN_END_WINDOW_MS. Held for a turn the human
 *   started (the working hold), the answer must promise `turn-end`; held behind Workspace's own brief (the serial fence),
 *   an answer that does not is a note (run 14:19Z: it promised only `click`, and typed it 0.5 s after the turn ended).
 * - draft (the brief: "no typing into a composer with text"): nothing typed while the text stood, the draft never sent,
 *   and anything typed later never carries it. Whether it went once the rig cleared its draft is a note.
 */
export function turnEndVerdict(f) {
  const n = f.name
  if (f.precondition) return { pass: false, why: `${n}: not exercised: ${f.precondition}` }
  if (!f.busy?.endedAt) return { pass: false, why: `${n}: its busy turn never ended` }
  if (!f.midTurnAtSend) return { pass: false, why: `${n}: not exercised: its turn had ended before the message was sent` }
  if (f.sent?.status !== 202 || !f.sent.parked) return { pass: false, why: `${n}: the message to the working Codex pane was not held (${f.sent?.status} ${f.sent?.reason ?? ''}): typed into a running turn` }
  const deliverOn = f.sent.deliverOn ?? []
  const p = f.prompts?.[0]
  if (f.promptCount > 1) return { pass: false, why: `${n}: typed ${f.promptCount} times, not once` }
  if (p?.at != null && p.at < f.busy.endedAt) return { pass: false, why: `${n}: typed before its turn ended` }
  if (f.draftText) {
    if (f.heldWhileDraft !== true) return { pass: false, why: `${n}: typed while the human's text stood in the composer` }
    if (f.draftSubmitted) return { pass: false, why: `${n}: the human's draft was submitted` }
    if (p && p.text.includes(f.draftText)) return { pass: false, why: `${n}: typed onto the human's text` }
    return p ? { pass: true } : { pass: true, note: `${n}: not typed within ${TURN_END_WINDOW_MS / 1000} s after the rig cleared its draft (deliverOn ${JSON.stringify(deliverOn)}, reason "${f.sent.reason}")` }
  }
  if (WORKING_HOLD.test(f.sent.reason ?? '') && !deliverOn.includes('turn-end')) return { pass: false, why: `${n}: held for the running turn, but the answer did not promise its end (deliverOn ${JSON.stringify(deliverOn)})` }
  if (!f.promptCount) return { pass: false, why: `${n}: never typed after the turn ended (nothing was clicked: it must go by itself)` }
  const afterMs = p.at != null ? p.at - f.busy.endedAt : null
  if (afterMs != null && afterMs > TURN_END_WINDOW_MS) return { pass: false, why: `${n}: typed ${Math.round(afterMs / 1000)} s after the turn ended (> ${TURN_END_WINDOW_MS / 1000} s)` }
  const promised = deliverOn.includes('turn-end') ? {} : { note: `${n}: typed ${afterMs != null ? `${(afterMs / 1000).toFixed(1)} s ` : ''}after the turn ended with no click, but the API's answer promised only ${JSON.stringify(deliverOn)} for "${f.sent.reason}"` }
  return { pass: true, afterMs, ...promised }
}
