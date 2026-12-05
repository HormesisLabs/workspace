import type { JudgeAccountTile } from '../../../shared/judge'
import { AccountIcon, AccountMoveIcon } from '../shared/Icons'
import { HomeIcon } from '../icons/HomeIcon'

/**
 * The login card's media (BRIEF incident item 5): two accounts as the human
 * knows them — email or label, plan, how much of the week is left as a gauge
 * with its reset day, how many agents run there, "signed in just now" on the
 * new one — and between them the one-line fact. No hashes, no directories.
 */
export function resetDay(resetsAt: number | null, now: number): string {
  if (!resetsAt) return ''
  const ms = resetsAt - now
  if (ms <= 0) return 'resets now'
  if (ms < 36 * 3600_000) return `resets in ${Math.max(1, Math.round(ms / 3600_000))} h`
  return `resets ${new Date(resetsAt).toLocaleDateString(undefined, { weekday: 'short' })}`
}

export function gaugeTone(left: number | null): 'ok' | 'warn' | 'alert' | 'unknown' {
  if (left === null) return 'unknown'
  return left < 10 ? 'alert' : left < 30 ? 'warn' : 'ok'
}

export function AccountTile({ tile, now, side }: { tile: JudgeAccountTile; now: number; side: 'from' | 'to' }) {
  const left = tile.weekLeftPercent
  const tone = gaugeTone(left)
  const name = tile.email ?? tile.label
  const quota = left === null ? 'quota unknown' : `${left} % of the week left${tile.stale ? ' (old reading)' : ''}`
  const reset = resetDay(tile.resetsAt, now)
  const agents = `${tile.agents} agent${tile.agents === 1 ? '' : 's'} on it`
  return (
    <section className="jd-acct" data-side={side} data-tone={tone} aria-label={`${name}: ${quota}${reset ? `, ${reset}` : ''}, ${agents}${tile.signedInJustNow ? ', signed in just now' : ''}${tile.signedInNowhere ? ', signed in nowhere' : ''}`}>
      <header className="jd-acct-head">
        <AccountIcon size="sm" />
        <span className="jd-acct-name" title={name}>{name}</span>
        {tile.signedInJustNow && <span className="jd-acct-badge" data-badge="new">signed in just now</span>}
        {tile.signedInNowhere && <span className="jd-acct-badge" data-badge="gone">signed in nowhere</span>}
      </header>
      {tile.plan && <p className="jd-acct-plan">{tile.plan}</p>}
      <div className="jd-acct-gauge" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={left ?? undefined} aria-label={quota}>
        <span className="jd-acct-gauge-fill" style={{ ['--left' as string]: `${left ?? 0}%` }} />
      </div>
      <p className="jd-acct-quota"><strong>{left === null ? 'quota unknown' : `${left} %`}</strong>{left !== null && <span> of the week left</span>}{reset && <span className="jd-acct-reset"> · {reset}</span>}</p>
      <p className="jd-acct-agents"><HomeIcon id="worker" size={12} />{agents}</p>
    </section>
  )
}

export function AccountTiles({ from, to, fact, now }: { from: JudgeAccountTile | null; to: JudgeAccountTile; fact: string; now: number }) {
  return (
    <div className="jd-accounts" data-testid="judge-accounts">
      {from ? <AccountTile tile={from} now={now} side="from" /> : <section className="jd-acct jd-acct-empty" data-side="from"><p className="judge-muted">No previous account is signed in anywhere.</p></section>}
      <div className="jd-acct-arrow" aria-hidden><AccountMoveIcon size="sm" /></div>
      <AccountTile tile={to} now={now} side="to" />
      <p className="jd-acct-fact">{fact}</p>
    </div>
  )
}
