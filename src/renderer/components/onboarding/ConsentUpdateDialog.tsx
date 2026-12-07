import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { GlobalConfigConsent } from './GlobalConfigConsent'
import { GLOBAL_CONFIG_CONSENT_VERSION, providerNames, type GlobalConfigConsentState } from '../../../shared/global-config-consent'
import './onboarding.css'

/**
 * R2 (357): asked once, after an update, when the Allow on record was given to an earlier, narrower list (1.0.4's, or an
 * install adopted from before the consent screen). It is the wizard's Connect screen as a dialog: Allow records this
 * list and folder trust starts; Not now keeps what was allowed before. Asked ONCE (round 2, Codex 3): main records the
 * question as shown before this opens (`claimConsentUpdate`), so Esc (no answer), a quit with it open or a second window
 * never asks again; trust stays off and Settings → Claude & Codex keeps Allow. Answers carry the list version, and main
 * rejects one whose question was answered meanwhile. The dialog takes focus: a stray Enter must never grant consent.
 *
 * A8 (357 G2b): the same question, asked once, when Codex turns up after an Allow whose list didn't name its files.
 */
export function ConsentUpdateDialog({ onDone }: { onDone: () => void }) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  // A8: what the question is about decides the line under the title (the update's new list, or Codex found since).
  const [about, setAbout] = useState<GlobalConfigConsentState | null>(null)
  const uncovered = about !== null && about.earlierAllow !== true ? about.uncovered ?? [] : []
  const newProviderOnly = uncovered.length > 0
  const newProviderLabel = providerNames(uncovered)
  useEffect(() => { cardRef.current?.focus() }, [])

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      onDone()
      return
    }
    if (e.key !== 'Tab' || !cardRef.current) return
    // Keep Tab inside the dialog: it is modal, the app behind it is inert.
    const items = [...cardRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
    // Nothing enabled (loading, or an answer on its way): Tab stays on the card, never in the app behind it.
    if (!items.length) { e.preventDefault(); cardRef.current.focus(); return }
    const first = items[0], last = items[items.length - 1]
    if (e.shiftKey && (document.activeElement === first || document.activeElement === cardRef.current)) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  return (
    <div className="onb-backdrop" data-test="consent-update-dialog" onKeyDown={onKeyDown}>
      <div ref={cardRef} tabIndex={-1} className="onb-card" role="dialog" aria-modal="true" aria-labelledby="consent-update-title">
        <header className="onb-head">
          <div>
            <h2 id="consent-update-title" className="onb-title">Connect Workspace to your agents</h2>
            <p className="onb-sub">{newProviderOnly ? `${newProviderLabel} ${uncovered.length === 1 ? 'was' : 'were'} set up after you allowed this, so Workspace asks before it changes ${uncovered.length === 1 ? `${newProviderLabel}’s` : 'their'} files.` : 'Workspace was updated, and one of its changes needs your answer.'}</p>
          </div>
        </header>
        <div className="onb-body">
          <GlobalConfigConsent onAnswered={() => onDone()} actionsTarget={actions} update={GLOBAL_CONFIG_CONSENT_VERSION} onState={setAbout} />
        </div>
        <footer className="onb-foot">
          <div ref={setActions} className="onb-foot-slot" data-test="consent-update-actions" />
        </footer>
      </div>
    </div>
  )
}
