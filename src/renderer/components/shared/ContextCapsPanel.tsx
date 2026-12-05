import { useEffect, useState } from 'react'
import { CONTEXT_AT_CAP, type ContextAtCap, type ContextCaps, type ContextCapsSnapshot } from '../../../shared/context-caps'
import './ContextCapsPanel.css'

const k = (n: number): string => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}k` : String(n)
const WHEN: Record<ContextCapsSnapshot['proposals'][number]['when'], string> = {
  now: 'at a boundary now', 'at-boundary': 'after its current lane', 'wait-idle': 'once idle 10 min with no open work', 'blocked-mid-work': 'after its open work is done — never mid-turn',
}
const pct = (x: number): string => `${Math.round(x * 100)} %`
const AT_CAP: Record<ContextAtCap, string> = {
  ab: 'A/B: compact vs hand-off then compact (trial)', 'handoff-compact': 'hand-off note, then compact', compact: 'compact in place', handoff: 'hand-off to a fresh session',
}

/**
 * Settings → Capacity → Context caps (165, reworked in 191): thresholds as shares of the window each
 * session's harness reports, what happens at the threshold (hand-off or compaction), Rotate live, the
 * top contexts and every open proposal with where it waits. Rotation needs Rotate live or the human's OK.
 */
export function ContextCapsPanel({ snapshot: given, prefs: givenPrefs }: { snapshot?: ContextCapsSnapshot | null; prefs?: { caps: ContextCaps; rotate: boolean } | null } = {}) {
  const [snap, setSnap] = useState<ContextCapsSnapshot | null>(given ?? null)
  const [prefs, setPrefs] = useState<{ caps: ContextCaps; rotate: boolean } | null>(givenPrefs ?? null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (given) return
    let live = true
    const load = () => Promise.all([window.workspace.contextCaps?.snapshot(), window.workspace.contextCaps?.prefs()])
      .then(([s, p]) => { if (live) { if (s) setSnap(s); if (p) setPrefs(p) } }).catch(() => undefined)
    load()
    const t = setInterval(load, 60_000)
    return () => { live = false; clearInterval(t) }
  }, [given])
  const set = async (patch: Partial<ContextCaps> & { rotate?: boolean }) => {
    if (!window.workspace.contextCaps) return
    setBusy(true)
    try { setPrefs(await window.workspace.contextCaps.set(patch)) } finally { setBusy(false) }
  }
  const caps = prefs?.caps ?? snap?.caps
  return (
    <section className="context-caps-panel" aria-label="Context caps">
      <h3 className="capacity-title">Context caps</h3>
      <p className="capacity-hint">What each agent re-submits per turn, as a share of the context window its harness reports for the session. No reported window, no threshold: nothing is estimated. Over the threshold, at the agent's next boundary (idle 10 min with no open work: no lane move owed, no hand-off waiting either way, no obligation, never mid-turn), Workspace does what <em>At the threshold</em> says: <strong>hand-off</strong>, where the agent writes its note and a fresh session with its name continues, or <strong>compact</strong>, where <code>/compact</code> runs in place and rotation comes only if that did not help, or <strong>hand-off note, then compact</strong>, where the agent refreshes its note first and <code>/compact</code> continues from it. The <strong>A/B</strong> alternates the last two per agent; <code>scripts/cap-ab-report.mjs</code> compares them. Rotation needs <strong>Rotate live</strong> or your OK. From account level watch the lower share applies, and if Rotate live is off, one card per account asks you. A rotated pane never wakes again: messages to it go to its successor.</p>
      {caps && (
        <div className="context-caps-row" data-testid="context-caps-caps">
          {(['normal', 'watch'] as const).map((l) => (
            <label key={l} className="context-caps-field"><span>{l === 'normal' ? 'share of window' : 'at watch+'}</span>
              <input type="number" min={5} max={95} step={5} value={Math.round(caps.compactShare[l] * 100)} disabled={busy} aria-label={`threshold share of the window, ${l === 'normal' ? 'normal' : 'watch and above'} (%)`}
                onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) void set({ compactShare: { ...caps.compactShare, [l]: v / 100 } }) }} />
            </label>
          ))}
          <label className="context-caps-field"><span>At the threshold</span>
            <select value={caps.atCap} disabled={busy} aria-label="what happens at the threshold" onChange={(e) => { const v = e.target.value as ContextAtCap; if (CONTEXT_AT_CAP.includes(v)) void set({ atCap: v }) }}>
              {CONTEXT_AT_CAP.map((v) => <option key={v} value={v}>{AT_CAP[v]}</option>)}
            </select>
          </label>
          <label className="context-caps-field"><span>input / h</span>
            <input type="number" min={1_000_000} max={1_000_000_000} step={1_000_000} value={caps.hourlyInput} disabled={busy} aria-label="hourly input cap"
              onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) void set({ hourlyInput: v }) }} />
          </label>
          <label className="context-caps-toggle"><input type="checkbox" checked={prefs?.rotate === true} disabled={busy || !prefs} onChange={(e) => void set({ rotate: e.target.checked })} /> Rotate live <span className="capacity-sub">(off: proposed, and asked on a card at watch+; never done without you)</span></label>
          <label className="context-caps-toggle"><input type="checkbox" checked={caps.freshStart?.autoLeads === true} disabled={busy} onChange={(e) => void set({ freshStart: { ...caps.freshStart, autoLeads: e.target.checked } })} /> Fresh-start my leads automatically at a boundary</label>
          <label className="context-caps-field"><span>suggest past (MB)</span>
            <input type="number" min={20} max={100000} step={50} value={Math.round((caps.freshStart?.transcriptBytes ?? 0) / 1e6)} disabled={busy} aria-label="suggest a fresh start when the conversation file is past this size (MB)"
              onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0) void set({ freshStart: { ...caps.freshStart, transcriptBytes: v * 1e6 } }) }} />
          </label>
          <label className="context-caps-toggle"><input type="checkbox" checked={caps.includeProtected} disabled={busy} onChange={(e) => void set({ includeProtected: e.target.checked })} /> Include my own panes and perma-agents</label>
        </div>
      )}
      {!snap ? <p className="capacity-hint">Reading contexts…</p> : (
        <>
          <table className="capacity-table" data-testid="context-caps-top">
            <thead><tr><th scope="col">Agent</th><th scope="col">Per turn</th><th scope="col">Window</th><th scope="col">Threshold</th><th scope="col">Per hour</th><th scope="col">Cache hit</th><th scope="col">At the threshold</th></tr></thead>
            <tbody>
              {[...snap.agents].filter((a) => a.contextPerTurn !== null).sort((a, b) => (b.contextPerTurn ?? 0) - (a.contextPerTurn ?? 0)).slice(0, 12).map((a) => {
                const p = snap.proposals.find((x) => x.paneId === a.paneId)
                return (
                  <tr key={a.paneId} data-level={a.verdict.level}>
                    <th scope="row">{a.name}<span className="capacity-sub"> · {a.role}</span></th>
                    <td className="capacity-num">{k(a.contextPerTurn!)}</td>
                    <td className="capacity-num">{a.contextWindow === null ? 'not reported' : k(a.contextWindow)}</td>
                    <td className="capacity-num">{a.verdict.perTurnCap === null ? '—' : `${k(a.verdict.perTurnCap)} (${pct(a.verdict.share)})`}</td>
                    <td className="capacity-num">{a.tokensPerHour === null ? '—' : k(a.tokensPerHour)}</td>
                    <td className="capacity-num">{a.cacheHitShare === null ? '—' : `${Math.round(a.cacheHitShare * 100)} %`}</td>
                    <td>{p ? `${p.action === 'compact' ? 'compact' : 'hand-off'} ${WHEN[p.when]}${p.compactions ? ` · ${p.compactions} compaction${p.compactions === 1 ? '' : 's'} did not help` : ''}${p.emergency ? ' · would exhaust the account' : ''}${p.deferred ? ' · deferred once' : ''}${p.protectedPane ? ' · protected' : ''}` : a.verdict.level === 'ok' ? '' : 'proposed'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="capacity-line" data-testid="context-caps-line">{snap.agents.filter((a) => a.contextPerTurn !== null).length} agents measured · {snap.agents.filter((a) => a.contextPerTurn !== null && a.contextWindow === null).length} without a reported window · {snap.proposals.length} over threshold · {snap.rotationsToday} rotated today{prefs && !prefs.rotate ? ' · rotation needs your OK' : ''}</p>
        </>
      )}
    </section>
  )
}
