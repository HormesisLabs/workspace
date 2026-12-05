import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 395: a brief sent to a fresh Claude pane came back "could not confirm … the Enter was NOT sent" with the whole brief in
// the composer. 387's typed cover line puts Claude's `[Pasted text #N +L lines]` placeholder behind ~250 characters, so
// in an 80-column pane it can land on a line wrap, and the Enter's composer evidence did not count a wrapped one. These
// tests drive the REAL create() → onData → typeSubmit path against a fake Claude that draws its composer the way the
// real one did (pane f9427cfc, claude 2.1.296): word-wrapped, continuation rows indented two columns.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
import { agentForegroundObservation } from './claude-discovery'
const observe = vi.mocked(agentForegroundObservation)
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'

const COLS = 80
const ROWS = 24
const ZSH_PROMPT = '\x1b[?1h\x1b=\x1b[?2004h~/Work ❯ '
const ZSH_EXEC = 'claude --session-id x\x1b[?1l\x1b>\x1b[?2004l\r\r\n\x1b]2;claude --session-id x\x07'
const CLAUDE_INIT = '\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[c\x1b[?2004l\x1b[?2004h\x1b[?1049h\x1b[2J\x1b[H'
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const RULE = '─'.repeat(COLS)

/** Claude's composer rows for `text`: `❯ ` then words wrapped at the pane's width, continuation rows indented two. */
function composerRows(text: string): string[] {
  const rows: string[] = []
  let row = ''
  for (const word of text.split(' ')) {
    if (row && row.length + 1 + word.length > COLS - 2) { rows.push(row); row = word }
    else row = row ? `${row} ${word}` : word
  }
  rows.push(row)
  return rows.map((r, i) => (i === 0 ? '❯ ' : '  ') + r)
}

/** The whole screen, redrawn: the box ends on row 22 and grows upward, the cursor after its last character. */
function draw(text: string): string {
  const rows = composerRows(text)
  const top = 22 - rows.length - 1
  const at = (row: number, s: string): string => `\x1b[${row};1H${s}`
  return '\x1b[2J' + at(top, RULE) + rows.map((r, i) => at(top + 1 + i, r)).join('') + at(22, RULE)
    + at(24, '  ⏵⏵ auto mode on (shift+tab to cycle)') + `\x1b[${top + rows.length};${rows[rows.length - 1].length + 1}H`
}

function spawnClaude() {
  const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', cols: COLS, rows: ROWS })
  const pty = ptyInstances[ptyInstances.length - 1]
  const out = pty.onData.mock.calls[0][0] as (d: string) => void
  let composer = ''
  const drawn: string[][] = []
  const redraw = (): void => { drawn.push(composerRows(composer)); out(draw(composer)) }
  pty.write.mockImplementation((data: string) => {
    // 439 s1 r5: the launch line (^U first) goes to the shell, not Claude's composer, which starts empty. Counting it
    // made the wrap positions depend on the launch line's length (a token-file path, the launch sentinel).
    if (data.startsWith('\x15')) return
    if (data === '\r') { composer = ''; redraw(); return }
    if (data.startsWith(PASTE_START)) {
      const body = data.slice(PASTE_START.length, data.length - PASTE_END.length)
      composer += `[Pasted text #1 +${body.split('\n').length - 1} lines] `
    } else composer += data
    redraw()
  })
  const typed = () => pty.write.mock.calls.map((c) => String(c[0]))
  return { id, out, typed, drawn, start: () => out(ZSH_PROMPT + ZSH_EXEC + CLAUDE_INIT + draw('')) }
}

const BRIEF = Array.from({ length: 35 }, (_, i) => `line ${i + 1} of the brief`).join('\n')
// 439 s1 r5: padded with short words, not one long one. Claude wraps at word boundaries, so a single growing word only
// moved its own row and every later row reflowed the same: the placeholder's wrap position never moved (the sweep reached
// both wrapped forms only through the launch line the fake used to count as composer text).
const sender = (pad: number) => ({
  who: `claude agent in pane 00000000-0000-4000-8000-000000000000 (agent-chosen title: "Lead ${Array.from({ length: pad }, () => 'x').join(' ')}")`,
  standing: "this pane's lead in Workspace",
  what: 'a brief',
})

