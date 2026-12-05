import { describe, expect, it } from 'vitest'
import { setupNeedOf, spawnerNote } from './agent-setup-need'
import { buildAgentList, type ActiveAgentPane, type AgentRow } from './agent-list'
import { findAgents, type TargetPane } from './agent-target'
import { parkedResponse } from './queue-input-confirm'
import { detectAgentDialog, visibleText } from './agent-dialogs'

/**
 * 415: a pane a lead spawns stops on Claude's "trust this folder" screen (or a sign-in screen). The human already gets
 * an item; the LEAD could not tell: its listing said only "blocked", and the parked reply promised a hook delivery that
 * cannot happen on such a screen. Every answer a spawner reads now carries a state it can branch on.
 */
const TRUST = { kind: 'trust' as const }
const LOGIN = { kind: 'login' as const }

describe('415: the state a spawner can branch on', () => {
  it('trust screen → needs "trust-folder" with the folder; sign-in → "sign-in"; both say only the human clears it', () => {
    const trust = setupNeedOf(TRUST, { cwd: '/work/scratch', kind: 'claude' })
    expect(trust).toMatchObject({ needs: 'trust-folder', folder: '/work/scratch' })
    expect(trust!.needsDetail).toMatch(/only the human can clear/i)
    expect(trust!.needsDetail).toMatch(/already on their Needs-you list/)
    expect(trust!.needsDetail).toContain('/work/scratch')
    const login = setupNeedOf(LOGIN, { cwd: '/work/scratch', kind: 'codex' })
    expect(login).toMatchObject({ needs: 'sign-in' })
    expect(login).not.toHaveProperty('folder')
    expect(login!.needsDetail).toMatch(/Codex/)
    expect(login!.needsDetail).toMatch(/only the human can clear/i)
  })

  it('no screen, or a screen this lane does not name, carries nothing', () => {
    expect(setupNeedOf(null, { cwd: '/p' })).toBeNull()
    expect(setupNeedOf(undefined, {})).toBeNull()
    expect(setupNeedOf({ kind: 'theme' }, { cwd: '/p' })).toBeNull()
  })

  it('never offers a way around the screen: no keystroke, no "trust it for them"', () => {
    for (const d of [TRUST, LOGIN]) {
      const text = setupNeedOf(d, { cwd: '/p', kind: 'claude' })!.needsDetail
      expect(text).toMatch(/nothing is typed into that screen/i)
      expect(text).not.toMatch(/press|send enter|--dangerously|hasTrustDialogAccepted/i)
    }
  })
})

const pane = (over: Partial<ActiveAgentPane> = {}): ActiveAgentPane => ({
  sessionId: 'pty-w', tabId: 'tab-w', paneId: 'pane-w', kind: 'claude', group: 'Backend', domainId: 'proj', claudeSessionId: null, codexSessionId: null,
  cwd: '/work/scratch', title: 'Fix engineer', tabTitle: 'Fix engineer', displayName: 'Ava W.', agentIdentity: null, lastActivityMs: 10, spawnedByPaneId: 'pane-lead',
  ...over,
} as unknown as ActiveAgentPane)
const activity = (state: string) => new Map([['pty-w', { state, lastHumanInputAt: null, lastAgentOutputAt: 5 }]]) as never

describe('415: agents.list', () => {
  const list = (need: boolean, compact = false) => buildAgentList({
    panes: [pane()], activity: activity('blocked'), selfSession: null, resolveProjectName: () => 'Orbit', now: 100,
    setupNeed: (sessionId, p) => (need && sessionId === 'pty-w' ? setupNeedOf(TRUST, { cwd: p.cwd, kind: p.kind }) : null),
    filters: { compact },
  })

  it('a row on the trust screen says needs, folder and why; other rows carry no such field', () => {
    const row = list(true).agents[0] as AgentRow
    expect(row.state).toBe('blocked')
    expect(row).toMatchObject({ needs: 'trust-folder', folder: '/work/scratch' })
    expect(row.needsDetail).toMatch(/only the human can clear/i)
    const plain = list(false).agents[0] as AgentRow
    expect(plain).not.toHaveProperty('needs')
    expect(plain).not.toHaveProperty('folder')
  })

  it('the compact line says it too', () => {
    expect(list(true, true).agents[0]).toMatch(/\| needs:trust-folder$/)
    expect(list(false, true).agents[0]).not.toMatch(/needs:/)
  })

  it('a listing built without the port is as before', () => {
    const out = buildAgentList({ panes: [pane()], activity: activity('blocked'), selfSession: null, resolveProjectName: () => null, now: 100 })
    expect(out.agents[0]).not.toHaveProperty('needs')
  })
})

