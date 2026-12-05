import { runActivity, runActive, type GraphRunView } from './graph-model'
export function runPresentation(run: GraphRunView, now: number) {
  const live = runActivity(run, now)
  const reviews = Object.entries(run.nodes).filter(([id, n]) => n.state === 'awaiting-verify' || !!run.verifies[id] && ['running', 'working'].includes(n.state))
  const permissions = live.waiting.filter(([, n]) => n.liveAgentState === 'blocked').length
  const recordedResume = (run as GraphRunView & { needsResume?: Array<{ node: string }> }).needsResume?.length ?? 0
  const repair = !run.finished && !run.interrupted ? Object.values(run.nodes).find(n => n.state === 'running' && n.attempts > 0 && n.lastVerdict) : undefined
  const starting = live.fresh ? Object.values(run.nodes).filter(n => n.liveAgentState === 'starting').length : 0
  const resume = recordedResume || Object.values(run.nodes).filter(n => (n as typeof n & { needsResume?: boolean }).needsResume).length
  const failed = Object.values(run.nodes).some(n => n.state === 'failed')
  const state = run.interrupted ? 'interrupted' : run.finished?.reason === 'stopped' ? 'stopped' : run.finished?.ok ? 'completed' : run.finished?.reason === 'failed' || failed ? 'failed' : run.finished ? 'stopped' : 'scheduling'
  const outcome = state === 'failed' ? 'Recorded failure' : state === 'stopped' ? run.finished?.reason === 'stopped' ? 'Stopped' : 'Stopped / outcome not recorded' : state === 'interrupted' ? 'Interrupted' : state === 'completed' ? 'Completed' : undefined
  const activity = permissions ? `Needs permission ${permissions}${live.working.length ? ` · Working ${live.working.length}` : ''}` : resume ? `Needs resume ${resume}${live.working.length ? ` · Working ${live.working.length}` : ''}` : live.working.length ? `Working ${live.working.length}` : reviews.length && runActive(run) ? 'Waiting for review' : live.waiting.length ? run.launchedBy?.paneId || run.parentRunId ? 'Waiting for lead' : 'Waiting · responder not recorded' : starting ? `Starting ${starting}` : 'Activity not reported'
  return { state: outcome ? state : permissions ? 'needs-you' : live.working.length ? 'working' : live.waiting.length ? 'waiting' : 'scheduling', outcome, activity, label: outcome ? `${outcome}${live.working.length || permissions || resume ? ` · ${activity}` : ''}` : repair ? `In repair · attempt ${repair.attempts + 1}${resume ? ' · Needs resume' : starting ? ' · Starting' : live.working.length ? ` · Working ${live.working.length}` : ''}` : activity }
}

/** Human summary of explicit verdict prose; classification is a display hint,
 * never a rewritten outcome. Exact recorded text remains available. */
export function recordedFailureSummary(run: GraphRunView): string {
  const verdict = Object.values(run.nodes).filter(n => n.state === 'failed').map(n => n.lastVerdict).find(Boolean)
  if (!verdict) return 'Reason not recorded'
  if (/review covered .+but (?:the )?work is now/i.test(verdict)) return 'Review covered an older revision'
  if (/no VERDICT: line|missing.*VERDICT|malformed.*review/i.test(verdict)) return 'Review response format was incomplete'
  return verdict.replace(/[a-f0-9]{12,}(?::dirty:[a-f0-9]+)?/gi, '[revision]').split('\n').find(l=>l.trim())!.slice(0, 110)
}
