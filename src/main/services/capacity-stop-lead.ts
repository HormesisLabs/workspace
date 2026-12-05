/**
 * 640 (founder, 14 Nov): an agent stopped at its usage limit or a sign-in prompt holds no live slot any more
 * (`ptyManager.capacityStopOf`), and its lead is told ONCE per stop what happened and what it can do: move it to an
 * account with room, or archive it with its waiting messages kept. Before, the lead learnt nothing; only the founder had
 * the account notice (555), and the pane sat for hours to a day holding a slot.
 *
 * Pure here (the words, who is due); `limit-stop-host.ts` reads the fleet and sends through the draft-safe inbox.
 */

export type CapacityStopKind = 'usage' | 'model' | 'login'

export interface StoppedPaneFacts {
  paneId: string
  name: string
  kind: CapacityStopKind
  /** The account it is stopped on, in the founder's words (its label), when known. */
  account: string | null
  /** The provider's own line ("You've hit your weekly limit · resets Nov 17 at 9pm (Europe/Bucharest)"), when read. */
  text: string | null
  /** Messages waiting in its inbox. */
  pending: number
}

/** One line, no `@`, no control characters (it is typed into a composer). */
function flat(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const one = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/@/g, '(at)').replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

export function capacityStopNote(p: StoppedPaneFacts): string {
  const on = p.account ? ` on ${flat(p.account, 60)}` : ''
  const said = p.text ? ` ("${flat(p.text, 140)}")` : ''
  const what = p.kind === 'login' ? `stopped at a sign-in prompt${on}${said}` : `stopped at its ${p.kind === 'model' ? 'model' : 'usage'} limit${on}${said}`
  const waiting = p.pending > 0 ? ` Its ${p.pending} waiting message${p.pending === 1 ? '' : 's'} stay queued and go when it resumes.` : ''
  const id = flat(p.paneId, 64)
  const move = `workspace.agents.switchAccount({ paneId: '${id}', account: '<an account with room>' })`
  const archive = `workspace.agents.archive({ paneIds: ['${id}'], keepUndelivered: true, dryRun: false })`
  const remedy = p.kind === 'login'
    ? `Signing in is the human's; to go on without it, move it to a signed-in account: ${move}.`
    : `Move it to an account with room (workspace.accounts.capacity shows room): ${move}.`
  return `${flat(p.name, 80)} ${what} and no longer holds a live slot.${waiting} ${remedy} Or, if its work is done, archive it: ${archive}. Told once for this stop.`
}

/**
 * Who is due a notice: each pane once per stop (`at`). A pane no longer stopped is forgotten, so its next stop is told
 * again. In memory: after a restart a pane still stopped is told once more, which is the cheaper error.
 */
export class CapacityStopTeller {
  private told = new Map<string, number>()

  due(stopped: ReadonlyArray<{ paneId: string; at: number }>): string[] {
    const now = new Map(stopped.map((s) => [s.paneId, s.at]))
    for (const id of [...this.told.keys()]) if (!now.has(id)) this.told.delete(id)
    const out: string[] = []
    for (const [paneId, at] of now) {
      if (this.told.get(paneId) === at) continue
      out.push(paneId)
    }
    return out
  }

  /** Recorded only once the notice was handed to the inbox (sent or parked), so a failed send is tried on the next pass. */
  noteTold(paneId: string, at: number): void {
    this.told.set(paneId, at)
  }
}
