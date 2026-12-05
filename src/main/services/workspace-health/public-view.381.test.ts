import { describe, expect, it } from 'vitest'
import { EMPTY_HEALTH_REPORT, publicHealthReport, statusOf, type HealthFinding, type HealthReport } from '../../../shared/workspace-health'
import { levelOf, nextLevel, type HostProcess, type HostSample } from '../../../shared/host-governor'
import { hostChipView } from '../../../shared/host-bar'
import { evaluateInvariants, hostBar, type HealthPane, type HealthSnapshot } from './invariants'
import { filterHealthReport } from './report'
import { WorkspaceHealthService, type HealthActionHost } from './service'

/**
 * 381: what a NEW USER of the public build reads in the Health panel, produced by the real invariants over one busy
 * snapshot: the machine red, stuck and waiting agents, a restart's fallout, terminals nearly out — and, in the same
 * snapshot, everything that is Workspace's own development tooling (lane copies on a low disk, an unsigned build,
 * graphs, handoffs, retire, widgets). The public panel shows the first group in plain words and none of the second.
 */

const MIN = 60_000
const GB = 1024 ** 3
const NOW = Date.UTC(2026, 9, 8, 12, 0, 0)
const BOOT = NOW - 3 * 60 * MIN

const pane = (over: Partial<HealthPane>): HealthPane => ({
  paneId: 'p1', sessionId: 's1', tabId: 't1', projectId: 'proj', group: 'Backend', title: 'Ada', kind: 'claude',
  state: 'idle', suspended: false, conversationId: 'conv-1', spawnedAt: BOOT + 60 * MIN, agentStartedAt: BOOT + 60 * MIN,
  lastAgentOutputAt: NOW - 20 * MIN, lastHumanInputAt: 0, blockedSince: null, stateSince: null, ...over,
})

const proc = (over: Partial<HostProcess>): HostProcess => ({ pid: 1, ppid: 0, cpu: 0, rss: 0, ageSec: 60, command: 'x', cls: 'other', owner: null, ...over })
const sample: HostSample = {
  at: NOW, cores: 12, load1: 92, availableMem: 300 * 1024 ** 2, totalMem: 32 * GB, freeDisk: 15 * GB, swapUsed: 9 * GB, swapTotal: 10 * GB, memPressure: 'critical',
  counts: { chromium: 3, vitest: 2, tsc: 1, vm: 1, electron: 4, node: 20, agent: 57, other: 300 },
  top: [
    proc({ pid: 301, cpu: 310, rss: 2 * GB, comm: '/opt/homebrew/bin/node', command: 'node /Users/me/Work/shop/node_modules/.bin/vitest run --root /Users/me/Work/shop', cls: 'vitest', owner: { paneId: 'p1', tabId: 't1', title: 'Ada' } }),
    proc({ pid: 500, cpu: 60, rss: 900 * 1024 ** 2, comm: '/Applications/Chromium.app/Contents/MacOS/Chromium', command: '/Applications/Chromium.app/Contents/MacOS/Chromium --user-data-dir=/Users/me/secret-profile', cls: 'chromium' }),
  ],
  level: 'red', reasons: ['load 92 on 12 cores (red above 24)', '15 GB free on disk (red below 20 GB)'], errors: ['sysctl: ENOENT /usr/sbin/sysctl'],
}

