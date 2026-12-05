import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { DialogWatch, detectAgentDialog, hasDialogAnchor, visibleText } from './agent-dialogs'
import { CODEX_SIGN_IN, COMPOSER_AFTER_TRUST, TRUST_DIALOG } from './agent-dialogs.fixtures'

/**
 * 418: the dialog watch looks for a dialog in what was just printed instead of rescanning its whole 4000-character
 * window on every PTY chunk (the largest single cost of terminal output in the main process: 11 % of a core with 60
 * agents printing fast). What it reports must be EXACTLY what the full detection over its window would report.
 *
 * The proof here is differential: after every chunk of long random streams (working output with real dialog captures
 * dropped in, cut at arbitrary places, with keys, quits and sign-in releases in between), a watch that shows no dialog
 * must have a window in which `detectAgentDialog` finds none, and a watch that just opened one must have opened the
 * one `detectAgentDialog` finds.
 */

/** A deterministic generator (mulberry32), so a failure names its seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const SPINNER = (i: number): string => `\r\x1b[5A\x1b[2K\r\x1b[38;5;174m✻\x1b[39m Working… \x1b[2m(${i}s · ↑ ${i * 7} tokens · esc to interrupt)\x1b[22m\r\n\x1b[2K\r\n\x1b[2K\r\x1b[2m────────────────\x1b[22m\r\n\x1b[2K\r❯ \r\n\x1b[2K\r\x1b[2m────────────────\x1b[22m\r\n\x1b[2K\r\x1b[2m  ⏵⏵ auto mode on\x1b[22m`
const WORK = (i: number): string => `\x1b[38;5;114m⏺\x1b[39m Read(src/main/services/file-${i}.ts) \x1b[2m⎿  Read ${40 + (i % 300)} lines\x1b[22m\r\n`
/** Prose that QUOTES dialog words without being one (an agent talking about them), and near-anchors. */
const TALK = [
  'The trust dialog says "Yes, I trust this folder" and then Enter to confirm · Esc to cancel.\r\n',
  'Codex prints "Update available!" and then "Update now (runs npm install)".\r\n',
  'Skip until next version · Press enter to continue\r\n',
  'Sign in with ChatGPT to use Codex as part of your paid plan — or press enter to continue.\r\n',
  'Select login method: 1. Claude account\r\n Enter to confirm · Esc to exit\r\n',
  'enter to confir', 'm · updatenow(run', 's npm)', 'Finish signing in via your brows', 'er\r\nIf the link doesn\'t open automatically\r\n',
]
const DIALOGS = [TRUST_DIALOG, CODEX_SIGN_IN, COMPOSER_AFTER_TRUST]

function stream(next: () => number, pieces: number): string[] {
  const out: string[] = []
  for (let i = 0; i < pieces; i++) {
    const r = next()
    const text = r < 0.55 ? SPINNER(i) : r < 0.8 ? WORK(i) : r < 0.93 ? TALK[Math.floor(next() * TALK.length)] : DIALOGS[Math.floor(next() * DIALOGS.length)]
    // Cut it anywhere: one chunk, or several of arbitrary size (a signature, an escape or a codepoint may be split).
    if (next() < 0.5) { out.push(text); continue }
    for (let at = 0; at < text.length;) { const n = 1 + Math.floor(next() * (next() < 0.3 ? 4 : 400)); out.push(text.slice(at, at + n)); at += n }
  }
  return out
}

/** The watch as it was before 418: the full detection over the whole window on every chunk. */
function referenceWatch(): DialogWatch {
  const w = new DialogWatch()
  ;(w as unknown as { detectRecent: () => unknown }).detectRecent = function (this: { recent: string }) { return detectAgentDialog(this.recent) }
  return w
}

