/**
 * Mock `window.workspace` for the typing-latency harness. Runs with
 * contextIsolation OFF so a Proxy can stand in for the ~300 preload methods the
 * renderer touches; only the hot/fleet-shaping ones are real:
 *   - tabs.snapshot / tabs.get / listDomains  → the synthetic fleet
 *   - agentPanes / agentStateCounts            → rows whose working agents'
 *     latest tool activity churns like a real fleet's
 *   - writeTerminal / onTerminalOutput*        → harness main (fake PTYs +
 *     the production OutputCoalescer), over real IPC
 */
'use strict'
const { ipcRenderer } = require('electron')
const { buildFleet } = require('./fleet.cjs')

const cfg = JSON.parse(process.env.HW_TYPING_HARNESS_CFG || '{}')
const fleet = buildFleet(cfg)
const workingSet = new Set(fleet.panes.filter((p) => p.working).map((p) => p.sessionId))


const outputSubscribers = new Map()
const allOutput = new Set()
ipcRenderer.on('h:out', (_e, msg) => {
  const set = outputSubscribers.get(msg.id)
  if (set) for (const cb of set) cb(msg.data)
  for (const cb of allOutput) cb(msg.id, msg.data)
  if (msg.echoOf) ipcRenderer.send('h:echo-delivered', { seq: msg.echoOf, at: Date.now() })
})

/** A throughput instrument shaped like main's makeInstrument (59 minute
 *  samples). Its rate moves every poll while agents work, as in production. */
function instrument(key, now, activeWorkers, profile) {
  const minute = Math.floor(now / 60_000) * 60_000
  const samples = Array.from({ length: 59 }, (_, i) => ({ at: minute - (58 - i) * 60_000, rate: activeWorkers ? 1000 + ((now / 2000 + i) % 50) * 20 : null, inputRate: activeWorkers ? 5000 + i : null, sampleCount: activeWorkers ? 3 + (i % 4) : 0 }))
  return { key, provider: 'claude', profile, scope: profile ? 'profile' : 'provider', inputRate: 5000, inputAt: now, outputAt: now, currentRate: activeWorkers ? 1200 + (Math.floor(now / 2000) % 40) : null, unit: 'output-tokens/min', maximum: null, observedPeak: 4000, activeWorkers, samples, sampleCount: 180, lastEvidenceAt: now, freshness: 'fresh' }
}
function throughputSnapshot(now, working) {
  return { version: 1, provider: 'claude', profileId: 'p1', source: 'claude-jsonl-undocumented', windowStart: now - 3600_000, windowEnd: now, lastEvidenceAt: working ? now : now - 600_000, ageMs: working ? 0 : 600_000, freshness: working ? 'fresh' : 'stale', sampleCount: 40, durationSampleCount: 10, pairedSampleCount: 10, outputTokens: 12000, inputTokensPerMinute: 5000, outputTokensPerMinute: working ? 1200 + (Math.floor(now / 2000) % 40) : 0, completedTurns: 12, completedTurnsPerMinute: 0.2, meanTurnDurationMs: 40000, effectiveOutputTokensPerSecond: 20, toolWaitMs: null, generationMs: null, activeTurnElapsedMs: working ? 12000 : null, quota: { source: 'claude-statusline', observedAt: now - 30_000, stale: false, windows: [{ windowMinutes: 300, usedPercent: 41, resetsAt: now + 3600_000 }, { windowMinutes: 10080, usedPercent: 63, resetsAt: now + 86400_000 }] }, throttle: null, historyLimited: false }
}

