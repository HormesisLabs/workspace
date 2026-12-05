import { describe, expect, it } from 'vitest'
import { detectAgentDialog, DialogWatch, hasDialogAnchor, readTrustScreen, visibleText } from './agent-dialogs'
import { CODEX_HOOKS_REVIEW_0172, CODEX_RESTRICTED_DIALOG_0172, CODEX_HOOKS_DETAIL, CODEX_HOOKS_DIALOG, CODEX_HOOKS_LIST, CODEX_RESTRICTED_DIALOG, CODEX_TRUST_DIALOG, TRUST_DIALOG } from './agent-dialogs.fixtures'

const claudeSeen = visibleText(TRUST_DIALOG)
const codexSeen = visibleText(CODEX_TRUST_DIALOG)
/** What the mirror shows once the selection moved: only the marker changes rows. */
const claudeOnYes = claudeSeen.replace('❯no,exit', 'no,exit').replace('yes,itrustthisfolder', '❯yes,itrustthisfolder')

describe('577: Codex\'s folder prompt is a dialog', () => {
  it('its real capture is recognised, so nothing is typed into it: a brief\'s Enter would be "Trust and continue"', () => {
    expect(detectAgentDialog(codexSeen)).toEqual({ kind: 'trust', label: 'trust this folder' })
  })
  it('the watch finds it from chunks, however they are cut', () => {
    const watch = new DialogWatch()
    const cut = Math.floor(CODEX_TRUST_DIALOG.length / 2)
    expect(watch.feed(CODEX_TRUST_DIALOG.slice(0, cut), 1).opened).toBeUndefined()
    expect(watch.feed(CODEX_TRUST_DIALOG.slice(cut), 2).opened?.kind).toBe('trust')
  })
  it('0.172 offers Back to Agent Command Center and still holds the brief', () => {
    const screen = 'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.\n'
      + '› 1. Trust and continue\n  2. Back to Agent Command Center\nenter continue · esc back'
    expect(new DialogWatch().feed(screen, 1).opened?.kind).toBe('trust')
  })
  it('its footer is an anchor, so the cheap pre-check lets it through', () => {
    expect(hasDialogAnchor(codexSeen)).toBe(true)
  })
  it.each([
    ['the heading alone', 'Trust this folder? Codex can read, edit, and run files here'],
    ['the option alone', '1. Trust and continue'],
    ['the footer alone', 'enter continue · esc quit'],
    ['an agent reading the lines in the wrong order', 'enter continue · esc quit\n1. Trust and continue\nTrust this folder? Codex can read, edit, and run files here'],
  ])('%s holds nothing', (_name, text) => {
    expect(detectAgentDialog(visibleText(text))).toBeNull()
  })
  it('an agent\'s long answer that merely spans the lines holds nothing', () => {
    expect(detectAgentDialog(visibleText(`Trust this folder? Codex can read, edit, and run files here ${'x'.repeat(1500)} 1. Trust and continue enter continue · esc quit`))).toBeNull()
  })
  it('the update menu\'s own footer is not this one', () => {
    expect(detectAgentDialog(visibleText('Update available!\nSkip until next version\nenter continue · esc skip'))?.kind).toBe('codex-update')
  })
})

describe('577: readTrustScreen identifies a screen, or says it can\'t', () => {
  it('Claude, as drawn: "No, exit" is selected, and the folder is the one it names', () => {
    expect(readTrustScreen(claudeSeen)).toEqual({ provider: 'claude', folder: '/private/tmp/hw-223-qa/proj-alpha', yesSelected: false })
  })
  it('Claude after Down: the yes is selected', () => {
    expect(readTrustScreen(claudeOnYes)?.yesSelected).toBe(true)
  })
  it('Codex, as drawn: its yes is the default', () => {
    expect(readTrustScreen(codexSeen)).toEqual({ provider: 'codex', folder: null, yesSelected: true })
  })
  it('Codex with its selection on Quit', () => {
    expect(readTrustScreen(codexSeen.replace('›1.trustandcontinue', '1.trustandcontinue'))?.yesSelected).toBe(false)
  })
  it.each([
    ['nothing', ''],
    ['Claude without its options', claudeSeen.replace('yes,itrustthisfolder', '')],
    ['Claude without its footer', claudeSeen.replace('entertoconfirm', '')],
    ['Claude without its folder line', claudeSeen.replace('accessingworkspace:', '')],
    ['Codex without its footer', codexSeen.replace('entercontinue·escquit', '')],
    ['Antigravity\'s prompt, which is a trust dialog nobody may answer for', visibleText('Do you trust the contents of this project?\nAntigravity CLI requires permission\nYes, I trust this folder\nNo, exit\nnavigate · enter confirm')],
    ['some other Claude dialog', visibleText('Do you want to use this API key?\n1. Yes\n2. No\nEnter to confirm · Esc to cancel')],
  ])('%s is not identified', (_name, text) => {
    expect(readTrustScreen(text)).toBeNull()
  })
})