const busy: HealthSnapshot = {
  now: NOW, bootAt: BOOT, runs: [], interactions: [], notifications: { windowMs: 60 * MIN, alerts: 90, agentAlerts: 0, unknownRecipient: 0 },
  terminals: { ptmxFds: 300, ptmxMax: 511, systemTtys: 503, livePtys: 221, spawnedPtys: 269 },
  host: { sample, level: 'red', redSince: NOW - 2 * MIN, refused: 3 },
  scratch: {
    scannedAt: NOW - MIN, freeBytes: 15 * GB, totalBytes: 926 * GB, reclaimableBytes: 9 * GB, deletableBytes: 3 * GB, sessions: 12, unregistered: 2, incomplete: false,
    reportBytes: 6 * GB, foreign: 1, pressure: 'gc', autoEnabled: false,
    preview: [{ path: '/private/tmp/hw-381-x', bytes: 2 * GB, reason: 'lane copy, idle 26 h', needsConfirm: true }],
    copies: [{ path: '/private/tmp/hw-381-x', bytes: 4 * GB, ownerName: 'Will P.', reason: 'idle 26 h', cleanable: true }],
  },
  signing: { signed: false, adhoc: true, identifier: 'Electron', teamId: null, authority: null, hardenedRuntime: false, checkedAt: NOW - MIN },
  retire: { at: NOW - MIN, enabled: false, idleMin: 45, wouldRetire: 4, kept: 2, unknown: 0, keepCounts: { lead: 2 }, names: ['Zoe'], retiredToday: 0 },
  widgets: [{ name: 'sales', projectId: 'proj', problem: 'failing', detail: 'exit 1' }],
  mapLayout: { since: NOW - 5 * MIN, attempts: 3, error: 'QuotaExceededError', bytes: 6_000_000, geometryDropped: false } as HealthSnapshot['mapLayout'],
  panes: [
    // Stuck: "working", silent for 40 min.
    pane({ paneId: 'p1', sessionId: 's1', title: 'Ada', state: 'working', lastAgentOutputAt: NOW - 40 * MIN }),
    // Stuck: never left "Starting".
    pane({ paneId: 'p2', sessionId: 's2', title: 'Ben', state: 'starting', ownsForeground: true, transcript: { turnEnded: false, lastAt: NOW - 30 * MIN, mtime: NOW - 30 * MIN } }),
    // No agent in the pane.
    pane({ paneId: 'p3', sessionId: 's3', title: 'Cy', state: 'idle', ownsForeground: false, conversationId: null }),
    // Waiting on the human for 40 min.
    pane({ paneId: 'p4', sessionId: 's4', title: 'Di', state: 'blocked', blockedSince: NOW - 40 * MIN }),
    // Cut off by the restart.
    pane({ paneId: 'p5', sessionId: 's5', title: 'Eli', state: 'idle', interrupted: { at: BOOT - MIN, reason: 'tool call open', source: 'transcript' } }),
    // Its runtime is gone (the path is evidence in the founder's wording only).
    pane({ paneId: 'p6', sessionId: 's6', title: 'Fay', capability: { state: 'runtime-unavailable', reason: 'docker context missing', hostPath: '/Users/me/.docker/run/docker.sock', checkedAt: NOW - MIN } as HealthPane['capability'] }),
  ],
}

const asFindings = (snap: HealthSnapshot): HealthFinding[] =>
  evaluateInvariants(snap).map(({ aggregate: _a, ...d }) => ({ ...d, firstSeenAt: NOW, lastSeenAt: NOW }))

const fullReport = (snap: HealthSnapshot): HealthReport => {
  const findings = asFindings(snap)
  return { ...EMPTY_HEALTH_REPORT, evaluatedAt: NOW, findings, status: statusOf(findings), counts: { red: 0, amber: findings.length }, host: hostBar(snap) }
}

const textOf = (r: HealthReport): string => JSON.stringify({
  findings: r.findings.map((f) => ({ title: f.title, detail: f.detail, evidence: f.evidence, actions: f.actions.map((a) => a.label), subject: f.subject.label })),
  host: r.host, errors: r.sourceErrors,
})

