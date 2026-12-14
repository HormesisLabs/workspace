import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { prettyPath } from '../../../shared/paths'
import { GLOBAL_CONFIG_CONSENT_VERSION, NODE_DOWNLOAD_URL, NODE_MISSING_NOTICE, NODE_MISSING_TITLE, connectionLabel, providerNames, type ConsentProvider, type GlobalConfigConsentState } from '../../../shared/global-config-consent'
import './onboarding.css'

/**
 * "What Workspace changes on this computer" (first run F1). Lists every file
 * Allow would write and what it adds, straight from main's
 * describeGlobalConfigChanges(), so the screen and the writers cannot drift.
 * Once allowed, the same panel offers the undo. Used in onboarding, in
 * Settings → Claude & Codex, and (R2, 357) in the update dialog that asks once
 * when the Allow on record was given to an earlier, narrower list.
 *
 * `actionsTarget`: a dialog's fixed footer. The answer buttons render there, so
 * they are on screen however long the list is (WALK-106 §3.1).
 *
 * `update`: the list version the update dialog asks about. Its answers carry it,
 * and main ignores one whose question was answered meanwhile (R2 round 2).
 *
 * A8 (357 G2b): an Allow carries the paths this screen listed, so it covers only
 * the CLIs whose files the user saw; a Codex found later is asked about once.
 * A14: "Connected" names only a CLI that is installed (`connectionLabel`).
 * `onState`: the setup as read, for a dialog's own heading.
 */
