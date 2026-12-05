import { describe, expect, it } from 'vitest'
import type { HostBar } from './host-bar'
import { hostChipView } from './host-bar'
import { programName, UNNAMED_PROGRAM } from './host-governor'
import { EMPTY_HEALTH_REPORT, PUBLIC_HEALTH_ACTION_KINDS, publicHealthReport, statusOf, type HealthFinding, type HealthReport } from './workspace-health'

/**
 * 381 (founder card 64fc6ac6, 8 Oct): host health ships in the public build. What a public build's renderer receives
 * is `publicHealthReport(report)`: only findings that carry `plain` wording, in that wording, with actions from the
 * public allowlist, and a host bar with no path and no cleanup figures. The founder's report is never changed.
 */

const GB = 1024 ** 3
const NOW = Date.UTC(2026, 9, 8, 12, 0, 0)

const finding = (over: Partial<HealthFinding>): HealthFinding => ({
  id: 'stuck-state:working-no-output:s1', invariant: 'stuck-state', code: 'working-no-output', severity: 'amber',
  title: 'Ada reads "working" with no output for 40m', detail: 'A working state with a silent pane is usually a lifecycle event that never arrived.',
  evidence: ['last agent output 11:20Z'], subject: { paneId: 'p1', label: 'Ada' }, since: NOW - 40 * 60_000, firstSeenAt: NOW, lastSeenAt: NOW,
  actions: [
    { id: 'reevaluate:s1', kind: 'reevaluate', label: 'Re-evaluate', mutates: false },
    { id: 'open-pane:p1', kind: 'open-pane', label: 'Jump to pane', mutates: false },
  ],
  ...over,
})

const host: HostBar = {
  level: 'red', load1: 33, cores: 12, freeDisk: 15 * GB, availableMem: 2 * GB, reclaimableBytes: 9 * GB, deletableBytes: 3 * GB,
  preview: [{ path: '/private/tmp/hw-381-x', bytes: 2 * GB, reason: 'lane copy, idle 26 h', needsConfirm: true }],
  lastRun: { at: NOW - 3_600_000, freedBytes: GB, deleted: 4 }, incomplete: false, reportBytes: 6 * GB, unchecked: 2,
  totalMem: 32 * GB, swapUsed: 9 * GB, swapTotal: 10 * GB, memPressure: 'warn',
  top: [{ name: 'node vitest run --root /Users/me', exe: 'node vitest', cpu: 310, rss: 2 * GB, where: 'pane “Ada”' }],
}

const report = (findings: HealthFinding[], over: Partial<HealthReport> = {}): HealthReport => ({
  ...EMPTY_HEALTH_REPORT, evaluatedAt: NOW, durationMs: 9, findings, status: statusOf(findings),
  counts: { red: findings.filter((f) => f.severity === 'red').length, amber: findings.filter((f) => f.severity === 'amber').length },
  host, ...over,
})

