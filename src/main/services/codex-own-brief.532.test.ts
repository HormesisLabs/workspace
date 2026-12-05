import { describe, expect, it } from 'vitest'
import { OWN_BRIEF_IDLE_SETTLE_MS, OWN_BRIEF_WHY, ownBriefVerdict, type OwnBriefPane } from './codex-own-brief'

// 532 item 8: may Workspace press Enter on the brief it typed itself into a Codex composer?
const typed = { text: 'BRIEF', typedAt: 1_000, revision: 7 }
const idle = (over: Partial<OwnBriefPane> = {}): OwnBriefPane => ({
  typed, revision: 7, state: 'idle', idleAt: 2_000, turnStartedAt: 500, dialog: false, inputLive: true, ...over,
})
const at = 2_000 + OWN_BRIEF_IDLE_SETTLE_MS

describe('532 item 8 · ownBriefVerdict', () => {
  it('sends once the turn that was running has ended, and nothing reached the composer since', () => {
    expect(ownBriefVerdict('BRIEF', idle(), at)).toEqual({ act: 'send' })
  })

  it('a human edit since the typing makes it the human\'s: by input revision, by a human input, by a clear', () => {
    expect(ownBriefVerdict('BRIEF', idle({ revision: 8 }), at)).toEqual({ act: 'edited', why: OWN_BRIEF_WHY.touched })
    expect(ownBriefVerdict('BRIEF', idle({ lastHumanInputAt: 1_000 }), at)).toEqual({ act: 'edited', why: OWN_BRIEF_WHY.touched })
    expect(ownBriefVerdict('BRIEF', idle({ composerClearedAt: 1_500 }), at)).toEqual({ act: 'edited', why: OWN_BRIEF_WHY.touched })
    expect(ownBriefVerdict('BRIEF', idle({ lastHumanInputAt: 999 }), at)).toEqual({ act: 'send' })
  })

  it('no record, another text, or a typing that went wrong: never sent by Workspace', () => {
    expect(ownBriefVerdict('BRIEF', idle({ typed: undefined }), at)).toEqual({ act: 'edited', why: OWN_BRIEF_WHY.noRecord })
    expect(ownBriefVerdict('OTHER', idle(), at)).toEqual({ act: 'edited', why: OWN_BRIEF_WHY.noRecord })
    expect(ownBriefVerdict('BRIEF', idle({ typed: { ...typed, blocked: 'Codex did not take it on Enter' } }), at)).toEqual({ act: 'edited', why: 'Codex did not take it on Enter' })
  })

  it('waits while the turn runs, a dialog is up, Codex is not reading, a later turn started, or the turn just ended', () => {
    expect(ownBriefVerdict('BRIEF', idle({ state: 'working' }), at)).toEqual({ act: 'wait', why: OWN_BRIEF_WHY.running })
    expect(ownBriefVerdict('BRIEF', idle({ state: 'blocked' }), at)).toEqual({ act: 'wait', why: OWN_BRIEF_WHY.running })
    expect(ownBriefVerdict('BRIEF', idle({ idleAt: undefined }), at)).toEqual({ act: 'wait', why: OWN_BRIEF_WHY.running })
    expect(ownBriefVerdict('BRIEF', idle({ dialog: true }), at)).toEqual({ act: 'wait', why: OWN_BRIEF_WHY.dialog })
    expect(ownBriefVerdict('BRIEF', idle({ inputLive: false }), at)).toEqual({ act: 'wait', why: OWN_BRIEF_WHY.notReading })
    expect(ownBriefVerdict('BRIEF', idle({ turnStartedAt: 1_000 }), at)).toEqual({ act: 'wait', why: OWN_BRIEF_WHY.laterTurn })
    expect(ownBriefVerdict('BRIEF', idle(), at - 1)).toEqual({ act: 'wait', why: OWN_BRIEF_WHY.settling })
  })

  it('an edit outranks a wait: the human is told at once, not when the turn ends', () => {
    expect(ownBriefVerdict('BRIEF', idle({ state: 'working', revision: 9 }), at)).toEqual({ act: 'edited', why: OWN_BRIEF_WHY.touched })
  })
})

it('540: positive first-prompt proof replaces a prior turn, but never the composer/input guards', () => {
  const first = idle({ firstPrompt: true, state: 'working', idleAt: undefined, turnStartedAt: undefined })
  expect(ownBriefVerdict('BRIEF', first, at)).toEqual({ act: 'send' })
  for (const override of [{ revision: 8 }, { lastHumanInputAt: typed.typedAt }, { typed: undefined }]) {
    expect(ownBriefVerdict('BRIEF', { ...first, ...override }, at).act).toBe('edited')
  }
  for (const override of [{ dialog: true }, { inputLive: false }, { state: 'blocked' }, { state: 'awaiting' }, { turnStartedAt: typed.typedAt }]) {
    expect(ownBriefVerdict('BRIEF', { ...first, ...override }, at).act).toBe('wait')
  }
  expect(ownBriefVerdict('BRIEF', { ...first, firstPrompt: false }, at).act).toBe('wait')
})