function paneRows() {
  const now = Date.now()
  const active = workingSet.size
  const REALISTIC = cfg.payload !== 'small'
  const providerInstrument = REALISTIC ? instrument('claude', now, active, null) : undefined
  const accountInstrument = REALISTIC ? instrument('claude:p1', now, active, { id: 'p1', label: 'Max' }) : undefined
  const providerThroughput = REALISTIC ? throughputSnapshot(now, true) : undefined
  return fleet.panes.map((p) => {
    const working = workingSet.has(p.sessionId)
    // Each working agent starts a new tool call every ~6s, staggered, so a 2s
    // poll sees roughly a third of them change — the churn a real fleet has.
    const call = working ? Math.floor((now + p.i * 997) / 6000) : 0
    const latest = working
      ? {
          provider: 'claude', sessionId: p.sessionId, toolId: `toolu_${p.i}_${call}`, toolName: call % 3 ? 'Bash' : 'Read',
          summary: `step ${call}`, status: 'started', evidenceSource: 'claude-jsonl', timestamp: null, observedAt: now,
        }
      : null
    return {
      sessionId: p.sessionId, tabId: p.tabId, paneId: p.paneId, projectId: p.domainId, projectName: p.domainId,
      title: `${working ? '✳ ' : ''}Agent ${p.i}`, displayName: `Agent ${p.i}`, group: fleet.snapshot.tabs[p.tabId].group,
      state: working ? 'working' : 'idle', lastOutputAt: working ? now : now - 600_000, provider: 'claude',
      nativeSessionId: fleet.snapshot.tabs[p.tabId].tree.claudeSessionId,
      activity: { latest, active: latest ? [latest] : [], availability: 'available', historyLimited: false, compaction: null,
        ...(REALISTIC ? { providerInstrument, accountInstrument, throughput: throughputSnapshot(now, working), providerThroughput, throughputPersistence: 'ready' } : {}) },
    }
  })
}

/** The renderer receives the newest 200 records (InteractionStore.list). */
function interactions() {
  const now = Date.now()
  const n = cfg.interactions ?? 200
  const out = []
  for (let k = 0; k < n; k++) {
    const a = fleet.panes[k % fleet.panes.length], b = fleet.panes[(k * 7 + 3) % fleet.panes.length]
    const agent = (p) => ({ sessionId: p.sessionId, paneId: p.paneId, tabId: p.tabId, projectId: p.domainId, title: `Agent ${p.i}` })
    out.push({ id: `int-${k}`, at: now - k * 45_000, updatedAt: now - k * 45_000, source: agent(a), target: agent(b), kind: ['message', 'delegation', 'review', 'reply'][k % 4], status: 'delivered', text: `Brief ${k}: please review lane ${k % 9} and write REPORT.md`.repeat(4), truncated: false })
  }
  return out
}

// The packed poll, when harness main bundled the wire module (see main.cjs).
const wire = process.env.HW_TYPING_HARNESS_WIRE ? require(process.env.HW_TYPING_HARNESS_WIRE) : null

