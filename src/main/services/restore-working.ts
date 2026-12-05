/**
 * 265 — which agents that were mid-work at quit restore LIVE, after the
 * human-priority few. Pure: tab-store gives it the restore candidates and the
 * persisted evidence; it returns who starts live, who is kept asleep (never
 * archived) and why.
 *
 * Evidence, strongest first (PM order, 265 r2; all of it persisted, nothing live exists yet):
 *   working   — the previous launch's stamp saw the agent `working`
 *   turn-cut  — the previous launch's stamp saw a graph node or a tool call mid-flight
 *   graph     — the pane owns a `running` node of an unfinished graph run
 *   delegated — an open delegation/review under DELEGATION_WINDOW_MS old, from a lead that is itself restored,
 *               whose delegate's last turn is not a delivery, a verdict, a toast or a question (`lastTurnIsDone`)
 * The journal's write time is NOT evidence here: the quit flush rewrites every
 * live pane's journal in the same minute (19:01 boot, 30 Sep: 55 of 55).
 */

export type WorkingReason = 'turn-cut' | 'working' | 'graph' | 'delegated'
const ORDER: Record<WorkingReason, number> = { working: 0, 'turn-cut': 1, graph: 2, delegated: 3 }

/** A restart never starts more mid-work agents than this at once, whatever the budget: the startup
 *  scheduler paces them two at a time, and a longer queue only delays the human's own clicks. */
export const RESTORE_WORKING_MAX = 12

export interface WorkingCandidate {
  paneId: string
  /** Tab's last human interaction; newer first inside one reason. */
  lastInteractionAt: number
}

export interface WorkingEvidence {
  workingAtQuit?: ReadonlySet<string>
  turnCut?: ReadonlySet<string>
  graphRunning?: ReadonlySet<string>
  delegatedBy?: ReadonlyMap<string, readonly string[]>
  /** 265 r3/r4: delegates whose done-check could not run — the whole check timed out, or THIS delegate's transcript
   *  was unreadable (F1) — mapped to why. They stay asleep and out of the archive, never live: a slow or failed read
   *  must not cost the protection. */
  uncheckedDelegates?: ReadonlyMap<string, string>
  /** Leads that restore (selected live, or kept asleep because the human used them recently). */
  restoredLeads: ReadonlySet<string>
}

export interface WorkingPlan {
  live: Array<{ paneId: string; reason: WorkingReason }>
  /** Mid-work, but past the slots: restored asleep (never archived), one click from running. */
  held: Array<{ paneId: string; reason: WorkingReason; why: string }>
}

export function reasonFor(paneId: string, ev: WorkingEvidence): WorkingReason | null {
  if (ev.workingAtQuit?.has(paneId)) return 'working'
  if (ev.turnCut?.has(paneId)) return 'turn-cut'
  if (ev.graphRunning?.has(paneId)) return 'graph'
  if ((ev.delegatedBy?.get(paneId) ?? []).some(src => src !== paneId && ev.restoredLeads.has(src))) return 'delegated'
  return null
}

/**
 * @param slots live starts left in the budget after the human-priority selection.
 */
export const DELEGATION_UNCHECKED = 'delegation unchecked (timeout)'
export const DELEGATION_UNREADABLE = 'delegation unchecked (transcript unreadable)'

