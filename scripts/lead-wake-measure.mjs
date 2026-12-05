#!/usr/bin/env node
// 667: what wakes a lead, and what each wake costs. Streams a Claude transcript (.jsonl) and prints AGGREGATES only:
// user-turn starts ("wakes") per day by class, the tokens of the assistant turns that followed each, and the same day
// replayed through the Secretary rule (an ESTIMATE: a wake the Secretary would have taken is removed with its tokens;
// batched lines that would ride a later note are counted as free, and the Secretary's own Sonnet tokens are not counted).
// Usage: node scripts/lead-wake-measure.mjs <transcript.jsonl> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--shapes]
// Tokens are the API usage rows of the transcript (input + cache read + cache write + output), deduplicated by
// message id; a labelled ESTIMATE of cost, not a bill (cache reads are priced far below fresh input).
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

/**
 * One Workspace message → who it is for once the project has a Secretary (the rule of `lanes/lead-events.ts`
 * `leadAudience`, read back from the line's words). First match wins.
 *  secretary = handed to the Secretary; batched = the lead's, one note per 30 min; lead = the lead's, now.
 */
export const CLASSES = [
  ['lane: escalated / no reviewer / card decided', 'lead', /^\[lanes\][\s\S]*(ESCALATED|reviewer unavailable|assignReviewer|founder decided|none — stage it yourself)/],
  ['lane: FAIL / stalled / nudge', 'batched', /^\[lanes\][\s\S]*(\bFAIL r\d|\bstalled:|nudge:)/],
  ['lane: delivered / passed / staged / shipped / rebase', 'secretary', /^\[lanes\]/],
  ['lane: "my lanes" digest', 'lead', /^\[my lanes\]/],
  ['finished-turn note', 'lead', /^\[finished\]/],
  ['integrator brief (lane bus)', 'lead', /^Lane \S+ PASSED/],
  ['judge card decision', 'lead', /^\[judge\]/],
  ['question / escalation', 'lead', /^\[(question|escalation)\]/],
  ['agent: context update', 'lead', /^\[context update\]/],
  ['agent: automatic reply (a worker\'s final message)', 'lead', /^From .* automatic reply|^(NOT )?DELIVERED\b|^VERDICT\b/],
  ['delivery-watch note', 'lead', /^\[workspace\] (Message|Your context update)/],
  ['disk budget note', 'lead', /^\[Project disk budget\]/],
]
export function classify(text) {
  const t = text.trimStart()
  for (const [name, to, re] of CLASSES) if (re.test(t)) return { name, to }
  return { name: 'other message', to: 'lead' }
}
/** The messages inside one hook-delivered wake (`{"from","body"}` lines between the HW-MESSAGES markers), or null. */
export function hookMessages(text) {
  if (!text.includes('HW-MESSAGES-')) return null
  const out = []
  for (const l of text.split('\n')) { if (!l.startsWith('{"from"')) continue; try { out.push(String(JSON.parse(l).body ?? '')) } catch { /* not a message line */ } }
  return out.length ? out : null
}
/** A wake goes to whoever its most demanding message is for: one `lead` line makes it the lead's. A lane message that
 *  mixes kinds is split by line, as the bus splits it. */
export function wakeAudience(bodies) {
  const rank = { secretary: 0, batched: 1, lead: 2 }
  let to = 'secretary'; const names = []
  for (const body of bodies) {
    const parts = /^\[lanes\] \d+ lane events:/.test(body.trimStart()) ? body.split('\n').slice(1).filter((l) => l.startsWith('- ')).map((l) => `[lanes] ${l.slice(2)}`) : [body]
    for (const part of parts.length ? parts : [body]) { const c = classify(part); names.push(c.name); if (rank[c.to] > rank[to]) to = c.to }
    if (/\n\[my lanes\]/.test(body) && to === 'secretary') { /* the digest rides only a message to the lead: none is sent */ }
  }
  return { to, names }
}
const textOf = (c) => typeof c === 'string' ? c : Array.isArray(c) && c.every((b) => b.type === 'text') ? c.map((b) => b.text).join('\n') : null
const shape = (t) => t.trimStart().slice(0, 48).replace(/[0-9a-f]{6,}/gi, '#').replace(/\d+/g, 'N').replace(/\s+/g, ' ')