describe('381: the public projection of the Health report', () => {
  it('keeps only findings with plain wording, shows that wording, and recounts', () => {
    const stuck = finding({ plain: { detail: 'The agent shows as working but has printed nothing for a while.', evidence: ['last output 11:20 UTC'] } })
    const disk = finding({ id: 'scratch-disk:low-disk-copies:app', invariant: 'scratch-disk', code: 'low-disk-copies', severity: 'red',
      title: '15 GB free — the 2 biggest lane copies hold 8 GB', evidence: ['4 GB /private/tmp/hw-381-x — Will P.'],
      actions: [{ id: 'scratch-clean-copies', kind: 'scratch-clean-copies', label: 'Clean 2 copies (8 GB)', mutates: true, humanOnly: true }] })
    const full = report([disk, stuck])
    expect(full.status).toBe('red')

    const pub = publicHealthReport(full)
    expect(pub.findings.map((f) => f.id)).toEqual([stuck.id])
    expect(pub.status).toBe('amber')
    expect(pub.counts).toEqual({ red: 0, amber: 1 })
    expect(pub.findings[0].detail).toBe('The agent shows as working but has printed nothing for a while.')
    expect(pub.findings[0].evidence).toEqual(['last output 11:20 UTC'])
    expect(pub.findings[0].title).toBe(stuck.title)
    expect(pub.findings[0]).not.toHaveProperty('plain')
    // The founder's report is untouched.
    expect(full.findings).toHaveLength(2)
    expect(full.findings[1].detail).toContain('lifecycle event')
  })

  it('a plain title replaces the title when given', () => {
    const f = finding({ invariant: 'host-load', code: 'overloaded', plain: { title: 'This Mac is overloaded', detail: 'd', evidence: [] } })
    expect(publicHealthReport(report([f])).findings[0].title).toBe('This Mac is overloaded')
  })

  it('never passes on an action that deletes: only kinds on the public allowlist survive, relabelled plainly', () => {
    expect([...PUBLIC_HEALTH_ACTION_KINDS].sort()).toEqual(['continue-interrupted', 'open-pane', 'reevaluate', 'restart-app', 'restart-hung', 'trust-folder'])
    const f = finding({
      plain: { detail: 'd', evidence: [] },
      actions: [
        { id: 'reevaluate:s1', kind: 'reevaluate', label: 'Re-evaluate', mutates: false },
        { id: 'scratch-gc', kind: 'scratch-gc', label: 'Run GC now (3 GB)', mutates: true, humanOnly: true },
        { id: 'scratch-clean-copies', kind: 'scratch-clean-copies', label: 'Clean 2 copies', mutates: true, humanOnly: true },
        { id: 'retire-now', kind: 'retire-now', label: 'Retire 3 now', mutates: true, humanOnly: true },
        { id: 'graph-resume:r1', kind: 'graph-resume', label: 'Resume run', mutates: true },
        { id: 'archive-idle', kind: 'archive-idle', label: 'Archive idle panes', mutates: true },
        { id: 'restart-app', kind: 'restart-app', label: 'Restart Workspace', mutates: true, humanOnly: true },
      ],
    })
    const actions = publicHealthReport(report([f])).findings[0].actions
    expect(actions.map((a) => a.kind)).toEqual(['reevaluate', 'restart-app'])
    expect(actions[0].label).toBe('Check again')
    // A change still dry-runs first: `mutates` is what makes the panel ask for Confirm.
    expect(actions[1]).toMatchObject({ mutates: true, humanOnly: true })
  })

  it('the host bar carries no path, no cleanup figures and process names without arguments', () => {
    const pub = publicHealthReport(report([]))
    expect(pub.host).toMatchObject({ plain: true, level: 'red', load1: 33, freeDisk: 15 * GB, swapUsed: 9 * GB, preview: [], lastRun: null, reclaimableBytes: 0, deletableBytes: 0, reportBytes: 0, unchecked: 0 })
    expect(pub.host!.top).toEqual([{ name: 'node vitest', cpu: 310, rss: 2 * GB, where: 'pane “Ada”' }])
    expect(JSON.stringify(pub.host)).not.toMatch(/\/private|\/Users|lane/)
    const title = hostChipView(pub.host!).title
    expect(title).toContain('load 33 on 12 cores')
    expect(title).toContain('15 GB free on disk')
    expect(title).toContain('node vitest 310% CPU')
    expect(title).not.toMatch(/janitor|df Avail|reap|\/Users/)
    // The founder's title keeps its janitor line.
    expect(hostChipView(host).title).toMatch(/janitor: last run/)
  })

  it('r3: a consumer with no exe name is "a program"; nothing is taken from its command', () => {
    const pub = publicHealthReport(report([], { host: { ...host, top: [{ name: 'open relative/Secret Project.app/Contents/MacOS/Secret Project', cpu: 9, rss: GB, where: 'outside Workspace' }] } }))
    expect(pub.host!.top![0].name).toBe('a program')
    expect(JSON.stringify(pub.host)).not.toMatch(/open|Secret|relative/)
  })

  it('source errors become a count, never their text', () => {
    const pub = publicHealthReport(report([], { sourceErrors: ['lsof: ENOENT /private/tmp/x', 'code signing: spawn failed'] }))
    expect(pub.sourceErrors).toEqual(['2 checks could not be read this time'])
    expect(publicHealthReport(report([])).sourceErrors).toEqual([])
  })

  it('a report with no host sample stays without one', () => {
    expect(publicHealthReport({ ...EMPTY_HEALTH_REPORT }).host).toBeNull()
  })
})

describe('381 r3: programName — the executable alone (ps comm), never the command line', () => {
  it.each([
    ['/usr/bin/git', 'git'],
    ['/usr/libexec/mds_stores', 'mds_stores'],
    ['node', 'node'],
    ['-zsh', 'zsh'],
    ['/opt/homebrew/Cellar/python@3.12/3.12.4/bin/python3.12', 'python3.12'],
    ['com.apple.Virtualization.VirtualMachine', 'com.apple.Virtualization.VirtualMachine'],
    // Inside X.app/Contents/MacOS/ the name is the bundle's, spaces and all.
    ['/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace', 'Hormesis Workspace'],
    ['/Applications/Visual Studio Code.app/Contents/MacOS/Electron', 'Visual Studio Code'],
    ['/Applications/Docker.app/Contents/MacOS/com.docker.backend', 'Docker'],
    ['/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/141/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)', 'Google Chrome Helper (Renderer)'],
    ['/Users/me/Applications/Café Notes.app/Contents/MacOS/notes', 'Café Notes'],
  ])('%s → %s', (comm, name) => {
    expect(programName(comm)).toBe(name)
  })

  it.each([
    [undefined], [null], [''], ['   '],
    // A process title, or a path with a space outside a bundle: not guessed at.
    ['postgres: alice secretdb 10.0.0.4(5432) idle'],
    ['nginx: worker process'],
    ['/Users/me/My Tools/bin/x'],
    ['worker /Users/me/secret-project/thing'],
    ['/usr/bin/open relative/Secret Project'],
    ['../..'], ['/'], ['<defunct>'],
  ])('%s → "a program"', (comm) => {
    expect(programName(comm)).toBe(UNNAMED_PROGRAM)
    expect(UNNAMED_PROGRAM).toBe('a program')
  })

  it('never returns more than the limit', () => {
    expect(programName(`/usr/bin/${'x'.repeat(80)}`)).toHaveLength(40)
  })
})
