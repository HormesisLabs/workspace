/** 667 · where a lead's routine notice goes: the project's Secretary when there is one, else nowhere (the lead keeps it). */
import { describe, expect, it } from 'vitest'
import { parsePermaAgent, type PermaAgent } from './schema'
import { handToSecretary, secretaryTarget, type SecretaryRoutePorts } from './secretary-route'
import { renderPermaTemplate } from './templates'

const tpl = renderPermaTemplate({ template: 'secretary' })
if (!tpl.ok) throw new Error(tpl.error)
const SECRETARY = tpl.value.agent

function ports(over: Partial<SecretaryRoutePorts> & { agent?: PermaAgent | null } = {}) {
  const calls: string[] = []
  const p: SecretaryRoutePorts = {
    pane: (id) => (id === 'p-lead' ? { domainId: 'd1', lead: true } : id === 'p-worker' ? { domainId: 'd1', lead: false } : id === 'p-unknown' ? { domainId: 'd1' } : id === 'p-helper' ? { domainId: 'd1', helper: true, lead: true } : id === 'p-sec' ? { domainId: 'd1', permaAgentId: 'secretary', lead: true } : id === 'p-noproj' ? { domainId: null, lead: true } : null),
    root: (d) => (d === 'd1' ? '/proj' : null),
    definition: (_root, id) => (id === 'secretary' ? (over.agent === undefined ? SECRETARY : over.agent) : null),
    bound: () => ({ sessionId: 's-sec', live: true }),
    send: async (s, t) => { calls.push(`send:${s}:${t}`); return { status: 'delivered', detail: 'hook' } },
    wake: async (root, d, id, t) => { calls.push(`wake:${root}:${d}:${id}:${t}`); return { ok: true, detail: 'spawned+briefed, typed' } },
    ...over,
  }
  return { p, calls }
}

describe('667 · secretaryTarget', () => {
  it('a lead in a project with an enabled Secretary has one', () => {
    expect(secretaryTarget(ports().p, 'p-lead')).toEqual({ root: '/proj', domainId: 'd1', id: 'secretary' })
  })
  it('none: unknown pane, no project, no definition (missing or disabled reads as null), the Secretary itself, an approvals helper', () => {
    expect(secretaryTarget(ports().p, 'p-gone')).toBeNull()
    expect(secretaryTarget(ports().p, 'p-noproj')).toBeNull()
    expect(secretaryTarget(ports({ agent: null }).p, 'p-lead')).toBeNull()
    expect(secretaryTarget(ports().p, 'p-sec')).toBeNull()
    expect(secretaryTarget(ports().p, 'p-helper')).toBeNull()
  })
  it('667c r2: only a lead has one; a worker, or a pane nobody vouches for, keeps its own notices', () => {
    expect(secretaryTarget(ports().p, 'p-worker')).toBeNull()
    expect(secretaryTarget(ports().p, 'p-unknown')).toBeNull()
  })
  it('a file named secretary.json that is some other role is not a Secretary', () => {
    const lead = parsePermaAgent({ id: 'secretary', displayName: 'X', role: 'lead', lifecycle: 'on-demand', brief: 'b' }, 'secretary').agent
    expect(secretaryTarget(ports({ agent: lead }).p, 'p-lead')).toBeNull()
  })
})

describe('667 · handToSecretary', () => {
  it('awake: the draft-safe send, and its outcome (parked stays parked)', async () => {
    const a = ports()
    expect(await handToSecretary(a.p, 'p-lead', 'x')).toEqual({ status: 'delivered', detail: 'hook' })
    expect(a.calls).toEqual(['send:s-sec:x'])
    const b = ports({ send: async () => ({ status: 'parked', detail: 'someone has typed in this pane' }) })
    expect(await handToSecretary(b.p, 'p-lead', 'x')).toMatchObject({ status: 'parked' })
  })
  it.each([[null], [{ sessionId: 's-sec', live: false }]])('asleep or never started (%j): the supervisor starts or wakes it with the text', async (bound) => {
    const a = ports({ bound: () => bound })
    expect(await handToSecretary(a.p, 'p-lead', 'x')).toEqual({ status: 'delivered', detail: 'spawned+briefed, typed' })
    expect(a.calls).toEqual(['wake:/proj:d1:secretary:x'])
  })
  it('a start that fails or throws is `failed` (the caller then sends the lines to the lead), never a silent drop', async () => {
    expect(await handToSecretary(ports({ bound: () => null, wake: async () => ({ ok: false, detail: 'no free live slot' }) }).p, 'p-lead', 'x')).toEqual({ status: 'failed', detail: 'no free live slot' })
    expect(await handToSecretary(ports({ send: async () => { throw new Error('pty gone') } }).p, 'p-lead', 'x')).toEqual({ status: 'failed', detail: 'pty gone' })
  })
  it('no Secretary: null, nothing sent', async () => {
    const a = ports({ agent: null })
    expect(await handToSecretary(a.p, 'p-lead', 'x')).toBeNull()
    expect(a.calls).toEqual([])
  })
})