export function planRestoreWorking(candidates: readonly WorkingCandidate[], ev: WorkingEvidence, slots: number): WorkingPlan {
  const all = candidates.flatMap(c => {
    const reason = reasonFor(c.paneId, ev)
    return reason ? [{ ...c, reason }] : []
  }).sort((a, b) => ORDER[a.reason] - ORDER[b.reason] || b.lastInteractionAt - a.lastInteractionAt || a.paneId.localeCompare(b.paneId))
  // Unchecked delegations never take a live slot: asleep, protected, listed with why.
  const isUnchecked = (f: { paneId: string; reason: WorkingReason }) => f.reason === 'delegated' && !!ev.uncheckedDelegates?.has(f.paneId)
  const unchecked = all.filter(isUnchecked)
  const found = all.filter(f => !isUnchecked(f))
  const room = Math.max(0, Math.min(slots, RESTORE_WORKING_MAX))
  return {
    live: found.slice(0, room).map(({ paneId, reason }) => ({ paneId, reason })),
    held: [
      ...found.slice(room).map(({ paneId, reason }) => ({
        paneId, reason,
        why: slots <= room ? `live-agent budget full (${slots} slot${slots === 1 ? '' : 's'} after the human-priority agents)` : `restart start cap ${RESTORE_WORKING_MAX}`,
      })),
      ...unchecked.map(({ paneId, reason }) => ({ paneId, reason, why: ev.uncheckedDelegates?.get(paneId) ?? DELEGATION_UNCHECKED })),
    ],
  }
}

// ── Is the delegate done? (265 r2) ─────────────────────────────────────────

/** A final report, affirmative and anchored at the start of a line (r4 F4: "Not DELIVERED yet" is not one):
 *  the lane protocol's `DELIVERED…`, or a verdict line (`Verdict: PASS`, a bare `PASS`/`FAIL`/`APPROVED`/`REJECT`).
 *  Markdown emphasis/heading/bullet marks before it are allowed; any other word before it is not. */
const MARKS = String.raw`^[ \t]*(?:[#>*_-]+[ \t]*)*`
const DELIVERY = new RegExp(`${MARKS}DELIVERED\\b`, 'm')
const VERDICT = new RegExp(`${MARKS}(?:[Vv]erdict[ \t]*[:\\-—–][ \t]*(?:[*_]+[ \t]*)*)?(?:PASS|FAIL|APPROVED?|REJECT(?:ED)?)\\b`, 'm')
const TOAST_TOOL = /workspace[_.]toast\b/

interface TurnItem { role: 'user' | 'assistant'; text?: string; tool?: string }

/** One transcript line (Claude JSONL or Codex rollout) → the items that matter for "who spoke last, and how". */
function itemsOf(line: string): TurnItem[] {
  let r: any
  try { r = JSON.parse(line) } catch { return [] }
  if (!r || typeof r !== 'object') return []
  // Claude: {type:'user'|'assistant', message:{content: string | blocks}}
  if ((r.type === 'user' || r.type === 'assistant') && r.message) {
    const c = r.message.content
    if (typeof c === 'string') return [{ role: r.type, text: c }]
    if (!Array.isArray(c)) return []
    return c.flatMap((b: any): TurnItem[] => {
      if (b?.type === 'text' && typeof b.text === 'string') return [{ role: r.type, text: b.text }]
      if (b?.type === 'tool_use' && typeof b.name === 'string') return [{ role: 'assistant', tool: b.name }]
      return [] // tool_result: part of the agent's own turn, not a new prompt
    })
  }
  // Codex: {type:'response_item', payload:{type:'message', role, content:[{text}]} | {type:'function_call'|'custom_tool_call', name}}
  const p = r.type === 'response_item' ? r.payload : null
  if (p?.type === 'message' && (p.role === 'user' || p.role === 'assistant') && Array.isArray(p.content)) {
    const text = p.content.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join('\n')
    // Codex injects environment/instructions as user messages; they are not a prompt.
    if (p.role === 'user' && /^\s*<(?:environment_context|user_instructions|permissions)/.test(text)) return []
    return [{ role: p.role, text }]
  }
  if ((p?.type === 'function_call' || p?.type === 'custom_tool_call') && typeof p.name === 'string') return [{ role: 'assistant', tool: p.name }]
  return []
}

/**
 * The delegate's last turn (everything after the last prompt) was a finished hand-back: a delivery or verdict,
 * a toast sent, or a question left for someone. Such a delegate is not mid-work even if its delegation is open.
 * No turn at all → not done (nothing says it finished).
 */
