/**
 * One Needs-you item, the shape from the approved sheet (mock board 1, Work → Needs you):
 *   [glyph] Nora needs approval: run npm test                 2m
 *           BirdBite · Backend
 *           [primary] [Open]
 * Used by the badge pop-out and the Work rail, and for judge cards too: a judge card
 * is this same item with inline thumbnails and Approve / Reject (with a comment).
 *
 * Nothing is approved on the person's behalf. Judge cards are the one kind the host can
 * answer from here (GUIDELINES §16.4); a native prompt's primary action opens the pane
 * at the prompt.
 */
import { useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { HomeIcon } from '../../components/icons/HomeIcon'
import type { HumanAction } from './human-actions'
import { runItemClear } from './run-item-clear'
import { withProviderMark } from '../../components/shared/ProviderMark'
import { useProviderOf } from '../../lib/provider-of'
import './needs-you-item.css'

/** Primary actions for prompts the host can't answer from a card: the decision happens in the pane (§3.8, mock board 1). */
export const NATIVE_PRIMARY_LABEL = { approval: 'Approve in pane', question: 'Answer in pane' } as const

export interface JudgeItemData {
  thumbnails: string[]
  canApprove: boolean
  /** 441: the Approve button's words ("Allow (this time)" on a permission card); default "Approve". */
  approveLabel?: string
  canReject: boolean
  commentRequired?: boolean
  /** 343: 'answer' sends the text alone (the card closes as "answered in text", never an approval). */
  decide: (choice: 'approve' | 'reject' | 'answer', comment?: string) => Promise<{ ok: true } | { ok: false; error: string }>
}

export function NeedsYouItem({ item, meta, age, onPrimary, onOpen, onGoToAgent, onWake, judge, compact = false }: {
  item: HumanAction
  /** "BirdBite · Backend" */
  meta?: string
  age?: string
  /** Native approval/question: open the pane at the prompt. Hold: open the run. */
  onPrimary?: () => void
  /** Open the agent (or, for a judge card, the full viewer). */
  onOpen?: () => void
  /** 478: open the agent that raised the item, without deciding it. Drawn where Open/the primary would not reach the agent
   *  (a decision card, a Look-at component; never a secret request: 433 keeps those to Enter secret… and Decline). */
  onGoToAgent?: () => void
  /** 713: wake or reopen the gone asker (never decides or closes the item). */
  onWake?: () => void
  judge?: JudgeItemData
  compact?: boolean
}) {
  // 343 (founder, 6 Oct): every decision takes text. 'reply' opens the box for an answer in text alone (or Approve with it
  // as the note); 'reject' opens it for the reject's comment.
  const [mode, setMode] = useState<'idle' | 'reject' | 'reply'>('idle')
  const rejecting = mode === 'reject'
  const providerOf = useProviderOf()
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const decide = async (choice: 'approve' | 'reject' | 'answer') => {
    if (!judge || busy) return
    const text = comment.trim()
    if (choice === 'reject' && judge.commentRequired && !text) { setError('Add a comment to reject'); return }
    if (choice === 'answer' && !text) { setError('Write your answer first'); return }
    setBusy(true); setError(undefined)
    try {
      const r = await judge.decide(choice, text || undefined)
      if (!r.ok) setError(`Couldn't send the decision. ${r.error}`)
      else setMode('idle')
    } catch (e) {
      setError(`Couldn't send the decision. ${e instanceof Error ? e.message : String(e)}`)
    } finally { setBusy(false) }
  }
  // ↵ sends what the box was opened for (the reject, or the answer); ⇧↵ is a new line; Esc closes the box.
  const onBoxKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') { e.stopPropagation(); setMode('idle'); return }
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) { e.preventDefault(); void decide(mode === 'reject' ? 'reject' : 'answer') }
  }
  // 433: a secret request's one action is the masked dialog ("Enter secret…"); there is no pane to open for it.
  // 438: a prompt with no pane has nothing to answer in: no "Answer in pane", no Open; its clears (below) close it.
  const paneless = !item.paneId && !item.component && (item.kind === 'approval' || item.kind === 'question' || item.kind === 'monitor')
  // 519: Claude's terms screen: its answers (training on, training off) side by side, neither the primary (card v3);
  // the pane is "Open pane".
  // 713: a gone asker's one way back is the wake link, which replaces "… in pane", Open and "Go to agent". A secret
  // keeps its two actions (433): its value goes to Workspace, never to the agent.
  const wake = item.gone && !item.secret ? onWake : undefined
  // K1: Workspace's notice about an agent asked nothing: its one action opens the agent, never "answer".
  const primary = item.secret ? item.verb : item.kind === 'hold' ? 'Open run' : item.terms ? undefined : item.about && item.paneId ? 'Open' : !paneless && (item.kind === 'approval' || item.kind === 'question') ? NATIVE_PRIMARY_LABEL[item.kind] : undefined
  const [clearing, setClearing] = useState(false)
  const [clearError, setClearError] = useState<string>()
  const clear = (c: NonNullable<HumanAction['clears']>[number]) => {
    if (clearing) return
    setClearing(true); setClearError(undefined)
    // Main takes the item away (its resolution reaches every surface). r2: anything but a real completion (refused,
    // thrown, no answer) frees the buttons again and says why on the item.
    void runItemClear(c).then(r => { if (!r.ok) { setClearing(false); setClearError(r.error) } })
  }
  return <div className="needs-you-item" data-kind={item.kind} data-compact={compact || undefined} data-row-item>
    <HomeIcon id={item.kind === 'hold' ? 'held' : item.kind === 'message' ? 'message-waiting' : 'waits-human'} size={12} tone={item.kind === 'hold' || item.kind === 'message' ? 'alert' : 'warn' /* 357: THE hand is gold everywhere */} />
    <span className="needs-you-text" title={item.text}>{item.paneId && item.kind !== 'hold' ? withProviderMark(item.text, item.owner, providerOf(item.paneId)) : item.text}</span>
    {age ? <span className="needs-you-age">{age}</span> : <span />}
    {meta && <span className="needs-you-meta" title={meta}>{meta}</span>}
    {item.gone && <span className="needs-you-gone">
      <span className="needs-you-gone-mark" title={`${item.owner} is ${item.gone.how === 'asleep' ? 'asleep' : 'closed'}. This stays here until you answer or dismiss it.`}>Agent gone</span>
      {wake && mode === 'idle' && <button type="button" data-row-action data-wake-agent className="needs-you-wake" onClick={wake} title={`${item.gone.how === 'asleep' ? 'Wake' : 'Reopen'} ${item.owner}. Nothing is decided.`}>{item.gone.how === 'asleep' ? 'Wake agent' : 'Reopen agent'}</button>}
    </span>}
    {judge && judge.thumbnails.length > 0 && <span className="needs-you-thumbs">{judge.thumbnails.slice(0, 3).map(src => <img key={src} src={src} alt="" loading="lazy" />)}</span>}
    {mode !== 'idle' && judge && <span className="needs-you-comment">
      <textarea aria-label={mode === 'reject' ? `Comment for ${item.owner}` : `Answer ${item.owner}`} value={comment} rows={2} autoFocus onChange={e => setComment(e.target.value)}
        placeholder={mode === 'reject' ? 'Why? — ↵ sends the reject' : 'Your answer — ↵ sends it · ⇧↵ new line'} onKeyDown={onBoxKey} />
    </span>}
    {(error ?? clearError) && <span className="needs-you-error" role="alert">{error ?? clearError}</span>}
    <span className="needs-you-actions">
      {judge ? rejecting
        ? <><button type="button" data-row-action className="primary" disabled={busy} onClick={() => void decide('reject')}>Reject</button><button type="button" data-row-action disabled={busy} onClick={() => setMode('idle')}>Cancel</button></>
        : mode === 'reply'
          ? <><button type="button" data-row-action className="primary" disabled={busy || !comment.trim()} onClick={() => void decide('answer')} title="Send the text alone: the agent gets your answer; nothing is approved">Send</button>
              {judge.canApprove && <button type="button" data-row-action disabled={busy} onClick={() => void decide('approve')} title={`${judge.approveLabel ?? 'Approve'}, with the text as your note`}>{judge.approveLabel ?? 'Approve'}</button>}
              <button type="button" data-row-action disabled={busy} onClick={() => setMode('idle')}>Cancel</button></>
          : <>{judge.canApprove && <button type="button" data-row-action className="primary" disabled={busy} onClick={() => void decide('approve')}>{judge.approveLabel ?? 'Approve'}</button>}
              {judge.canReject && <button type="button" data-row-action disabled={busy} onClick={() => setMode('reject')}>Reject</button>}
              <button type="button" data-row-action disabled={busy} onClick={() => setMode('reply')} title="Answer in text, or approve with a note">Reply</button></>
        : primary && onPrimary && !wake && <button type="button" data-row-action className="primary" onClick={onPrimary}>{primary}</button>}
      {!judge && item.clears?.map((c, i) => <button key={c.action} type="button" data-row-action data-clear className={!primary && i === 0 && !item.terms && !item.gone ? 'primary' : undefined} disabled={clearing} onClick={() => clear(c)}>{c.label}</button>)}
      {onOpen && mode === 'idle' && !item.secret && !paneless && (judge || (!wake && (!primary || item.kind === 'hold'))) &&<button type="button" data-row-action onClick={onOpen}>{item.terms ? 'Open pane' : 'Open'}</button>}
      {onGoToAgent && !wake && mode === 'idle' && item.paneId && (item.judgeCardId || item.component) && <button type="button" data-row-action data-go-to-agent onClick={onGoToAgent} title={`Open ${item.owner}. Nothing is decided.`}>Go to agent</button>}
    </span>
  </div>
}