export async function measure(file, { from = '0000', to = '9999', shapes = false } = {}) {
  const days = new Map(), seen = new Set(), shapeCount = new Map()
  let current = null
  const day = (d) => { if (!days.has(d)) days.set(d, { wakes: {}, messages: {}, tokens: {}, total: 0, fresh: 0, wakesAfter: 0, totalAfter: 0, freshAfter: 0 }); return days.get(d) }
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line.includes('"timestamp"')) continue
    let row; try { row = JSON.parse(line) } catch { continue }
    const d = String(row.timestamp ?? '').slice(0, 10)
    if (!d || d < from || d > to || row.isSidechain) continue
    if (row.type === 'user' && !row.isMeta) {
      const text = textOf(row.message?.content)
      if (text === null) continue // a tool result continues the turn; it is not a wake
      const bodies = hookMessages(text)
      if (bodies) {
        const w = wakeAudience(bodies)
        current = { name: `workspace message → ${w.to}`, to: w.to, at: Date.parse(row.timestamp) }
        for (const n of w.names) { const m = day(d).messages; m[n] = (m[n] ?? 0) + 1 }
      } else {
        current = /^</.test(text.trimStart()) ? { name: 'harness (task notification, hook, command)', to: 'lead' } : { name: 'typed by the human', to: 'lead' }
      }
      const x = day(d)
      x.wakes[current.name] = (x.wakes[current.name] ?? 0) + 1
      // After: a Secretary wake is gone; a batched one is kept only when 30 min have passed since the last kept one.
      if (current.to === 'batched') { current.kept = x.lastBatch === undefined || current.at - x.lastBatch >= 30 * 60_000; if (current.kept) x.lastBatch = current.at } else current.kept = current.to !== 'secretary'
      if (current.kept) x.wakesAfter++
      if (shapes) { const s = `${current.name} | ${shape(text)}`; shapeCount.set(s, (shapeCount.get(s) ?? 0) + 1) }
    } else if (row.type === 'assistant' && row.message?.usage && current) {
      const id = row.message.id ?? row.uuid
      if (seen.has(id)) continue
      seen.add(id)
      const u = row.message.usage
      const fresh = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0)
      const all = fresh + (u.cache_read_input_tokens ?? 0)
      const x = day(d); x.tokens[current.name] = (x.tokens[current.name] ?? 0) + all; x.total += all; x.fresh += fresh
      if (current.kept) { x.totalAfter += all; x.freshAfter += fresh }
    }
  }
  return { days, shapeCount }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
  const { days, shapeCount } = await measure(args[0], { from: opt('--from'), to: opt('--to'), shapes: args.includes('--shapes') })
  const pct = (a, b) => (b ? `${Math.round(100 * (b - a) / b)} % fewer` : 'n/a')
  for (const [d, x] of [...days].sort()) {
    const wakes = Object.values(x.wakes).reduce((a, b) => a + b, 0)
    console.log(`${d}  BEFORE (measured): ${wakes} lead wakes, ${x.total} tokens, ${x.fresh} of them not cache reads`)
    console.log(`${d}  AFTER (ESTIMATE, same day replayed through the 667 rule): ${x.wakesAfter} wakes (${pct(x.wakesAfter, wakes)}), ${x.totalAfter} tokens (${pct(x.totalAfter, x.total)}), ${x.freshAfter} not cache reads (${pct(x.freshAfter, x.fresh)})`)
    for (const [n, c] of Object.entries(x.wakes).sort((a, b) => b[1] - a[1])) console.log(`    wake: ${n.padEnd(46)} ${String(c).padStart(4)}  ${String(x.tokens[n] ?? 0).padStart(12)} tokens`)
    for (const [n, c] of Object.entries(x.messages).sort((a, b) => b[1] - a[1])) console.log(`    message: ${n.padEnd(52)} ${String(c).padStart(4)}`)
  }
  if (shapeCount.size) for (const [s, c] of [...shapeCount].sort((a, b) => b[1] - a[1]).slice(0, 60)) console.log(`${String(c).padStart(4)}  ${s}`)
}
