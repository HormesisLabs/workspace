import { describe, expect, it, vi } from 'vitest'
import { PUBLIC_HEALTH_ACTION_KINDS } from '../../../shared/workspace-health'
import { createHealthActions, type HealthActionDeps } from './actions'
import { blockedOnHuman, type HealthPane, type HealthSnapshot } from './invariants'

const MIN = 60_000
const NOW = Date.UTC(2026, 10, 5, 18, 0, 0)

const pane = (over: Partial<HealthPane> = {}): HealthPane => ({
  paneId: 'p1', sessionId: 's1', tabId: 't1', projectId: 'proj', group: null, title: 'Ada', kind: 'claude',
  state: 'blocked', suspended: false, conversationId: null, spawnedAt: NOW - 5 * MIN, agentStartedAt: NOW - 5 * MIN,
  lastAgentOutputAt: NOW - MIN, lastHumanInputAt: 0, blockedSince: NOW - 30_000, stateSince: null, ...over,
})
const snap = (panes: HealthPane[]): HealthSnapshot => ({ now: NOW, bootAt: NOW - 60 * MIN, panes, runs: [], interactions: [], terminals: null, notifications: null })
const trust = (answerable: boolean, folder: string | null = '/w/p') => ({ trustPrompt: { answerable, folder } })

describe('577: Health shows a folder-trust prompt that got past the pre-trust', () => {
  it('at once, with Trust first, for that folder', () => {
    const [f, ...rest] = blockedOnHuman(snap([pane(trust(true))]))
    expect(rest).toEqual([])
    expect(f).toMatchObject({ code: 'folder-trust-prompt', severity: 'amber', title: 'Waiting on a folder-trust prompt: Ada', subject: { paneId: 'p1', sessionId: 's1' } })
    expect(f.detail).toBe('The agent can’t start until this prompt is answered. Trust answers it for /w/p only.')
    expect(f.evidence).toContain('folder /w/p')
    expect(f.actions.map((a) => a.kind)).toEqual(['trust-folder', 'open-pane'])
  })
  it('Trust runs on the click, only for the human, and only on this pane', () => {
    const action = blockedOnHuman(snap([pane(trust(true))]))[0].actions[0]
    expect(action).toMatchObject({ label: 'Trust', mutates: true, humanOnly: true, oneClick: true, params: { sessionId: 's1' } })
  })
  it('a screen Workspace can\'t identify gets no Trust: only the way to the pane', () => {
    const [f] = blockedOnHuman(snap([pane(trust(false))]))
    expect(f.actions.map((a) => a.kind)).toEqual(['open-pane'])
    expect(f.actions[0].label).toBe('Answer in pane')
    expect(f.detail).toMatch(/can’t identify the screen/)
  })
  it('replaces the generic line: one finding per pane, whatever the prompt\'s age', () => {
    const out = blockedOnHuman(snap([pane({ ...trust(true), blockedSince: NOW - 40 * MIN })]))
    expect(out.map((f) => f.code)).toEqual(['folder-trust-prompt'])
    expect(out[0].severity).toBe('amber')
  })
  it('a pane with no trust prompt reads as before', () => {
    expect(blockedOnHuman(snap([pane({ blockedSince: NOW - 7 * MIN })])).map((f) => f.code)).toEqual(['permission'])
  })
  it('without a folder it still says what is waiting', () => {
    const [f] = blockedOnHuman(snap([pane(trust(true, null))]))
    expect(f.detail).toBe('The agent can’t start until this prompt is answered. Trust answers it for this folder only.')
  })
  it('its Trust survives the public view: a stranger\'s build needs it most', () => {
    const [f] = blockedOnHuman(snap([pane(trust(true))]))
    expect(f.plain).toBeTruthy()
    expect(PUBLIC_HEALTH_ACTION_KINDS.has(f.actions[0].kind)).toBe(true)
  })
})

describe('577: the Trust action', () => {
  const host = (answer?: HealthActionDeps['answerFolderTrust']) => createHealthActions({ answerFolderTrust: answer } as unknown as HealthActionDeps)

  it('a dry run presses nothing', async () => {
    const answer = vi.fn(async () => ({ ok: true as const }))
    await expect(host(answer).trustFolder('s1', false)).resolves.toMatchObject({ ok: true, applied: false })
    expect(answer).not.toHaveBeenCalled()
  })
  it('applied, it answers that pane', async () => {
    const answer = vi.fn(async () => ({ ok: true as const }))
    await expect(host(answer).trustFolder('s1', true)).resolves.toMatchObject({ ok: true, applied: true })
    expect(answer).toHaveBeenCalledWith('s1')
  })
  it('a refusal comes back in the pane\'s own words', async () => {
    await expect(host(async () => ({ ok: false, why: 'No folder-trust prompt is up in this pane any more.' })).trustFolder('s1', true))
      .resolves.toMatchObject({ ok: false, applied: false, summary: 'No folder-trust prompt is up in this pane any more.' })
  })
  it('no pane named, or a build without it, does nothing', async () => {
    await expect(host(async () => ({ ok: true }) ).trustFolder('', true)).resolves.toMatchObject({ ok: false })
    await expect(host().trustFolder('s1', true)).resolves.toMatchObject({ ok: false })
  })
})