describe('415: agents.find', () => {
  const target = { sessionId: 'pty-w', paneId: 'pane-w', displayName: 'Ava W.', title: 'Fix engineer', tabTitle: 'Fix engineer', group: 'Backend', domainId: 'proj', kind: 'claude', cwd: '/work/scratch' } as unknown as TargetPane
  const byFirstName = { name: target.displayName.split(' ')[0].toLowerCase() }
  it('the found row carries needs and the folder', () => {
    const { agents } = findAgents([target], byFirstName, 10, (p) => setupNeedOf(TRUST, { cwd: p.cwd, kind: p.kind }))
    expect(agents[0]).toMatchObject({ paneId: 'pane-w', needs: 'trust-folder', folder: '/work/scratch' })
  })
  it('without a screen, or without the port, the row is as before', () => {
    expect(findAgents([target], byFirstName, 10, () => null).agents[0]).not.toHaveProperty('needs')
    expect(findAgents([target], byFirstName).agents[0]).not.toHaveProperty('needs')
  })
})

describe('415: the parked queueInput reply on a setup screen', () => {
  const reason = 'Claude is showing its "trust this folder" screen in this pane, and typing would pick that screen\'s default; it is delivered once someone answers it there'
  const reply = (need: ReturnType<typeof setupNeedOf>) => parkedResponse('ix-1', 'inbox-1', { reason, waiting: 1 }, { queuePosition: 1 }, { kind: 'claude', paneId: 'pane-w' }, need) as Record<string, any>

  it('says needs + folder, that only the human can clear it, and promises NO hook delivery', () => {
    const body = reply(setupNeedOf(TRUST, { cwd: '/work/scratch', kind: 'claude' }))
    expect(body).toMatchObject({ ok: false, parked: true, needs: 'trust-folder', folder: '/work/scratch', needsHuman: true, willDeliver: true })
    expect(body.deliverOn).toEqual(['human-clears-screen'])
    expect(body.warning).toMatch(/only the human can clear/i)
    expect(body.warning).toMatch(/already on their Needs-you list/)
    expect(body.warning).toMatch(/Do not resend/)
    expect(body.warning).not.toMatch(/next tool call|wake hook|turn ends|within seconds/)
  })

  it('sign-in: the same, with no folder', () => {
    const body = reply(setupNeedOf(LOGIN, { cwd: '/work/scratch', kind: 'claude' }))
    expect(body).toMatchObject({ needs: 'sign-in', needsHuman: true })
    expect(body).not.toHaveProperty('folder')
    expect(body.warning).not.toMatch(/next tool call|wake hook/)
  })

  it('reports a Codex update menu to the spawner and parks the brief for a human', () => {
    const need = setupNeedOf({ kind: 'codex-update' }, { kind: 'codex' })
    const body = reply(need)
    expect(body).toMatchObject({ parked: true, needsHuman: true, needs: 'codex-update', deliverOn: ['human-clears-screen'] })
    expect(spawnerNote('opened', need!, { name: 'Ada', paneId: 'p' })).toContain('Codex update menu')
  })

  it('negative control: an ordinary parked reply still says when the hook hands it over', () => {
    const body = reply(null)
    expect(body).not.toHaveProperty('needs')
    expect(body.deliverOn).toEqual(['next-tool', 'turn-end', 'wake', 'click'])
    expect(body.warning).toMatch(/next tool call/)
  })
})