describe('418: the dialog watch reports exactly what the full detection would', () => {
  it('over random streams, chunked anywhere, with answers, quits and sign-in releases in between', () => {
    let chunks = 0
    let opened = 0
    for (let seed = 1; seed <= 60; seed++) {
      const next = rng(seed)
      const w = new DialogWatch()
      const ref = referenceWatch()
      let now = 1000
      for (const chunk of stream(next, 140)) {
        now += 50
        const got = w.feed(chunk, now)
        const want = ref.feed(chunk, now)
        chunks++
        if (want.opened) opened++
        expect(got, `seed ${seed}, chunk ${chunks}`).toEqual(want)
        expect(w.current, `seed ${seed}, chunk ${chunks}`).toEqual(ref.current)
        expect(w.signInPending).toBe(ref.signInPending)
        expect(w.signInScreenUp).toBe(ref.signInScreenUp)
        // The human, now and then: an answer key, the CLI leaving, "I've signed in", a CLI starting again.
        const act = next()
        if (act < 0.06) { w.humanKey(now, '\r'); ref.humanKey(now, '\r') }
        else if (act < 0.08) expect(w.reset()).toEqual(ref.reset())
        else if (act < 0.1) expect(w.releaseSignIn()).toEqual(ref.releaseSignIn())
        else if (act < 0.11) expect(w.resumeSignIn(now)).toEqual(ref.resumeSignIn(now))
      }
    }
    // The streams did exercise both sides.
    expect(chunks).toBeGreaterThan(10_000)
    expect(opened).toBeGreaterThan(100)
  })

  it('a real dialog capture is recognised whole, byte by byte, and at every two-way split', () => {
    for (const [capture, kind] of [[TRUST_DIALOG, 'trust'], [CODEX_SIGN_IN, 'login']] as const) {
      const whole = new DialogWatch()
      expect(whole.feed(SPINNER(1) + capture, 1).opened?.kind).toBe(kind)
      const bytes = new DialogWatch()
      for (const ch of WORK(1) + capture) bytes.feed(ch, 1)
      expect(bytes.current?.kind).toBe(kind)
      for (let at = 1; at < capture.length; at += 7) {
        const w = new DialogWatch()
        w.feed(WORK(2) + capture.slice(0, at), 1)
        w.feed(capture.slice(at), 2)
        expect(w.current?.kind, `split at ${at}`).toBe(kind)
      }
    }
  })

  it('a dialog still in the window after an earlier one was answered is found again (the window is rescanned once an anchor is in it)', () => {
    const w = new DialogWatch()
    for (let i = 0; i < 30; i++) w.feed(SPINNER(i), i)
    expect(w.feed(TRUST_DIALOG, 100).opened?.kind).toBe('trust')
    w.humanKey(101, '\r')
    expect(w.feed(COMPOSER_AFTER_TRUST, 102).closed?.kind).toBe('trust')
    expect(w.current).toBeNull()
    for (let i = 0; i < 30; i++) w.feed(WORK(i), 200 + i)
    expect(w.current).toBeNull()
    expect(w.feed(TRUST_DIALOG, 300).opened?.kind).toBe('trust')
  })

  it('every way a dialog can be detected needs one of the anchors (so text without them is never a dialog)', () => {
    // Each recognised screen holds an anchor…
    for (const capture of [TRUST_DIALOG, CODEX_SIGN_IN]) {
      expect(detectAgentDialog(visibleText(capture))).not.toBeNull()
      expect(hasDialogAnchor(visibleText(capture))).toBe(true)
    }
    // …and a working agent's output holds none.
    let working = ''
    for (let i = 0; i < 200; i++) working += SPINNER(i) + WORK(i)
    expect(hasDialogAnchor(visibleText(working))).toBe(false)
    expect(detectAgentDialog(visibleText(working))).toBeNull()
  })

  it('the per-chunk path no longer runs the full detection over the window directly', () => {
    const source = readFileSync(resolve('src/main/services/agent-dialogs.ts'), 'utf8')
    const feed = source.slice(source.indexOf('  feed(data: string, now: number)'), source.indexOf('  private detectRecent()'))
    expect(feed.length).toBeGreaterThan(500)
    expect(feed).not.toContain('detectAgentDialog(this.recent)')
    expect(feed).toContain('this.detectRecent()')
  })
})