describe('577: DialogWatch.trustScreen reads the display, only while a trust dialog is up', () => {
  const up = (shown: DialogWatch['shown']): DialogWatch => {
    const watch = new DialogWatch()
    watch.shown = shown
    watch.feed(TRUST_DIALOG, 1)
    return watch
  }
  it('from the mirror', () => {
    expect(up(() => claudeOnYes).trustScreen?.yesSelected).toBe(true)
  })
  it('a mirror behind the output proves nothing', () => {
    expect(up(() => ({ text: claudeOnYes, behind: true })).trustScreen).toBeNull()
  })
  it('no mirror, nothing identified', () => {
    expect(up(() => null).trustScreen).toBeNull()
    expect(up(null).trustScreen).toBeNull()
  })
  it('another dialog is not this one, whatever the mirror says', () => {
    const watch = new DialogWatch()
    watch.shown = () => claudeSeen
    expect(watch.trustScreen).toBeNull()
    watch.feed(visibleText('Do you want to use this API key?') + ' Enter to confirm', 1)
    expect(watch.current?.kind).toBe('api-key')
    expect(watch.trustScreen).toBeNull()
  })
})

describe('577 r2: Codex\'s hooks review holds delivery, on every page of it', () => {
  const COMPOSER = '\x1b[2;3H>_ OpenAI Codex (v0.166.0)\x1b[36;1H› Ask Codex to do anything'
  it.each([
    ['the first screen: a brief\'s Enter would open the review', CODEX_HOOKS_DIALOG],
    ['0.172 hook review with an Esc back footer', CODEX_HOOKS_REVIEW_0172],
    ['the list: a brief\'s "t" would trust every hook', CODEX_HOOKS_LIST],
    ['one hook: a brief\'s "t" would trust it', CODEX_HOOKS_DETAIL],
  ])('%s', (_name, screen) => {
    expect(detectAgentDialog(visibleText(screen))).toEqual({ kind: 'codex-hooks', label: 'review its hooks' })
    expect(hasDialogAnchor(visibleText(screen))).toBe(true)
  })
  it('the watch finds it from chunks, however they are cut', () => {
    const watch = new DialogWatch()
    const cut = Math.floor(CODEX_HOOKS_DIALOG.length / 2)
    expect(watch.feed(CODEX_HOOKS_DIALOG.slice(0, cut), 1).opened).toBeUndefined()
    expect(watch.feed(CODEX_HOOKS_DIALOG.slice(cut), 2).opened?.kind).toBe('codex-hooks')
  })
  it('the human\'s Enter moves between pages and the hold stays; only leaving the review ends it', () => {
    const watch = new DialogWatch()
    watch.feed(CODEX_HOOKS_DIALOG, 1)
    watch.humanKey(2, '\r')
    expect(watch.feed(CODEX_HOOKS_LIST, 3)).toEqual({})
    watch.humanKey(4, '\r')
    expect(watch.feed(CODEX_HOOKS_DETAIL, 5)).toEqual({})
    expect(watch.current?.kind).toBe('codex-hooks')
    watch.humanKey(6, '\x1b')
    expect(watch.feed(COMPOSER, 7).closed?.kind).toBe('codex-hooks')
    expect(watch.current).toBeNull()
  })
  it('it never reads as a folder prompt: Health\'s Trust must not press anything here', () => {
    expect(readTrustScreen(visibleText(CODEX_HOOKS_DIALOG))).toBeNull()
  })
  it.each([
    ['the option alone', '2. Trust all and continue'],
    ['the footer alone', 'enter confirm · esc skip'],
    ['an agent reading them in the wrong order', 'enter confirm · esc skip\n2. Trust all and continue'],
    ['a back footer with no hook near it', 'Pick a theme\n· esc back'],
  ])('%s holds nothing', (_name, text) => {
    expect(detectAgentDialog(visibleText(text))).toBeNull()
  })
  it('an agent\'s long answer that merely spans the lines holds nothing', () => {
    expect(detectAgentDialog(visibleText(`2. Trust all and continue ${'x'.repeat(1500)} enter confirm · esc skip`))).toBeNull()
  })
})

describe('577 r2: Codex\'s "Open restricted" screen holds delivery', () => {
  it.each([['0.166', CODEX_RESTRICTED_DIALOG], ['0.172', CODEX_RESTRICTED_DIALOG_0172]])('holds the recorded %s restricted screen even when its footer arrives separately', (_version, screen) => {
    const watch = new DialogWatch()
    const cut = screen.lastIndexOf('·')
    watch.feed(screen.slice(0, cut), 1)
    expect(watch.feed(screen.slice(cut), 2).opened).toMatchObject({ kind: 'codex-restricted', label: 'open this folder restricted' })
  })
  it('a restricted repaint missing its option cannot be mistaken for a hooks review', () => {
    const repaint = CODEX_RESTRICTED_DIALOG_0172.replace('› 1. Open restricted', '')
    expect(detectAgentDialog(visibleText(repaint))).toBeNull()
    expect(detectAgentDialog(visibleText(repaint.replace('enter continue', '')))).toBeNull()
  })
  it('its real capture is recognised, and it is no folder prompt', () => {
    expect(detectAgentDialog(visibleText(CODEX_RESTRICTED_DIALOG))).toEqual({ kind: 'codex-restricted', label: 'open this folder restricted' })
    expect(readTrustScreen(visibleText(CODEX_RESTRICTED_DIALOG))).toBeNull()
    expect(hasDialogAnchor(visibleText(CODEX_RESTRICTED_DIALOG))).toBe(true)
  })
  it.each([
    ['the option alone', '1. Open restricted'],
    ['the footer alone', 'enter continue · esc quit'],
    ['an agent reading them in the wrong order', 'enter continue · esc quit\n1. Open restricted'],
  ])('%s holds nothing', (_name, text) => {
    expect(detectAgentDialog(visibleText(text))).toBeNull()
  })
})