describe('395 · a covered brief whose paste placeholder wraps in the composer still gets its Enter', () => {
  const ids: string[] = []
  /** Row endings the fake drew across the lengths below: proof the wrapped forms were exercised. */
  const wrappedForms = new Set<string>()
  beforeEach(() => {
    vi.useFakeTimers()
    observe.mockReset()
    observe.mockImplementation(async () => ({ owned: false, takenAt: Date.now() }))
  })
  afterEach(async () => {
    ids.splice(0).forEach((id) => ptyManager.kill(id))
    await (ptyManager as unknown as { draftInbox: { failAll(r: string, g: number): Promise<void> } }).draftInbox.failAll('test over', 0)
    vi.useRealTimers()
  })

  async function send(pad: number) {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.start()
    observe.mockImplementation(async () => ({ owned: true, takenAt: Date.now() }))
    const s = sender(pad)
    const result = ptyManager.typeSubmitWithResult(pane.id, BRIEF, { source: s.who, sender: s })
    await vi.advanceTimersByTimeAsync(8_000)
    for (const rows of pane.drawn) for (const row of rows) {
      if (row.endsWith('[Pasted')) wrappedForms.add('[Pasted')
      if (row.endsWith('[Pasted text')) wrappedForms.add('[Pasted text')
    }
    return { pane, result: await result }
  }

  // Every cover length across one full row (78 columns) of wrap positions: the placeholder whole on a row, split after
  // "[Pasted", and split after "text".
  it.each(Array.from({ length: 78 }, (_, i) => i))('title padded by %i: typed, Enter sent', async (pad) => {
    const { pane, result } = await send(pad)
    expect(result).toMatchObject({ typed: true, submitted: true })
    const writes = pane.typed().slice(1) // the first write is the launch command typed into the shell
    expect(writes).toHaveLength(3)
    expect(writes[0]).toMatch(/^\[Hormesis Workspace\] Typed by Workspace, not by the user: /)
    expect(writes[1]).toBe(PASTE_START + BRIEF + PASTE_END)
    expect(writes[2]).toBe('\r')
  })

  it('the 78 lengths did include both wrapped forms (the fake drew what the real pane drew)', () => {
    expect([...wrappedForms].sort()).toEqual(['[Pasted', '[Pasted text'])
  })

  // 395 r2 (the agent's review): the same real path, the fake drawing a placeholder that is NOT this brief. No Enter write.
  it.each([
    ['another paste\'s line count', '[Pasted text #1 +7 lines] '],
    ['two placeholders', '[Pasted text #1 +34 lines] [Pasted text #2 +8 lines] '],
    ['a marker cut short', '[Pasted text #1'],
  ])('still fail-closed across the wrap positions: %s gets no Enter', async (_name, marker) => {
    for (const pad of [0, 3, 9, 10, 11, 14, 15, 16, 40, 77]) {
      const pane = spawnClaude()
      ids.push(pane.id)
      pane.start()
      observe.mockImplementation(async () => ({ owned: true, takenAt: Date.now() }))
      const pty = ptyInstances[ptyInstances.length - 1]
      let composer = ''
      pty.write.mockImplementation((data: string) => {
        if (data === '\r' || data.startsWith('\x15')) return // 672b r4: the launch line goes to the shell (as spawnClaude), not the composer
        composer += data.startsWith(PASTE_START) ? marker : data
        pane.out(draw(composer))
      })
      const s = sender(pad)
      const result = ptyManager.typeSubmitWithResult(pane.id, BRIEF, { source: s.who, sender: s })
      await vi.advanceTimersByTimeAsync(8_000)
      expect(await result, `pad ${pad}`).toMatchObject({ typed: true, submitted: false, enterWithheld: 'no-composer' })
      expect(pane.typed().filter((t) => t === '\r'), `pad ${pad}`).toHaveLength(0)
    }
  })

  it('still fail-closed: a pane that draws only the cover (the paste never shows) gets no Enter', async () => {
    const pane = spawnClaude()
    ids.push(pane.id)
    pane.start()
    observe.mockImplementation(async () => ({ owned: true, takenAt: Date.now() }))
    const pty = ptyInstances[ptyInstances.length - 1]
    let composer = ''
    pty.write.mockImplementation((data: string) => {
      if (data === '\r' || data.startsWith(PASTE_START) || data.startsWith('\x15')) return // 672b r4: the launch line goes to the shell
      composer += data
      pane.out(draw(composer))
    })
    const s = sender(3)
    const result = ptyManager.typeSubmitWithResult(pane.id, BRIEF, { source: s.who, sender: s })
    await vi.advanceTimersByTimeAsync(8_000)
    expect(await result).toMatchObject({ typed: true, submitted: false, enterWithheld: 'no-composer' })
    expect(pane.typed().filter((t) => t === '\r')).toHaveLength(0)
  })
})
