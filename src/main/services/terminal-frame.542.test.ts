import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import { terminalFrame } from './terminal-frame'
const write = (t: Terminal, s: string) => new Promise<void>(r => t.write(s, r))
const lines = (t: Terminal) => Array.from({ length: t.rows }, (_, i) => t.buffer.active.getLine(t.buffer.active.viewportY + i)?.translateToString(true))

describe('542 bounded current screen restoration (real xterm)', () => {
  it.each([false, true])('preserves text, colours, wide cells, cursor and future delta output (alternate=%s)', async alternate => {
    const source = new Terminal({ cols: 40, rows: 8, allowProposedApi: true, scrollback: 0 })
    const target = new Terminal({ cols: 40, rows: 8, allowProposedApi: true, scrollback: 0 })
    try {
      await write(source, (alternate ? '\x1b[?1049h' : '') + '\x1b[2J\x1b[1;1H\x1b[1;38;2;12;80;200mLaunch 世界?\x1b[3;2HChoose Monday or Friday\x1b[5;1H❯ draft\x1b[?2004h')
      const frame = terminalFrame(source)
      expect(frame).not.toBeNull()
      await write(target, frame!.data)
      expect(lines(target)).toEqual(lines(source))
      expect(target.buffer.active.type).toBe(source.buffer.active.type)
      expect(target.buffer.active.cursorX).toBe(source.buffer.active.cursorX)
      expect(target.buffer.active.cursorY).toBe(source.buffer.active.cursorY)
      expect(target.buffer.active.getLine(0)?.getCell(0)?.getFgColor()).toBe(0x0c50c8)
      expect(target.modes.bracketedPasteMode).toBe(true)
      await write(source, ' appended\x1b[3;2HUpdated')
      await write(target, ' appended\x1b[3;2HUpdated')
      expect(lines(target)).toEqual(lines(source))
    } finally { source.dispose(); target.dispose() }
  })
  it('does not invent a screen for an empty mirror', () => {
    const t = new Terminal({ allowProposedApi: true })
    try { expect(terminalFrame(t)).toBeNull() } finally { t.dispose() }
  })
})


it('542 restores margins, origin, mouse mode and a pending wrap before subsequent output', async () => {
  const a = new Terminal({ cols: 10, rows: 6, allowProposedApi: true }), b = new Terminal({ cols: 10, rows: 6, allowProposedApi: true })
  try {
    await write(a, '\x1b[2;5r\x1b[?6h\x1b[?1002h\x1b[?1006h1234567890')
    await write(b, terminalFrame(a)!.data)
    await write(a, 'next'); await write(b, 'next')
    expect(lines(b)).toEqual(lines(a))
    expect(b.buffer.active.cursorX).toBe(a.buffer.active.cursorX)
    expect(b.buffer.active.cursorY).toBe(a.buffer.active.cursorY)
    expect(b.modes.mouseTrackingMode).toBe('drag')
  } finally { a.dispose(); b.dispose() }
})

it('542 S2 open and focus sends zero bytes after restoring a focus-reporting agent', async () => {
  const { Terminal: BrowserTerminal } = await import('@xterm/xterm')
  const source = new Terminal({ cols: 40, rows: 8, allowProposedApi: true })
  const target = new BrowserTerminal({ cols: 40, rows: 8, allowProposedApi: true })
  const host = document.createElement('div')
  document.body.append(host)
  const sent: string[] = []
  target.onData(data => sent.push(data))
  try {
    await write(source, 'Ready for your answer\x1b[?1004h')
    expect(source.modes.sendFocusMode).toBe(true)
    target.open(host)
    await new Promise<void>(r => target.write(terminalFrame(source)!.data, r))
    target.focus()
    expect(document.activeElement).toBe(target.textarea)
    expect(sent.join('')).toBe('')
    // Positive control: live agent output may opt into focus reporting again.
    target.blur()
    await new Promise<void>(r => target.write('\x1b[?1004h', r))
    // Enabling 1004 also reports the current (blurred) state immediately.
    expect(sent).toEqual(['\x1b[O'])
    target.focus()
    expect(sent).toEqual(['\x1b[O', '\x1b[I'])
  } finally { source.dispose(); target.dispose(); host.remove() }
})
