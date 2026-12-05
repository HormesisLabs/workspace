import { describe, expect, it } from 'vitest'
import type { HomeAgent } from '../home-map-model'
import { dialogKindAsk, type WorkRow } from '../home-work-model'
import { humanActions } from './human-actions'

/**
 * 373 (369's fresh-install test, screenshot 08): an agent held by its CLI's sign-in screen read "Needs you · approve" on
 * Home. main reports a dialog-held pane as `blocked` (agentStateOf: "a prompt only the human can answer") and the agent
 * row carries the dialog's kind (`dialog: 'login'`, handlers.ts agentPaneRows). The card must say what the screen asks,
 * as the Needs-you list does: "sign in".
 *
 * 416 (PM ruling, 11 Oct): the hand is exactly the Needs-you rows. The startup screen's notice is its row (the ask rides
 * on it, `dialogAsk`); a `blocked` pane with no row is a missing row (lane 415 adds the trust / sign-in notices), never a
 * hand of its own.
 */

const agent = (over: Partial<HomeAgent>): HomeAgent => ({ paneId: 'p1', sessionId: 's1', title: 'claude', displayName: 'Nora C.', state: 'blocked', projectId: 'mfp', ...over })
const screenRow = (kind: string): WorkRow => ({ id: `prompt:${kind}`, source: 'prompt', task: 'Claude needs you', ask: dialogKindAsk(kind), group: 'Needs you', state: 'Needs you', glyph: 'needs-you', owner: { paneId: 'p1', sessionId: 's1', title: 'Nora C.' } })

describe('373: a pane held by a sign-in screen is a sign-in ask on Home, never an approval', () => {
  it('Claude sign-in: kind question, ask "sign in", answered in the pane', () => {
    const [h] = humanActions({ rows: [screenRow('login')], agents: [agent({ dialog: 'login' })] })
    expect(h).toMatchObject({ kind: 'question', ask: 'sign in', verb: 'Answer in pane', paneId: 'p1' })
  })

  it('every other startup screen names itself too (trust, theme, Codex update)', () => {
    const ask = (dialog: string) => humanActions({ rows: [screenRow(dialog)], agents: [agent({ dialog })] })[0]
    expect(ask('trust')).toMatchObject({ kind: 'question', ask: 'trust folder' })
    expect(ask('theme')).toMatchObject({ kind: 'question', ask: 'pick a text style' })
    expect(ask('codex-update')).toMatchObject({ kind: 'question', ask: 'choose an update option' })
  })

  it('416: the screen with no row is not a hand (the cure is its row)', () => {
    expect(humanActions({ rows: [], agents: [agent({ dialog: 'login' })] })).toEqual([])
    expect(humanActions({ rows: [], agents: [agent({})] })).toEqual([])
  })
})