// Founder fixture mode (home-zoom.cjs): the captured Home storage and agents replace the synthetic fleet.
const fixture = cfg.fixture ? JSON.parse(require('fs').readFileSync(cfg.fixture, 'utf8')) : null
if (fixture) {
  try {
    localStorage.setItem('workspace.onboarded.v2', 'true')
    localStorage.setItem('hw.home.layout.v1', JSON.stringify(fixture.layout))
    localStorage.setItem('home-collapsed-groups', JSON.stringify(fixture.collapsedGroups))
    localStorage.setItem('home-expanded-agent-groups', JSON.stringify(fixture.expandedGroups))
    if (cfg.farStyle) localStorage.setItem('hw.home.lod.far-style', cfg.farStyle)
  } catch {}
}
function fixtureShape() {
  const projects = new Map()
  for (const a of fixture.agents) projects.set(a.projectId, a.projectName)
  const domains = [...projects].map(([id, name]) => ({ id, parentId: null, name, icon: null, description: null, projectPath: null, isActive: true, pressure: 0, momentum: 0, healthStatus: 'healthy', healthData: null, lastSignalAt: null, lastCommitAt: null, railwayProjectId: null, railwayServiceId: null, railwayEnvironmentId: null, colorId: null, iconDataUrl: null, defaultPaneKind: 'claude', createdAt: new Date(0).toISOString(), updatedAt: null }))
  const tabs = {}, tabsByDomain = {}, activeTabByDomain = {}
  for (const a of fixture.agents) {
    tabs[a.tabId] = { id: a.tabId, domainId: a.projectId, cwd: '/tmp', title: a.title, group: a.group, activePaneId: a.paneId, tree: { id: a.paneId, kind: 'leaf', sessionId: a.sessionId, paneKind: 'claude', cwd: '/tmp', title: a.title } }
    ;(tabsByDomain[a.projectId] ??= []).push(a.tabId)
  }
  const rows = () => fixture.agents.map((a) => ({ ...a, provider: 'claude', lastOutputAt: a.state === 'working' ? Date.now() : Date.now() - 3600_000, activity: { latest: null, active: [], availability: 'available', historyLimited: false, compaction: null } }))
  return { domains, snapshot: { tabs, tabsByDomain, activeTabByDomain }, rows }
}
const fx = fixture ? fixtureShape() : null
let scrollbackCache
function scrollbackText(maxBytes) {
  if (scrollbackCache === undefined) {
    const line = (i) => `\x1b[38;5;${(i % 200) + 16}m⏺\x1b[0m Bash(npx vitest run src/renderer/views/home --maxWorkers=2) \x1b[2m· step ${i}\x1b[0m\r\n  ⎿  \x1b[32m✓\x1b[0m home-layout ${i % 97} passed (${i % 13} ms)\r\n`
    const target = (cfg.scrollbackMB ?? 0) * 1048576, parts = []
    for (let i = 0, n = 0; n < target; i++) { const l = line(i); parts.push(l); n += l.length }
    scrollbackCache = parts.join('')
  }
  return maxBytes && scrollbackCache.length > maxBytes ? scrollbackCache.slice(-maxBytes) : scrollbackCache
}
// 334: an anonymised capture's interactions and runs, with their ages re-anchored to now.
function fixtureInteractions() {
  const now = Date.now()
  return (fixture.interactions ?? []).map(({ ageMs, updatedAgeMs, ...x }) => ({ ...x, at: now - ageMs, updatedAt: now - (updatedAgeMs ?? ageMs) }))
}
function fixtureRuns() {
  const now = Date.now()
  return (fixture.runs ?? []).map(({ startedAgeMs, finished, ...r }) => ({ ...r, startedAt: startedAgeMs == null ? undefined : now - startedAgeMs, activityCheckedAt: now,
    ...(finished ? { finished: { ok: finished.ok, reason: finished.reason, at: now - finished.ageMs } } : {}) }))
}
// 334 rig scenes: change the fixture fleet between polls (status change, arrival, wake).
const tabListeners = new Set()
if (fx) ipcRenderer.on('h:mutate', (_e, m) => {
  if (m.op === 'state') { const a = fixture.agents.find((x) => x.paneId === m.paneId); if (a) a.state = m.state }
  if (m.op === 'arrive') {
    const a = m.agent
    fixture.agents.push(a)
    fx.snapshot.tabs[a.tabId] = { id: a.tabId, domainId: a.projectId, cwd: '/tmp', title: a.title, group: a.group, activePaneId: a.paneId, tree: { id: a.paneId, kind: 'leaf', sessionId: a.sessionId, paneKind: 'claude', cwd: '/tmp', title: a.title } }
    ;(fx.snapshot.tabsByDomain[a.projectId] ??= []).push(a.tabId)
    for (const cb of tabListeners) try { cb(fx.snapshot) } catch {}
  }
})