describe('381: the public Health panel over a busy snapshot', () => {
  const full = fullReport(busy)
  const pub = publicHealthReport(full)
  const invariants = (r: HealthReport) => [...new Set(r.findings.map((f) => f.invariant))].sort()

  it('the fixture exercises both groups (the full report has the development-only findings too)', () => {
    expect(invariants(full)).toEqual(['auto-retire', 'blocked-on-human', 'code-signing', 'host-load', 'map-layout', 'notification-noise', 'restart-fallout', 'scratch-disk', 'stuck-state', 'terminal-budget', 'widget-sources'])
    expect(full.findings.some((f) => f.actions.some((a) => a.kind === 'scratch-gc' || a.kind === 'scratch-clean-copies'))).toBe(true)
  })

  it('shows host load, stuck and waiting agents, restart fallout and terminals — and nothing else', () => {
    expect(invariants(pub)).toEqual(['blocked-on-human', 'host-load', 'restart-fallout', 'stuck-state', 'terminal-budget'])
    expect(pub.findings.map((f) => f.code).sort()).toEqual([
      'agent-not-running', 'overloaded', 'pane-interrupted', 'permission', 'ptmx-budget', 'ptmx-leak', 'runtime-unavailable', 'starting-too-long', 'working-no-output',
    ])
  })

  it('offers no action that deletes or closes anything; changes still dry-run first', () => {
    const kinds = [...new Set(pub.findings.flatMap((f) => f.actions.map((a) => a.kind)))].sort()
    expect(kinds).toEqual(['continue-interrupted', 'open-pane', 'reevaluate', 'restart-app'])
    // The founder's terminal finding offers the idle-pane close; the public one does not.
    expect(full.findings.find((f) => f.code === 'ptmx-budget')!.actions.map((a) => a.kind)).toEqual(['archive-idle', 'restart-app'])
    expect(pub.findings.find((f) => f.code === 'ptmx-budget')!.actions.map((a) => a.kind)).toEqual(['restart-app'])
    for (const a of pub.findings.flatMap((f) => f.actions)) {
      if (a.kind === 'continue-interrupted' || a.kind === 'restart-app') expect(a.mutates, a.kind).toBe(true)
    }
  })

  it('reads in plain words: no lanes, rigs, founder, harness, internal ticket codes or tool names', () => {
    const text = textOf(pub)
    expect(text).not.toMatch(/\blanes?\b|\brigs?\b|founder|harness|janitor|\bGC\b|scratch|\(D\d+|D2\d|ptmx|PTY|posix_spawnp|node-pty|workspace\.[a-z]+\.|userData|coordinator/i)
  })

  it('leaks no path: neither a process argument, a copy, a socket nor a failed read', () => {
    const text = textOf(pub)
    expect(text).not.toMatch(/\/Users\/|\/private\/|\/Applications\/|\/usr\/|\/dev\/|secret-profile|docker\.sock|hw-381/)
    // …while the founder's report does carry them (the fixture is not vacuous).
    expect(textOf(full)).toMatch(/\/private\/tmp\/hw-381-x/)
    expect(textOf(full)).toMatch(/docker\.sock/)
  })

  it('host load says what Workspace does about it and names the busiest programs without their arguments', () => {
    const f = pub.findings.find((x) => x.invariant === 'host-load')!
    expect(f.severity).toBe('red')
    expect(f.title).toBe('This Mac is overloaded: load 92 on 12 cores (red above 24)')
    expect(f.detail).toMatch(/holds back new test and build commands/)
    expect(f.evidence).toEqual([
      'load 92 on 12 cores (red above 24)',
      '15 GB free on disk (red below 20 GB)',
      'node · 310% CPU · 2048 MB · pane “Ada”',
      'Chromium · 60% CPU · 900 MB · outside Workspace',
    ])
    expect(f.actions).toEqual([expect.objectContaining({ kind: 'open-pane', label: 'Open “Ada”' })])
  })

  it('the pill counts what the panel lists', () => {
    expect(pub.counts.red + pub.counts.amber).toBe(pub.findings.length)
    expect(pub.status).toBe('red')
  })
})

// r2 + r3 (Codex reviews): through the real hostBar → publicHealthReport path, the public name of a program comes
// from its executable (`comm`) and nothing on its command line reaches the Evidence lines or the Host hover; a red
// that outlasts a healthy sample never reads "undefined".
describe('381 r3: public process names come from the executable; recovery has its own wording', () => {
  const withTop = (comm: string | undefined, command: string): HealthReport =>
    publicHealthReport(fullReport({ ...busy, host: { ...busy.host!, sample: { ...sample, top: [proc({ pid: 333, cpu: 150, rss: GB, comm, command })] } } }))
  const LEAK = /confidential|private|secret|relative|\/Users|clone|https|\.rb|Contents\/MacOS/i

  it.each<[string | undefined, string, string]>([
    ['/usr/bin/git', 'git clone confidential-project', 'git'],
    ['/bin/cat', 'cat relative/private-plan.txt', 'cat'],
    ['/usr/bin/curl', 'curl https://private.example/secret', 'curl'],
    ['/usr/bin/ruby', '/usr/bin/ruby /Users/review/private.rb', 'ruby'],
    // r3: a bundle path that is an ARGUMENT, relative or after an option, names nothing.
    ['/usr/bin/open', '/usr/bin/open relative/Secret Project.app/Contents/MacOS/Secret Project', 'open'],
    ['/usr/bin/du', '/usr/bin/du -sh private/Secret Project.app/Contents/MacOS/Secret Project', 'du'],
    // A real bundle with spaces in its name, with private arguments after it.
    ['/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace', '/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace /Users/me/secret-project', 'Hormesis Workspace'],
    ['/Applications/Visual Studio Code.app/Contents/MacOS/Electron', '/Applications/Visual Studio Code.app/Contents/MacOS/Electron /Users/me/secret-repo', 'Visual Studio Code'],
    // No executable, or one that cannot be trusted: a generic label, never text from the command line.
    [undefined, 'git clone confidential-project', 'a program'],
    [undefined, '/usr/bin/open relative/Secret Project.app/Contents/MacOS/Secret Project', 'a program'],
    ['postgres: alice secretdb idle', 'postgres -D /Users/me/private/pgdata', 'a program'],
    ['/Users/me/My Private Tools/bin/x', '/Users/me/My Private Tools/bin/x --secret', 'a program'],
  ])('comm %s, command %s → %s in the report, Evidence and the Host hover', (comm, command, name) => {
    const pub = withTop(comm, command)
    expect(pub.host!.top?.[0]?.name).toBe(name)
    const evidence = pub.findings.find((f) => f.invariant === 'host-load')!.evidence
    expect(evidence[2]).toMatch(new RegExp(`^${name} · 150% CPU · 1024 MB · (outside Workspace|Workspace itself)$`))
    const hover = hostChipView(pub.host!).title
    expect(hover).toContain(`top: ${name} 150% CPU`)
    // Nothing of the command line anywhere in the public host bar or the host-load finding.
    const host = pub.findings.find((f) => f.invariant === 'host-load')!
    expect(`${hover}\n${JSON.stringify(pub.host)}\n${JSON.stringify(host)}`).not.toMatch(LEAK)
  })

  it('the founder keeps the richer command; only the public view drops it', () => {
    const full = fullReport({ ...busy, host: { ...busy.host!, sample: { ...sample, top: [proc({ pid: 333, cpu: 150, rss: GB, comm: '/usr/bin/git', command: 'git clone confidential-project' })] } } })
    expect(full.host!.top?.[0]?.name).toMatch(/^git clone confidential/)
    expect(full.findings.find((f) => f.invariant === 'host-load')!.evidence.join('\n')).toContain('git clone confidential-project')
  })

  it('red → first healthy sample → cleared: the sticky red says it is recovering, then the finding goes', () => {
    const healthy: HostSample = { ...sample, load1: 2, availableMem: 16 * GB, freeDisk: 200 * GB, level: 'green', reasons: [], errors: [] }
    expect(levelOf(healthy)).toEqual({ level: 'green', reasons: [] })
    // Sample 1 under the limits: the governor keeps red (HOST_CLEAR_SAMPLES = 2).
    const first: HealthSnapshot = { ...busy, host: { sample: healthy, level: nextLevel('red', healthy.level, 1), redSince: NOW - 2 * MIN, refused: 3 } }
    expect(first.host!.level).toBe('red')
    const full = fullReport(first)
    const f = publicHealthReport(full).findings.find((x) => x.invariant === 'host-load')!
    expect(f.title).toBe('This Mac is recovering from overload')
    expect(f.detail).toMatch(/last reading is back to normal/)
    expect(f.detail).not.toMatch(/stop or pause/i)
    expect(`${f.title} ${f.detail} ${f.evidence.join(' ')}`).not.toMatch(/undefined/)
    // The founder's wording has no "undefined" either.
    expect(JSON.stringify(full.findings.find((x) => x.invariant === 'host-load'))).not.toMatch(/undefined/)
    // Sample 2: green, no finding.
    const second: HealthSnapshot = { ...busy, host: { sample: healthy, level: nextLevel('red', healthy.level, 2), redSince: null, refused: 0 } }
    expect(second.host!.level).toBe('green')
    expect(publicHealthReport(fullReport(second)).findings.some((x) => x.invariant === 'host-load')).toBe(false)
  })
})

describe('381: many stuck panes collapse into one public line', () => {
  it('a group of plain findings is itself plain', () => {
    const many: HealthSnapshot = { ...busy, host: null, scratch: null, terminals: null, signing: null, retire: null, widgets: null, mapLayout: null, notifications: null,
      panes: Array.from({ length: 7 }, (_, i) => pane({ paneId: `q${i}`, sessionId: `qs${i}`, title: `Agent ${i}`, state: 'working', lastAgentOutputAt: NOW - 40 * MIN })) }
    const pub = publicHealthReport(fullReport(many))
    expect(pub.findings).toHaveLength(1)
    expect(pub.findings[0].title).toBe('7 panes "working" with no output')
    expect(pub.findings[0].evidence).toHaveLength(7)
    expect(textOf(pub)).not.toMatch(/lifecycle|\(D\d+/)
  })
})

describe('381: the service keeps the plain wording and the tool report drops it', () => {
  it('report() carries `plain` for the projection; filterHealthReport (API / MCP) returns the unchanged founder wording without it', async () => {
    const source = { base: async () => ({ snapshot: structuredClone({ ...busy, mapLayout: null }), errors: [] as string[] }), enrich: async () => [] as string[] }
    const svc = new WorkspaceHealthService(source, {} as HealthActionHost, { publish: () => undefined, toast: () => undefined }, () => NOW)
    const report = await svc.evaluate()
    const stuck = report.findings.find((f) => f.code === 'working-no-output')!
    expect(stuck.plain?.detail).toMatch(/printed nothing/)
    expect(report.findings.find((f) => f.invariant === 'scratch-disk')?.plain).toBeUndefined()

    const tool = filterHealthReport(report, {}) as { findings: HealthFinding[]; counts: HealthReport['counts'] }
    expect(tool.findings).toHaveLength(report.findings.length)
    expect(tool.counts).toEqual(report.counts)
    expect(tool.findings.every((f) => !('plain' in f))).toBe(true)
    expect(tool.findings.find((f) => f.code === 'working-no-output')!.detail).toBe(stuck.detail)
  })
})

describe('571: Restart is the founder\'s (PM ruling, 7 Nov: the public alpha stays a step behind)', () => {
  const snapshot = (): HealthSnapshot => ({ ...busy, panes: [
    pane({ paneId: 'up', sessionId: 's-up', title: 'Up', ownsForeground: true, liveness: { liveness: 'stuck', cause: 'no-session', detail: 'the agent has been up for 40 min and still owns no conversation', relaunchable: true } }),
    pane({ paneId: 'gone', sessionId: 's-gone', title: 'Gone', liveness: { liveness: 'exited', cause: 'agent-exited', detail: 'the agent process is gone', relaunchable: true } }),
  ] })
  const findings = (r: ReturnType<typeof publicHealthReport>) => r.findings.filter((f) => f.code === 'agent-not-running')

  it('a founder build offers Restart on each pane with no working agent', () => {
    const full = fullReport(snapshot())
    expect(findings(full)).toHaveLength(2)
    for (const f of findings(full)) expect(f.actions[0].kind).toBe('restart-agent')
  })

  it('the public panel keeps the finding without Restart, and its words promise nothing it lacks', () => {
    const pub = publicHealthReport(fullReport(snapshot()))
    expect(findings(pub)).toHaveLength(2)
    for (const f of findings(pub)) {
      expect(f.actions.map((a) => a.kind)).not.toContain('restart-agent')
      expect(f.detail).not.toMatch(/\bRestart\b/)
    }
  })

  it('so does the group of many', () => {
    const many: HealthSnapshot = { ...busy, panes: Array.from({ length: 6 }, (_, i) => pane({ paneId: `p${i}`, sessionId: `s${i}`, title: `P${i}`, ownsForeground: true, liveness: { liveness: 'stuck', cause: 'no-session', detail: 'up, no conversation', relaunchable: true } })) }
    const group = findings(publicHealthReport(fullReport(many)))
    expect(group).toHaveLength(1)
    expect(group[0].detail).not.toMatch(/\bRestart\b/)
  })
})
