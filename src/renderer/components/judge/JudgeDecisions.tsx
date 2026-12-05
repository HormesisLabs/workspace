import { useMemo, useState } from 'react'
import { judgeThumbnail, type JudgeCard, type JudgeState } from '../../../shared/judge'
import { formatAge } from '../../lib/format-age'
import { CloseIcon, JudgeIcon } from '../shared/Icons'
import { ProviderMark } from '../shared/ProviderMark'
import { PopOut } from '../surfaces/PopOut'
import { judgeDeliveryLabel, judgeFileUrl, judgeGitLabel, judgeOutcomeLabel } from './judge-model'
import './judge.css'

/**
 * Per-project Decisions: who asked, what was shown, what was decided, when,
 * on which commit. Read-only traceability over the durable store; a row
 * opens the card in the viewer (decided cards open read-only).
 */
type Filter = 'open' | 'decided' | 'all'
const FILTER_STATES: Record<Filter, JudgeState[] | null> = {
  open: ['pending'],
  decided: ['approved', 'rejected', 'picked', 'answered'],
  all: null,
}

export function JudgeDecisions({ cards, projectName, now, onClose, onOpenCard }: {
  cards: JudgeCard[]
  projectName: string | null
  now: number
  onClose: () => void
  onOpenCard: (id: string) => void
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const rows = useMemo(() => {
    const states = FILTER_STATES[filter]
    return cards.filter(c => !states || states.includes(c.state))
  }, [cards, filter])
  const open = cards.filter(c => c.state === 'pending').length

  return (
    <PopOut className="judge-list" label={`Decisions${projectName ? ` · ${projectName}` : ''}`} onClose={onClose}>
        <header className="judge-head">
          <span className="judge-kind" title="Judge decisions"><JudgeIcon size="sm" /></span>
          <div className="judge-title">
            <h2>Decisions{projectName ? ` · ${projectName}` : ''}</h2>
            <p className="judge-meta">{cards.length} card{cards.length === 1 ? '' : 's'}{open ? ` · ${open} waiting for you` : ''}</p>
          </div>
          <span className="judge-filters" role="radiogroup" aria-label="Filter">
            {(['open', 'decided', 'all'] as Filter[]).map(f => <button key={f} role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}>{f === 'open' ? 'Open' : f === 'decided' ? 'Decided' : 'All'}</button>)}
          </span>
          <button className="judge-close" onClick={onClose} aria-label="Close" title="Close (Esc)"><CloseIcon size="sm" /></button>
        </header>
        <div className="judge-body">
          {rows.length === 0 && <p className="judge-muted">{filter === 'open' ? 'Nothing waiting for you' : 'No judge cards yet — agents post them with workspace.judge.request'}</p>}
          {rows.map(c => <Row key={c.id} card={c} now={now} onOpen={() => onOpenCard(c.id)} />)}
        </div>
    </PopOut>
  )
}

// 563: the shared rule (a video's poster, never a video file an <img> cannot draw).
const thumb = judgeThumbnail

function Row({ card, now, onOpen }: { card: JudgeCard; now: number; onOpen: () => void }) {
  const t = thumb(card)
  const git = judgeGitLabel(card)
  const delivery = judgeDeliveryLabel(card)
  const when = card.decision ? card.decision.decidedAt : card.createdAt
  return (
    <button className="judge-row" data-state={card.state} onClick={onOpen} title="Open the card">
      <span className="judge-row-thumb">{t ? <img src={judgeFileUrl(t)} alt="" /> : <JudgeIcon size="sm" />}</span>
      <span className="judge-row-main">
        <strong>{card.question}</strong>
        <span className="judge-row-meta">{card.provenance.agentName && <ProviderMark provider={card.provenance.provider} className="pm-gap" />}{[card.provenance.agentName ?? 'Agent not recorded', `v${card.version}`, git ?? undefined].filter(Boolean).join(' · ')}</span>
        {card.decision?.comment && <span className="judge-row-comment">“{card.decision.comment}”</span>}
      </span>
      <span className="judge-row-outcome">
        <b data-state={card.state}>{judgeOutcomeLabel(card)}</b>
        <time dateTime={when} title={new Date(when).toLocaleString()}>{formatAge(now - Date.parse(when))} ago</time>
        {delivery && <small data-delivery={card.delivery.state}>{delivery}</small>}
      </span>
    </button>
  )
}