const overrides = {
  listDomains: async () => fx ? fx.domains : fleet.domains,
  tabs: {
    snapshot: async () => fx ? fx.snapshot : fleet.snapshot,
    get: async (id) => (fx ? fx.snapshot : fleet.snapshot).tabs[id] ?? null,
    onChange: (cb) => { tabListeners.add(cb); return () => tabListeners.delete(cb) },
  },
  settings: {
    get: async () => ({
      railway: { hasToken: false, hasWebhookSecret: false },
      general: { scanRoot: null, codexAutoReview: false, agentApprovals: {} },
      notifications: { nativeEnabled: false, minSeverity: 'warn', muteAll: true },
      ui: { recentVisibleRows: 8, revealActiveInProjects: true, revealActiveInRecent: true, recentSort: 'activity', projectsSort: 'activity', recentSortReversed: false, projectsSortReversed: false, showGroupsInTabStrip: true },
      session: { lastFocusedDomainId: 'dom-0' },
      performance: { liveAgentBudget: 16, idleSuspendMinutes: 30, scrollbackMB: 16 },
    }),
  },
  agentPanes: async () => fx ? fx.rows() : paneRows(),
  ...(wire ? { agentPanesPoll: async (since) => wire.packAgentPanes(fx ? fx.rows() : paneRows(), since) } : {}),
  agents: {
    active: async () => fleet.panes.map((p) => ({ paneId: p.paneId, tabId: p.tabId, sessionId: p.sessionId, domainId: p.domainId, title: `Agent ${p.i}`, claudeSessionId: fleet.snapshot.tabs[p.tabId].tree.claudeSessionId })),
    listRegistered: async () => [],
  },
  // Home's snapshot poll reads graph.status().runs (agentGraphs builds): without it the poll throws, Home never goes live
  // and never folds sleepers (334).
  graph: { status: async () => ({ runs: fx ? fixtureRuns() : [] }) },
  listActiveClaudeProcesses: async () => [],
  agentStateCounts: async () => ({ running: workingSet.size, blocked: 0, awaiting: 0, idle: fleet.panes.length - workingSet.size }),
  recentAgentTabs: async () => [],
  agentInteractions: async () => fx ? fixtureInteractions() : interactions(),
  // 334: like main, a running agent that has painted skips the journal replay on attach; an asleep one ('unknown') replays it.
  agentPaneState: async (sessionId) => { const a = fx ? fixture.agents.find((x) => x.sessionId === sessionId) : null; const alive = !a || a.state !== 'unknown'; return { agentProcessAlive: alive, painted: alive, state: a?.state ?? 'idle' } },
  triggerTerminalAutoCommand: async () => ({ fired: false }),
  // 334: shaped like main's reply ({ data }, honouring maxBytes), with cfg.scrollbackMB of ANSI-coloured agent output.
  readScrollback: async (_paneId, maxBytes) => ({ data: scrollbackText(maxBytes) }),
  listTerminals: async () => fleet.panes.map((p) => ({ id: p.sessionId, kind: 'claude', cwd: '/tmp' })),
  writeTerminal: (id, data) => ipcRenderer.send('h:write', { id, data, at: Date.now() }),
  typeSubmitTerminal: async () => ({ ok: true }),
  setTerminalVisible: async (id, visible) => ipcRenderer.send('h:visible', { id, visible }),
  resizeTerminal: () => {},
  perfReport: (line) => ipcRenderer.send('h:perf', line),
  onTerminalOutputForSession: (sessionId, cb) => {
    let set = outputSubscribers.get(sessionId)
    if (!set) outputSubscribers.set(sessionId, (set = new Set()))
    set.add(cb)
    return () => set.delete(cb)
  },
  onTerminalOutput: (cb) => {
    allOutput.add(cb)
    return () => allOutput.delete(cb)
  },
}

if (cfg.bridge === 'off') {
  // Legacy mode: same world, no contextBridge copying (undercounts real cost).
  require('./world.cjs').install(window, overrides)
} else {
  // Production-shaped: every call and callback crosses contextBridge, which
  // copies arguments and results between worlds like the real preload does.
  const { contextBridge } = require('electron')
  contextBridge.exposeInMainWorld('__ws', overrides)
  contextBridge.exposeInMainWorld('__harness', { fleet: { tabs: Object.keys(fleet.snapshot.tabs).length, live: fleet.panes.length, working: workingSet.size } })
}