describe('415: what the spawner is told', () => {
  it('once when its pane lands on the screen: who, which folder, that the human has it, and not to resend', () => {
    const text = spawnerNote('opened', setupNeedOf(TRUST, { cwd: '/work/scratch', kind: 'claude' })!, { name: 'Ava W.', paneId: 'pane-w' })
    expect(text).toContain('Ava W.')
    expect(text).toContain('pane-w')
    expect(text).toContain('/work/scratch')
    expect(text).toMatch(/needs: trust-folder/)
    expect(text).toMatch(/only the human can clear/i)
    expect(text).toMatch(/do not resend/i)
    expect(text).not.toMatch(/\?/) // a note, never a question that would be filed with anyone
  })
  it('and once when it clears', () => {
    const text = spawnerNote('cleared', setupNeedOf(TRUST, { cwd: '/work/scratch', kind: 'claude' })!, { name: 'Ava W.', paneId: 'pane-w' })
    expect(text).toMatch(/Ava W\..*past/)
    expect(text).toMatch(/held messages are being delivered/i)
    expect(text).not.toMatch(/\?/)
  })
  it('r2: a screen replaced by another is one note that keeps the brief held and promises no delivery', () => {
    const trust = setupNeedOf(TRUST, { cwd: '/work/scratch', kind: 'claude' })!
    const login = setupNeedOf(LOGIN, { cwd: '/work/scratch', kind: 'claude' })!
    const text = spawnerNote('changed', login, { name: 'Ava W.', paneId: 'pane-w' }, { from: trust })
    expect(text).toMatch(/is past the "trust this folder" screen for \/work\/scratch and is now waiting on a sign-in screen \(needs: sign-in\)/)
    expect(text).toMatch(/Its brief is still held/)
    expect(text).toMatch(/only the human can clear/i)
    expect(text).not.toMatch(/being delivered|\?/)
  })
  it('r2: "cleared" while something else still holds the pane says held, not delivered', () => {
    const text = spawnerNote('cleared', setupNeedOf(TRUST, { cwd: '/work/scratch', kind: 'claude' })!, { name: 'Ava W.', paneId: 'pane-w' }, { stillHeld: true })
    expect(text).toMatch(/is past the "trust this folder" screen for \/work\/scratch, but another setup screen is up in that pane, so its messages are still held/)
    expect(text).not.toMatch(/being delivered|\?/)
  })
})

/**
 * The detector on Claude's CURRENT wording. NOT a capture: the two sentences below are the trust screen's own strings as
 * Claude Code 2.1.296 ships them (the second is a newer variant that starts lower-case and continues "Sessions started
 * here can read…"); the layout and the footer are copied from the 26 Sep capture (agent-dialogs.fixtures TRUST_DIALOG),
 * because no 2.1.296 screen could be captured without the founder's account. What this proves: the wording still
 * matches. What it does not: that 2.1.296 still draws "Enter to confirm" under it (DELIVERY: capture needed).
 */
describe('415: the detector on the current trust wording (stub screen, not a capture)', () => {
  const screen = (question: string) => `\x1b[?2004h\r\n\x1b[2G\x1b[1mAccessing\x1b[12Gworkspace:\x1b[22m\r\n\r\n\x1b[2G/work/scratch\r\n\r\n\x1b[2G${question.replace(/ /g, '\x1b[1C')}\r\n\r\n\x1b[2G\x1b[38;2;177;185;249m❯\x1b[4G1.\x1b[7GYes,\x1b[12GI\x1b[14Gtrust\x1b[20Gthis\x1b[25Gfolder\x1b[39m\r\n\x1b[4G2.\x1b[7GNo,\x1b[11Gexit\r\n\r\n\x1b[2GEnter\x1b[8Gto\x1b[11Gconfirm\x1b[19G·\x1b[21GEsc\x1b[25Gto\x1b[28Gcancel`
  it.each([
    'Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team).',
    'Quick safety check: is this a project you created or one you trust? Sessions started here can read, edit, and execute files here.',
  ])('recognised: %s', (question) => {
    expect(detectAgentDialog(visibleText(screen(question)))).toMatchObject({ kind: 'trust' })
  })
  it('the footer rule still decides: the same words without "Enter to confirm" are not a dialog (an agent quoting them)', () => {
    const quoted = screen('Quick safety check: is this a project you created or one you trust?').replace(/Enter.*$/, '')
    expect(detectAgentDialog(visibleText(quoted))).toBeNull()
  })
})
