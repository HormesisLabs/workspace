import { readFileSync, readdirSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { HANDBOOK_INDEX, HANDBOOK_ROLES, handbookSections, selectGuide } from '../../shared/agent-handbook'
import { createFirstBriefLedger, handbookDir, loadHandbook } from './agent-handbook'

// The REAL handbook as it ships: resources/agent-handbook, loaded the way main loads it.
const ROOT = resolve(__dirname, '../../..')
const dir = handbookDir(ROOT)
const files = loadHandbook(dir)

describe('agent handbook as shipped', () => {
  it('has exactly the index and one file per role — no stray file the guide cannot reach', () => {
    expect(readdirSync(dir).sort()).toEqual([HANDBOOK_INDEX, ...HANDBOOK_ROLES.map((r) => `${r}.md`)].sort())
  })

  it.each(HANDBOOK_ROLES)('%s: titled, split into sections, short enough to ride in a brief', (role) => {
    const text = files.roles[role]
    const title = role[0].toUpperCase() + role.slice(1)
    expect(text.startsWith(`# ${title}\n`)).toBe(true)
    expect(handbookSections(text).length).toBeGreaterThanOrEqual(3)
    expect(text.length).toBeLessThanOrEqual(4500)
  })

  it.each(HANDBOOK_ROLES)('workspace.guide returns %s, and each of its sections on its own', (role) => {
    const whole = selectGuide(files, { role })
    expect(whole).toMatchObject({ ok: true, role })
    if (!whole.ok) return
    expect(whole.text).toBe(files.roles[role].trimEnd())
    for (const heading of whole.sections) {
      const one = selectGuide(files, { role, section: heading })
      expect(one).toMatchObject({ ok: true, section: heading })
      expect(one.ok && one.text.startsWith(`## ${heading}`)).toBe(true)
    }
  })

  it('the index names every role file', () => {
    for (const role of HANDBOOK_ROLES) expect(files.index).toContain(`\`${role}.md\``)
  })

  it('covers the rules the brief asked for, in the role that owns them', () => {
    const must: Record<string, string[]> = {
      everyone: ['workspace.toast', 'workspace.tasks.escalate', 'workspace.judge.request', "pick: [{ label: 'Two columns', artifact: 0 }", 'not "Option A"', 'workspace.agents.notify', "human's own configuration",
        "approve: false, reject: false, pick: [{", '`answered`', 'with `need`', 'workspace.secrets.request', 'workspace.agents.lastMessage', 'workspace.agents.inbox', '`replyTo`', 'workspace.agents.keepAlive'],
      lead: ['visible panes', 'Reuse an idle agent', 'independent checker', 'required fixes only', 'Relay a verdict', 'Record decisions',
        "never your CLI's built-in subagents", 'workspace.agents.find', 'workspace.openClaudePane', 'workspace.agents.promoteLead', 'workspace.lanes.create',
        'workspace.questions.list', 'workspace.approvals.list', 'workspace.accounts.capacity', 'Codex pair', 'workspace.permaAgents', 'When your build lists the `workspace.graph.*` tools'],
      worker: ['RED first', 'SHA-256', 'DELIVERY', 'workspace.tasks.escalate', 'hand-off note', 'workspace.lanes.deliver', 'workspace.resources.registerScratch', 'workspace.context.status'],
      checker: ['Hash-match', 'RED on the base and GREEN with the patch', 'never fix the author', 'Line 1 is the verdict', 'workspace.lanes.review'],
      monitor: ['Report cards', 'Cadence', 'Thresholds', 'workspace.agents.keepAlive', 'workspace.health.list'],
    }
    for (const [role, phrases] of Object.entries(must)) {
      for (const phrase of phrases) expect(files.roles[role as keyof typeof files.roles], `${role}: ${phrase}`).toContain(phrase)
    }
  })

  it('agent-to-agent channels: one rule, the same in the handbook and the MCP instructions', async () => {
    const instructionsPath = '../../../mcp-server/instructions'
    const { SERVER_INSTRUCTIONS }: { SERVER_INSTRUCTIONS: string } = await import(instructionsPath)
    const flat = (t: string) => t.replace(/\\'/g, "'").replace(/\s+/g, ' ')
    const rule = flat(files.roles.everyone)
    // Who types into whom: the exact sentences, in every surface, are pinned by agent-channels.guard.test.ts.
    expect(rule).toContain('**Who types into whom**')
    // Reports go through the final message + the agreed file; toast is the human's.
    for (const text of [rule, flat(SERVER_INSTRUCTIONS)]) expect(text).toMatch(/`workspace\.toast` is for the human, not the lead/)
    expect(rule).toContain('`workspace.memory` `publishUpdate`')
    // No role tells a worker or checker to toast or type into its lead.
    for (const role of ['worker', 'checker'] as const) {
      const text = flat(files.roles[role])
      expect(text, role).not.toMatch(/tell your lead \(`workspace\.toast`|tell your lead immediately/)
      expect(text, role).toContain('agreed output file')
    }
    // Nothing in "Reaching the human" offers queueInput as a channel.
    const reaching = selectGuide(files, { role: 'everyone', section: 'Reaching the human' })
    expect(reaching.ok && reaching.text).not.toContain('queueInput')
  })

  it("the checker's interface guidelines are scoped to Workspace's own interface", () => {
    const probes = selectGuide(files, { role: 'checker', section: 'Probes' })
    expect(probes.ok && probes.text).toMatch(/project's own design rules; when the change is to Hormesis Workspace's own interface, those are `docs\/GUIDELINES\.md`/)
  })

  it('is packaged into app.asar next to the skill', () => {
    const builder = readFileSync(resolve(ROOT, 'electron-builder.yml'), 'utf8')
    const filesBlock = builder.slice(builder.indexOf('\nfiles:'), builder.indexOf('\nasarUnpack:'))
    expect(filesBlock).toMatch(/^\s*-\s*resources\/agent-handbook\/\*\*\/\*\s*$/m)
    // Inside the asar, not unpacked: main reads it with Electron's asar-aware fs. Only the asarUnpack
    // block itself (up to the next top-level key): mac.files further down repeats the files list.
    const fromUnpack = builder.slice(builder.indexOf('\nasarUnpack:') + 1)
    const unpackBlock = fromUnpack.slice(0, fromUnpack.search(/\n[a-zA-Z]/) + 1 || undefined)
    expect(unpackBlock).toMatch(/^asarUnpack:/)
    expect(unpackBlock).not.toContain('agent-handbook')
  })
})

describe('first-brief ledger', () => {
  it('appends the role guide to the first message only, then never again', () => {
    const ledger = createFirstBriefLedger(() => files)
    ledger.arm('pty-1', 'worker')
    const first = ledger.take('pty-1', 'Implement X. Brief: /lane/BRIEF.md\n')
    expect(first?.role).toBe('worker')
    expect(first?.prompt.startsWith('Implement X. Brief: /lane/BRIEF.md\n\n--- Workspace role guide: worker')).toBe(true)
    expect(first?.prompt).toContain(files.roles.worker.trimEnd())
    expect(ledger.take('pty-1', 'second message')).toBeNull()
    expect(ledger.take('pty-never-armed', 'hello')).toBeNull()
  })

  it('untake puts an undelivered guide back (once); an unreadable handbook costs the brief nothing', () => {
    const ledger = createFirstBriefLedger(() => files)
    ledger.untake('pty-2', 'verify') // nothing taken: no-op, nothing armed
    expect(ledger.armedRole('pty-2')).toBeUndefined()
    ledger.arm('pty-2', 'checker')
    const first = ledger.take('pty-2', 'verify')!
    ledger.untake('pty-2', first.prompt)
    const second = ledger.take('pty-2', 'verify again')!
    expect(second.prompt).toContain('# Checker')
    // Delivered, then a LATER message fails: that failure must not re-arm the guide.
    ledger.untake('pty-2', 'a later plain message')
    expect(ledger.take('pty-2', 'third')).toBeNull()

    const broken = createFirstBriefLedger(() => { throw new Error('ENOENT') })
    broken.arm('pty-3', 'lead')
    expect(broken.take('pty-3', 'brief')).toBeNull()
    expect(broken.armedRole('pty-3')).toBe('lead') // still owed: the next brief tries again
  })

  it('is bounded: panes spawned and never briefed do not accumulate', () => {
    const ledger = createFirstBriefLedger(() => files)
    for (let i = 0; i < 300; i++) ledger.arm(`pty-${i}`, 'worker')
    expect(ledger.armedRole('pty-0')).toBeUndefined()
    expect(ledger.armedRole('pty-299')).toBe('worker')
  })

  it('loadHandbook fails loudly on a missing file (a packaging regression, never an empty guide)', () => {
    expect(() => loadHandbook(resolve(ROOT, 'resources', 'no-such-handbook'))).toThrow(/ENOENT/)
  })
})
