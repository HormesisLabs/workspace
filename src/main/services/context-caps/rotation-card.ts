import { fmt } from './model'
import { personOf, ROTATION_CARD_MS, type RotationCardInput } from './host'

/**
 * 234 · what the rotation card says (live.ts posts it). The founder's card read "Default Claude (previous account): rotate
 * 1 agent over the context threshold?" with picks AND Approve/Reject beside them, and options that didn't say what happens.
 * Now: the subject is the agent and its numbers in one line, the options say what happens, the card is pick-only, and the
 * account is named in the footer by the email signed in there.
 */
export const ROTATE = 'Rotate: hand-off note → fresh session, same name/role'
export const LEAVE = 'Leave: keep context'

/** An account as the human knows it: the email signed in there. Without one, the profile's name minus the "(previous
 *  account)" suffix Workspace gave a profile it created for a re-signed account (login-events-host) — a suffix that is
 *  stale the moment that account is signed in there. */
export function accountDisplay(label: string, email: string | null): string {
  return email?.trim() || label.replace(/\s*\(previous account\)\s*$/, '').trim() || label
}

const namesOf = (names: string[]) => names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

export function rotationCard(input: RotationCardInput, email: string | null): {
  title: string; question: string; text: string; agentName: string
  choices: { approve: false; reject: false; pick: [string, string]; defaultPick: string }
} {
  const who = accountDisplay(input.account.label, email)
  const names = input.agents.map((a) => personOf(a.name))
  const perTurn = (n: number | null) => `~${n !== null ? fmt(n) : '?'}/turn`
  const one = input.agents.length === 1 ? input.agents[0] : null
  const question = one
    ? [`${names[0]} is over its context cap: ${perTurn(one.contextPerTurn)}`, ...(one.compactions ? [`compacted ${one.compactions}×`] : []), 'rotate with its hand-off note?'].join(' · ')
    : `${namesOf(names)} are over their context caps: rotate them with their hand-off notes?`
  const lines = input.agents.map((a) => `- **${personOf(a.name)}** · ${perTurn(a.contextPerTurn)} · ${a.why}${a.compactions ? ` · ${a.compactions} compaction${a.compactions === 1 ? '' : 's'} did not bring it under` : ''}${a.dies.length ? `\n  stops with the pane: ${a.dies.join('; ')}` : ''}`)
  const text = [
    `**${who}** is at **${input.level}**, and ${one ? 'this agent is' : 'these agents are'} over the context threshold at a boundary (idle, no open work). Rotate live is off, so nothing happens without you.`,
    '',
    ...lines,
    '',
    `- **Rotate**: ${one ? 'it writes its' : 'each writes its'} hand-off note; a fresh session with the same name and role picks it up; messages to the old pane go to the new one.`,
    `- **Leave** (default, applies in ${Math.round(ROTATION_CARD_MS / 3600_000)} h): ${one ? 'it keeps its' : 'they keep their'} context; you are not asked about ${one ? 'it' : 'them'} again.`,
  ].join('\n')
  return {
    title: question,
    question,
    text,
    agentName: `Workspace · context caps · ${who}`,
    choices: { approve: false, reject: false, pick: [ROTATE, LEAVE], defaultPick: LEAVE },
  }
}