export function lastTurnIsDone(lines: readonly string[]): boolean {
  const items = lines.flatMap(itemsOf)
  let start = items.length
  while (start > 0 && items[start - 1].role !== 'user') start--
  const turn = items.slice(start)
  if (!turn.length) return false
  if (turn.some(i => i.tool && TOAST_TOOL.test(i.tool))) return true
  const lastText = [...turn].reverse().find(i => i.text?.trim())?.text?.trim()
  // A turn whose last item is a tool call was cut mid-flight: not done, whatever it said earlier.
  if (turn[turn.length - 1].tool) return false
  if (!lastText) return false
  return DELIVERY.test(lastText) || VERDICT.test(lastText) || lastText.endsWith('?')
}

export interface DelegationCheck {
  /** Delegate not done: the delegation is evidence. */
  kept: Map<string, string[]>
  /** r4 F1: this delegate's transcript could not be read (null or a throw): not evidence it is done, so it stays
   *  protected — asleep, never archived, never live. */
  unchecked: Map<string, string[]>
  /** Delegate's last turn was a finished hand-back: the delegation is not evidence. */
  done: string[]
}

/** Split delegations by what each delegate's recent transcript shows. `tail` returns its lines, or null/throws when unreadable. */
export async function filterOpenDelegations(
  delegatedBy: ReadonlyMap<string, readonly string[]>,
  tail: (paneId: string) => Promise<readonly string[] | null>,
): Promise<DelegationCheck> {
  const out: DelegationCheck = { kept: new Map(), unchecked: new Map(), done: [] }
  await Promise.all([...delegatedBy].map(async ([paneId, sources]) => {
    let lines: readonly string[] | null = null
    try { lines = await tail(paneId) } catch { lines = null }
    if (!lines) out.unchecked.set(paneId, [...sources])
    else if (lastTurnIsDone(lines)) out.done.push(paneId)
    else out.kept.set(paneId, [...sources])
  }))
  return out
}

/** The boot's bound on the delegate transcript check (index.ts, before restore). */
export const DELEGATION_CHECK_MS = 400

/**
 * 265 r3: the restore-signal patch for delegations. Checked in time → only the open ones. Not in time (or the check
 * threw) → `delegationUnchecked`: every delegation keeps its delegate asleep and out of the archive, not live.
 */
export async function delegationEvidence(
  delegatedBy: ReadonlyMap<string, readonly string[]>,
  check: (d: ReadonlyMap<string, readonly string[]>) => Promise<DelegationCheck>,
  timeoutMs = DELEGATION_CHECK_MS,
): Promise<{ patch: { delegatedBy: Map<string, string[]>; uncheckedDelegates: Map<string, string> }; mark: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const open = await Promise.race([
    check(delegatedBy).catch(() => null),
    new Promise<null>((r) => { timer = setTimeout(() => r(null), timeoutMs); timer.unref?.() }),
  ])
  if (timer) clearTimeout(timer)
  if (!open) {
    return {
      patch: { delegatedBy: new Map([...delegatedBy].map(([k, v]) => [k, [...v]])), uncheckedDelegates: new Map([...delegatedBy.keys()].map(k => [k, DELEGATION_UNCHECKED])) },
      mark: `restore delegations: ${delegatedBy.size} ${DELEGATION_UNCHECKED}: kept asleep, not archived, not live`,
    }
  }
  return {
    patch: { delegatedBy: new Map([...open.kept, ...open.unchecked]), uncheckedDelegates: new Map([...open.unchecked.keys()].map(k => [k, DELEGATION_UNREADABLE])) },
    mark: `restore delegations: ${open.kept.size} open, ${open.done.length} delegate done, ${open.unchecked.size} ${DELEGATION_UNREADABLE}: kept asleep, not archived, not live`,
  }
}