export function GlobalConfigConsent({ onAnswered, compact = false, actionsTarget = null, update, onState }: {
  onAnswered?: (answer: 'allowed' | 'declined') => void
  compact?: boolean
  actionsTarget?: HTMLElement | null
  update?: number
  onState?: (state: GlobalConfigConsentState) => void
}) {
  const [state, setState] = useState<GlobalConfigConsentState | null>(null)
  const [busy, setBusy] = useState<null | 'allow' | 'decline' | 'remove' | 'check'>(null)
  const [error, setError] = useState<string | null>(null)
  const [showList, setShowList] = useState(!compact)
  const proceedRef = useRef<HTMLButtonElement>(null)
  // In the wizard (QA-21): when there is nothing to decide, the Next that appears once the
  // state has loaded takes focus from the dialog, never from a control the user chose.
  useEffect(() => {
    const active = document.activeElement
    if (proceedRef.current && (active === document.body || active?.getAttribute('role') === 'dialog')) proceedRef.current.focus()
  }, [state])

  async function reload() {
    try {
      const next = await window.workspace.settings.getGlobalConfigConsent()
      setState(next)
      onState?.(next)
    } catch (err) {
      setError(`Couldn't read the current setup. ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  useEffect(() => { void reload() }, [])

  async function act(kind: 'allow' | 'decline' | 'remove') {
    setBusy(kind)
    setError(null)
    try {
      // Round 3: wherever the update question is on screen (the dialog, or the wizard's Connect step over an earlier
      // Allow), its answers name the version, so main saves them through the versioned path. A8: so does one over an
      // Allow given before Codex was found.
      const partialAsk = state?.answer === 'allowed' && (state.earlierAllow === true || (state.uncovered ?? []).length > 0) && state.askUpdate === true
      const asked = update ?? (onAnswered && partialAsk ? GLOBAL_CONFIG_CONSENT_VERSION : undefined)
      const answer = asked !== undefined ? { update: asked } : undefined
      // A8: an Allow names the files this screen listed; main records the CLIs they belong to.
      const shown = state?.changes.map((c) => c.path) ?? []
      const r = kind === 'allow' ? await window.workspace.settings.allowGlobalConfig({ ...answer, shown })
        : kind === 'remove' ? await window.workspace.settings.removeGlobalConfig()
        : await window.workspace.settings.declineGlobalConfig(answer && { ...answer, shown })
      // Answered meanwhile (another window, Settings): main changed nothing and says where the answer is.
      const stale = 'stale' in r && r.stale === true
      if (stale) setError(r.message ?? null)
      // 411: "no Node.js" is the notice below with its own Check again, not a failure line.
      else if ('ok' in r && !r.ok && !('nodeMissing' in r && r.nodeMissing)) setError(`Couldn't ${kind === 'remove' ? 'remove every entry' : 'make every change'}. ${'message' in r ? r.message ?? '' : ''}`)
      await reload()
      // Round 3: move on only once main has saved the answer; a stale one stays here, with the answer on record shown.
      if (!stale) onAnswered?.(kind === 'allow' ? 'allowed' : 'declined')
    } catch (err) {
      setError(`Couldn't ${kind === 'remove' ? 'remove the changes' : 'save your answer'}. ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  /** 411 "Check again": main looks for Node.js again and, when it is there and the setup is allowed, writes what was held back. */
  async function recheckNode() {
    setBusy('check')
    setError(null)
    try {
      const next = await window.workspace.settings.getGlobalConfigConsent({ recheck: true })
      setState(next)
      if (next.nodeMissing) setError('Node.js was still not found. If you have just installed it, wait a moment and check again.')
    } catch (err) {
      setError(`Couldn't check for Node.js. ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }

  if (!state) return <div className="gcc gcc-note">{error ?? 'Reading your Claude and Codex setup…'}</div>
  // Nothing to decide here (a secondary instance, or already answered): in the
  // wizard that must never be a dead end, so it offers Continue.
  const proceed = onAnswered && (
    <button ref={proceedRef} type="button" className="onb-btn onb-btn-primary" onClick={() => onAnswered(state.answer === 'allowed' ? 'allowed' : 'declined')} data-test="global-config-continue" data-autofocus>
      Next
    </button>
  )
  if (state.secondary) {
    return (
      <div className="gcc">
        <p className="gcc-note instance-secondary-note">This is a separate Workspace instance (e.g. a demo). Claude/Codex setup belongs to your main Workspace.</p>
        {proceed && <div className="gcc-actions">{proceed}</div>}
      </div>
    )
  }

  const allowed = state.answer === 'allowed'
  // R2: allowed for an earlier list. Its entries stay; folder trust waits for an Allow of this one.
  const earlier = allowed && state.earlierAllow === true
  // A8 (357 G2b): Codex or Antigravity found after an Allow whose list didn't name its files: listed, untouched, asked about once.
  const uncovered = allowed ? state.uncovered ?? [] : []
  const codexNew = uncovered.includes('codex')
  const agyNew = uncovered.includes('antigravity')
  const anyNew = uncovered.length > 0
  // Either way the Allow on record covers less than this list: the update dialog's Not now, Settings' Allow.
  const partial = earlier || anyNew
  const listedProviders: ConsentProvider[] = [
    'claude',
    ...(state.codexPresent ? ['codex' as const] : []),
    ...(state.antigravityPresent ? ['antigravity' as const] : []),
  ]
  const agents = providerNames(listedProviders)
  // A14: the CLIs whose files the Allow covers. "Connected" names only an installed one; files for a missing one read
  // "configured". An older main sends no `cli`: every listed CLI counts as installed, as before.
  const covered: ConsentProvider[] = [
    'claude',
    ...(state.codexPresent && !codexNew ? ['codex' as const] : []),
    ...(state.antigravityPresent && !agyNew ? ['antigravity' as const] : []),
  ]
  const cli: Partial<Record<ConsentProvider, boolean | null>> = state.cli ?? { claude: true, codex: true, antigravity: true }
  const connection = connectionLabel(covered, cli)
  const anyConnected = covered.some((p) => cli[p] === true) // G2b r2: an unknown lookup never turns the dot green
  // The update dialog's Not now: what it does is said beside the button, in the footer when there is one.
  const notNowNote = partial && state.askUpdate && onAnswered ? 'Not now writes nothing new, and Workspace won’t ask again.' : null
  // 411: allowed, but the entries that need Node.js were held back: that is not "Connected".
  const held = allowed && state.nodeMissing === true
  // 411: allowed, but an install of one CLI failed for another reason: not "Connected" either, and the reason stays.
  const problems = allowed ? state.problems ?? [] : []
  const uncoveredLabel = providerNames(uncovered)
  return (
    <div className="gcc" data-test="global-config-consent" data-answer={state.answer} data-node-missing={state.nodeMissing ? 'yes' : undefined}>
      <div className="gcc-state">
        <span className="onb-dot" data-tone={held || problems.length ? 'warn' : allowed && anyConnected ? 'ok' : undefined} />
        <span data-test="global-config-connection">
          {held ? 'Not connected yet: Node.js is missing. Nothing that needs it has been added.'
            : problems.length ? 'Not fully connected. One part of the setup could not be made.'
            : earlier && anyNew ? `${connection}. ${uncoveredLabel} and folder trust wait until you allow the list below.`
            : earlier ? `${connection}. Folder trust is off until you allow the list below.`
            : anyNew ? `${connection}. ${uncoveredLabel} ${uncovered.length === 1 ? 'isn’t' : 'aren’t'} connected: Workspace hasn’t changed ${uncovered.length === 1 ? 'its' : 'their'} files.`
            : allowed ? connection
            : state.removeUnfinished ? 'Not connected. Removing didn’t finish, so some entries may still be there.'
            : state.answer === 'declined' ? 'Not connected. Nothing of Workspace is in your agent settings.'
            : 'Not connected yet. Nothing has been changed.'}
        </span>
      </div>
      {state.nodeMissing && (
        <div className="onb-row gcc-notice" role="status" data-test="node-missing">
          <span className="onb-dot" data-tone="warn" />
          <div className="onb-row-main gcc-notice-main">
            <div className="onb-row-name">{NODE_MISSING_TITLE}</div>
            <div className="gcc-change">{NODE_MISSING_NOTICE}</div>
          </div>
          <div className="gcc-notice-actions">
            <button type="button" className="onb-btn" onClick={() => void window.workspace.openExternalUrl(NODE_DOWNLOAD_URL)} data-test="node-missing-install">
              Open nodejs.org
            </button>
            <button type="button" className="onb-btn onb-btn-quiet" disabled={busy !== null} onClick={() => void recheckNode()} data-test="node-missing-check">
              {busy === 'check' ? 'Checking…' : 'Check again'}
            </button>
          </div>
        </div>
      )}
      {problems.length > 0 && (
        <ul className="gcc-list" role="status" data-test="setup-problems">
          {problems.map((p) => <li key={p} className="gcc-item gcc-change">{p}</li>)}
        </ul>
      )}
      {earlier && (
        <p data-test="global-config-earlier">
          Since you allowed this setup, Workspace also marks the folders it starts agents in as trusted, so {providerNames(covered)}{' '}
          {covered.length > 1 ? 'don’t' : 'doesn’t'} ask first. That is new, so Workspace asks you again. What you allowed before
          keeps working either way, and you can change your answer in Settings → Claude &amp; Codex.
        </p>
      )}
      {codexNew && (
        <p data-test="global-config-codex-new">
          {cli.codex === true ? 'Codex is installed now.' : 'Codex’s settings folder is here now.'} When you allowed this setup, the list
          didn’t include Codex’s files, so Workspace hasn’t changed them. Allow adds the Codex entries listed below. What you
          allowed before keeps working either way, and you can change your answer in Settings → Claude &amp; Codex.
        </p>
      )}
      {agyNew && (
        <p data-test="global-config-agy-new">
          Antigravity is installed now. When you allowed this setup, the list didn’t include Antigravity’s files, so
          Workspace hasn’t changed them. Allow adds the Antigravity entries listed below. What you allowed before keeps
          working either way, and you can change your answer in Settings → Claude &amp; Codex.
        </p>
      )}
      {!allowed && (
        <p>
          To show when an agent needs you and to give agents Workspace tools, Workspace adds a few entries to your{' '}
          {agents} settings. Without them, agents still run in their panes.
        </p>
      )}
      {onAnswered && !partial && (
        <section aria-labelledby="connection-limits">
          <h3 id="connection-limits" className="onb-row-name">What connecting doesn't do</h3>
          <p>Connecting does not install Claude Code or Codex, or sign you in to them.</p>
          <p>This setup does not upload your code or chats. The agents still use their own providers and accounts.</p>
          <p>You can remove these connection entries in Settings → Claude &amp; Codex.</p>
        </section>
      )}
      {compact && (
        <button type="button" className="onb-btn onb-btn-quiet" onClick={() => setShowList((v) => !v)} aria-expanded={showList}>
          {showList ? 'Hide the list' : `Show the ${state.changes.length} files`}
        </button>
      )}
      {showList && (
        <ul className="gcc-list" data-test="global-config-changes">
          {state.changes.map((c) => (
            <li key={c.path} className="gcc-item">
              <div className="gcc-path">{prettyPath(c.path)}</div>
              <div className="gcc-change">{c.change}</div>
            </li>
          ))}
        </ul>
      )}
      {notNowNote ? (!actionsTarget && <p className="gcc-note">{notNowNote}</p>) : (
        <p className="gcc-note">
          {allowed
            ? 'Remove takes every Workspace entry back out and leaves the rest of each file as it is.'
            : 'Only Workspace’s own entries are added; the rest of each file stays as it is. Workspace first keeps a copy of each file in its own data folder. You can remove everything later in Settings → Claude & Codex.'}
        </p>
      )}
      {error && !actionsTarget && <p className="onb-error">{error}</p>}
      {actionsTarget
        ? createPortal(<>
            {error ? <p className="onb-foot-note onb-error" role="alert">{error}</p> : notNowNote && <p className="onb-foot-note" data-test="global-config-not-now-note">{notNowNote}</p>}
            {actionButtons()}
          </>, actionsTarget)
        : <div className="gcc-actions">{actionButtons()}</div>}
    </div>
  )

  function actionButtons() {
    if (!state) return null
    const allowButton = (
      <button type="button" className="onb-btn onb-btn-primary" disabled={busy !== null} onClick={() => void act('allow')} data-test="global-config-allow">
        {busy === 'allow' ? 'Making the changes…' : 'Allow these changes'}
      </button>
    )
    if (partial) {
      // In the update dialog: Not now and Allow. In Settings: the undo, and Allow of this list.
      return (
        <>
          {onAnswered && state.askUpdate && (
            <button type="button" className="onb-btn onb-btn-quiet" disabled={busy !== null} onClick={() => void act('decline')} data-test="global-config-decline">
              Not now
            </button>
          )}
          {onAnswered && !state.askUpdate && proceed}
          {!onAnswered && (
            <button type="button" className="onb-btn" disabled={busy !== null} onClick={() => void act('remove')} data-test="global-config-remove">
              {busy === 'remove' ? 'Removing…' : `Remove Workspace from ${agents}`}
            </button>
          )}
          {allowButton}
        </>
      )
    }
    return (
      <>
        {allowed ? (
          <>
            <button type="button" className="onb-btn" disabled={busy !== null} onClick={() => void act('remove')} data-test="global-config-remove">
              {busy === 'remove' ? 'Removing…' : `Remove Workspace from ${providerNames(covered)}`}
            </button>
            {proceed}
          </>
        ) : (
          <>
            {state.answer === 'declined' && proceed}
            {state.removeUnfinished && (
              <button type="button" className="onb-btn" disabled={busy !== null} onClick={() => void act('remove')} data-test="global-config-remove">
                {busy === 'remove' ? 'Removing…' : 'Finish removing Workspace'}
              </button>
            )}
            {state.answer === 'unasked' && (
              <button type="button" className="onb-btn onb-btn-quiet" disabled={busy !== null} onClick={() => void act('decline')} data-test="global-config-decline">
                Not now
              </button>
            )}
            {allowButton}
          </>
        )}
      </>
    )
  }
}
