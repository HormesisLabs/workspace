import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DELIVERY_PLUMBING_EVENTS, HEALTH_PLUMBING_CODES, plumbingSourceEvent } from '../shared/delivery-plumbing'
import { WorkspaceHealthService, type HealthSource } from './services/workspace-health/service'
import type { HealthSnapshot } from './services/workspace-health/invariants'
import type { HealthFinding } from '../shared/workspace-health'

/**
 * 282 (founder, 1 Oct: "I shouldn't get these things, how can we fix this properly?"). Two rules hold for
 * every notice that can reach the founder's toasts, status bar or Needs you:
 *
 * 1. Delivery plumbing (a brief with no receipt, a brief not taken, a message not delivered, a parked
 *    message that failed, an assignment not acknowledged) never has the founder as a recipient. It is the
 *    sending agent's (main/services/delivery-plumbing.ts `tellSender`); `pushToast` refuses it outright.
 * 2. A founder notice names its agent. "An agent" is not a name: the founder cannot tell two apart or find
 *    the one asking. An unresolved pane is named by its session (or graph node).
 *
 * Each rule is checked twice: in the source (no producer can be written that breaks it) and at runtime
 * (pushToast itself, so a producer that slips past the source check still reaches nobody / still names).
 */

const ROOT = resolve('src')
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__fixtures__') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(p)
  }
  return out
}
/** The argument text of a call whose `(` is at `open`: parens balanced, quoted strings and template literals skipped. */
function callArgs(src: string, open: number): string {
  let depth = 0, quote = ''
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

// What a delivery outcome says, in the words its producers have used (230, 201, 258, WS-027).
// 282 r2 (F5): plus the Workspace Health wording (never submitted / never started) and parked messages.
const PLUMBING_WORDS = /not delivered|did not receive|never received|never reached|brief not confirmed|unverifiable|not acknowledged|unacknowledged|has not started|brief not taken|never submitted|never started|\bparked\b/i

describe('282 guard: delivery plumbing never has founder recipients', () => {
  it('no pushToast call in main is a delivery outcome (those go to the sender through tellSender)', () => {
    const offenders: string[] = []
    for (const file of sources(join(ROOT, 'main'))) {
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(/\bpushToast\s*\(/g)) {
        const args = callArgs(src, m.index! + m[0].length - 1)
        if (PLUMBING_WORDS.test(args) || /sourceEvent:\s*['"](?:brief-not-received|delivery:)/.test(args)) {
          offenders.push(`${relative(resolve('.'), file)}:${src.slice(0, m.index).split('\n').length}`)
        }
      }
    }
    expect(offenders, 'route these through tellSender (delivery-plumbing.ts): the founder is never their recipient').toEqual([])
  })

  it('no plumbing producer claims the founder (humanRequest) for a delivery outcome', () => {
    const offenders: string[] = []
    for (const file of sources(join(ROOT, 'main'))) {
      const src = readFileSync(file, 'utf8')
      for (const event of [...DELIVERY_PLUMBING_EVENTS, 'brief-not-received']) {
        for (const m of src.matchAll(new RegExp(`(?:sourceEvent|kind):\\s*['"\`](?:delivery:)?${event}['"\`]`, 'g'))) {
          const window = src.slice(Math.max(0, m.index! - 400), m.index! + 400)
          if (/humanRequest\s*:/.test(window)) offenders.push(`${relative(resolve('.'), file)}:${src.slice(0, m.index).split('\n').length} (${event})`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('282 guard: Workspace Health never toasts the founder about delivery plumbing (r2 F1)', () => {
  it('every Health finding worded as a delivery outcome is a plumbing code (so it never toasts)', () => {
    const src = readFileSync(join(ROOT, 'main/services/workspace-health/invariants.ts'), 'utf8')
    const offenders: string[] = []
    for (const m of src.matchAll(/\bdraft\(\s*'[^']+',\s*'([^']+)'/g)) {
      const title = /title:\s*(`[^`]*`|'[^']*')/.exec(src.slice(m.index!, m.index! + 1500))?.[1] ?? ''
      if (PLUMBING_WORDS.test(title) && !(HEALTH_PLUMBING_CODES as readonly string[]).includes(m[1])) offenders.push(`${m[1]}: ${title}`)
    }
    expect(offenders, 'add the code to HEALTH_PLUMBING_CODES (shared/delivery-plumbing.ts)').toEqual([])
  })

  it('red brief-not-picked-up, input-not-received and undelivered-hold stay in the panel and never reach publisher.toast', async () => {
    const MIN = 60_000, NOW = Date.UTC(2026, 9, 1, 12), BOOT = NOW - 3 * 60 * MIN
    const pane = (paneId: string, sessionId: string) => ({ paneId, sessionId, tabId: 't-' + paneId, projectId: 'proj', group: null, title: paneId, kind: 'claude', state: 'idle', suspended: false,
      conversationId: 'c-' + paneId, spawnedAt: BOOT + MIN, agentStartedAt: BOOT + MIN, lastAgentOutputAt: NOW - 90 * MIN, lastHumanInputAt: 0, blockedSince: null, stateSince: null, transcript: null })
    const snapshot = { now: NOW, bootAt: BOOT, terminals: null, notifications: null,
      panes: [pane('np', 'ns'), pane('hp', 'hs'), pane('rp', 'rs'), { ...pane('bp', 'bs'), state: 'blocked', blockedSince: NOW - 45 * MIN }],
      runs: [{ runId: 'r1', graph: 'g', projectId: 'proj', startedAt: BOOT + MIN, finished: false, interrupted: false, lastEventAt: NOW - MIN, nodes: [
        { nodeId: 'implement', state: 'running', paneId: 'np', briefedAt: NOW - 20 * MIN },
        { nodeId: 'build', state: 'running', paneId: 'hp', briefedAt: NOW - 120 * MIN, undelivered: { at: NOW - 70 * MIN, reason: 'NOT DELIVERED' } },
      ] }],
      interactions: [{ id: 'i1', at: NOW - 20 * MIN, updatedAt: NOW - 20 * MIN, kind: 'message', status: 'pending', confirmation: 'transcript', sourceTitle: 'Lead', sourceKey: 'lead', target: { paneId: 'rp', sessionId: 'rs', title: 'rp' }, answered: false }],
    } as unknown as HealthSnapshot
    const source: HealthSource = { base: async () => ({ snapshot, errors: [] }), enrich: async () => [] }
    const toasts: HealthFinding[] = []
    const report = await new WorkspaceHealthService(source, {} as never, { publish: () => {}, toast: (x) => toasts.push(x) }, () => NOW).evaluate()
    const red = report.findings.filter((x) => x.severity === 'red').map((x) => x.code).sort()
    expect(red).toEqual(['brief-not-picked-up', 'input-not-received', 'permission', 'undelivered-hold'])
    // The founder's own blocker (a permission waiting 45 min) still toasts; the plumbing does not.
    expect(toasts.map((x) => x.code)).toEqual(['permission'])
  })
})

describe('282 guard: every founder notice names its agent', () => {
  it('no source names an agent "An agent" (an unresolved pane is named by its session)', () => {
    const offenders: string[] = []
    for (const file of sources(ROOT)) {
      const src = readFileSync(file, 'utf8')
      src.split('\n').forEach((raw, i) => {
        if (/^\s*(?:\*|\/\/|\/\*)/.test(raw)) return // prose about the rule, not a name
        const line = raw.replace(/\s\/\/ .*$/, '')
        if (/(['"`])An agent\1/.test(line) || /\?\?\s*['"`]An agent\b/.test(line)) offenders.push(`${relative(resolve('.'), file)}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})

// ── runtime: pushToast itself ────────────────────────────────────────────────
const f = vi.hoisted(() => ({ sent: [] as Array<Record<string, any>> }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, webContents: { send: (_: string, p: Record<string, any>) => f.sent.push(p) } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { getName: () => 'Workspace', getPath: () => '/tmp' },
  nativeImage: { createFromDataURL: () => ({}) },
}))
vi.mock('./services/logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }) }))
vi.mock('./services/database', () => ({ getDb: () => { throw Error('no branding') }, domains: {} }))
vi.mock('./services/agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./services/pty-manager', () => ({ ptyManager: { getAgentStates: () => ({}) } }))
vi.mock('./services/settings', () => ({ getNotificationPrefsSync: () => ({ nativeEnabled: false, minSeverity: 'info', muteAll: false, agentModes: {} }) }))
vi.mock('./services/attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (payload: unknown) => ({ payload }) }) }))
vi.mock('./services/tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'live-pty' ? { tabId: 'tab-zoe', leaf: { id: 'pane-zoe', sessionId: id, paneKind: 'claude', agentIdentity: { name: 'Zoe F.' } } } : null,
  findPaneById: () => null, getTabDisplayName: (id: string) => id === 'tab-zoe' ? 'Zoe F.' : undefined, getTabDomainId: () => undefined, get: () => undefined,
} }))

describe('282 guard (runtime): pushToast', () => {
  beforeEach(() => { f.sent.length = 0; vi.resetModules() })

  it.each(DELIVERY_PLUMBING_EVENTS)('refuses a %s notice, even one that claims the founder', async (event) => {
    const { pushToast } = await import('./services/toast')
    pushToast({ severity: 'error', title: 'did not receive its brief', ttlMs: 0,
      agentNotice: { kind: 'failure', sourceEvent: plumbingSourceEvent(event), sessionId: 'live-pty', humanRequest: { basis: 'explicit-escalation', reason: 'x' } } })
    expect(f.sent).toEqual([])
  })

  it('refuses the pre-282 producer name too (brief-not-received)', async () => {
    const { pushToast } = await import('./services/toast')
    pushToast({ severity: 'error', title: 'Zoe did not receive a message', ttlMs: 0,
      agentNotice: { kind: 'failure', sourceEvent: 'brief-not-received', sessionId: 'live-pty', humanRequest: { basis: 'explicit-escalation', reason: 'x' } } })
    expect(f.sent).toEqual([])
  })

  it('a founder permission whose pane does not resolve is named by its session, never nameless', async () => {
    const { pushToast } = await import('./services/toast')
    pushToast({ severity: 'warn', title: 'Claude needs you', detail: 'Claude needs your permission to use Bash', ttlMs: 0,
      agentNotice: { kind: 'permission', sourceEvent: 'claude-hook:notification', sessionId: 'ab12cd34-ffff', humanRequest: { basis: 'native-permission', reason: 'Native Claude permission prompt' } } })
    const sent = f.sent.at(-1)!
    expect(sent.intendedResponder).toMatchObject({ kind: 'human' })
    expect(sent.presentation?.agent?.name).toBe('Session ab12cd34')
    expect(sent.title).toMatch(/^Session ab12cd34 /)
  })

  it('a founder notice from a resolvable pane names the agent and carries its tab', async () => {
    const { pushToast } = await import('./services/toast')
    pushToast({ severity: 'warn', title: 'Claude needs you', detail: 'Claude needs your permission to use Bash', ttlMs: 0,
      agentNotice: { kind: 'permission', sourceEvent: 'claude-hook:notification', sessionId: 'live-pty', humanRequest: { basis: 'native-permission', reason: 'Native Claude permission prompt' } } })
    const sent = f.sent.at(-1)!
    expect(sent.presentation?.agent?.name).toBe('Zoe F.')
    expect(sent.source?.tabId).toBe('tab-zoe')
  })
})
