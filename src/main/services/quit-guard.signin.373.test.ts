import { describe, expect, it, vi } from 'vitest'
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: {} }))
vi.mock('./toast', () => ({ pushToast: () => {}, resolveIncidentNotice: () => {} }))
import { teardownNeedsAsking, teardownQuestion, type BusyAgent } from './quit-guard'
import { dialogTitle } from './agent-dialog-notice'

/**
 * 373 (369's fresh-install test, 3 of 3 quits): quitting before signing in asked "Quit Hormesis Workspace? 1 agent
 * waiting on you (its question is dropped)". The "question" was the CLI's sign-in screen; nothing is lost by quitting
 * (the agent is restored and its CLI asks again), so it is no reason to ask.
 */

const signIn = (id: string, name: string): BusyAgent => ({ sessionId: id, state: 'blocked', name, dialog: 'login' })
const prompt = (id: string, name: string): BusyAgent => ({ sessionId: id, state: 'blocked', name })
const working = (id: string, name: string): BusyAgent => ({ sessionId: id, state: 'working', name })

describe('373: a sign-in screen is not a question the quit drops', () => {
  it('only a pane on its sign-in screen: quit asks nothing', () => {
    expect(teardownNeedsAsking({ busy: [signIn('a', 'Nora C.')], alreadyConfirmed: false })).toBe(false)
  })

  it('nor does Claude\'s text-style picker, the screen before sign-in on a restored pane (rig: relaunch)', () => {
    expect(teardownNeedsAsking({ busy: [{ sessionId: 'a', state: 'blocked', name: 'Nora C.', dialog: 'theme' }], alreadyConfirmed: false })).toBe(false)
  })

  it('a real prompt still asks', () => {
    expect(teardownNeedsAsking({ busy: [prompt('a', 'Nora C.')], alreadyConfirmed: false })).toBe(true)
  })

  it('with other work to ask about, the sign-in pane is not listed', () => {
    const q = teardownQuestion([working('w', 'Lena T.'), signIn('a', 'Nora C.')], [], { intent: 'quit' })
    expect(q.detail).toContain('1 agent mid-reply')
    expect(q.detail).not.toMatch(/Nora C\.|waiting on you|question/)
  })

  it('every other startup screen keeps today\'s warning (folder trust is a real answer the brief waits behind)', () => {
    expect(teardownNeedsAsking({ busy: [{ sessionId: 'a', state: 'blocked', name: 'Nora C.', dialog: 'trust' }], alreadyConfirmed: false })).toBe(true)
  })
})

describe('373: the sign-in item names the CLI that asks', () => {
  it('Codex asks you to sign in; Claude unchanged', () => {
    expect(dialogTitle({ kind: 'login', label: 'sign in' }, '/p', 'codex')).toBe('Codex asks you to sign in')
    expect(dialogTitle({ kind: 'login', label: 'sign in' }, '/p', 'claude')).toBe('Claude asks you to sign in')
    expect(dialogTitle({ kind: 'trust', label: 'trust this folder' }, '/p', 'codex')).toBe('Codex asks to trust /p')
  })
})
