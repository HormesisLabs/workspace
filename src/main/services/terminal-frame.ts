import type { Terminal, IBufferCell } from '@xterm/headless'

/** A bounded current viewport, not journal/history replay. No queries or key sequences. */
export interface TerminalFrame { data: string; cols: number; rows: number }
type Attributes = Pick<IBufferCell, 'isBold' | 'isDim' | 'isItalic' | 'isUnderline' | 'isBlink' | 'isInverse' | 'isInvisible' | 'isStrikethrough' | 'isFgRGB' | 'isBgRGB' | 'isFgPalette' | 'isBgPalette' | 'getFgColor' | 'getBgColor'>
function sgr(c: Attributes): string {
  const a = [0]
  for (const [on, code] of [[c.isBold(), 1], [c.isDim(), 2], [c.isItalic(), 3], [c.isUnderline(), 4], [c.isBlink(), 5], [c.isInverse(), 7], [c.isInvisible(), 8], [c.isStrikethrough(), 9]]) if (on) a.push(code)
  for (const foreground of [true, false]) {
    const color = foreground ? c.getFgColor() : c.getBgColor(), prefix = foreground ? 38 : 48
    if (foreground ? c.isFgRGB() : c.isBgRGB()) a.push(prefix, 2, (color >>> 16) & 255, (color >>> 8) & 255, color & 255)
    else if (foreground ? c.isFgPalette() : c.isBgPalette()) a.push(prefix, 5, color)
  }
  return `\x1b[${a.join(';')}m`
}

export function terminalFrame(term: Terminal): TerminalFrame | null {
  const b = term.buffer.active
  // xterm exposes cell attributes/modes publicly, but not the current drawing
  // attributes, scrolling margins or cursor visibility. Fail closed on a changed
  // private shape; the real-xterm regression pins this small boundary.
  const core = (term as unknown as { _core?: {
    _inputHandler?: { _curAttrData?: Attributes }
    _bufferService?: { buffer?: { scrollTop: number; scrollBottom: number } }
    coreService?: { isCursorHidden: boolean }
    coreMouseService?: { activeEncoding: string }
  } })._core
  const attr = core?._inputHandler?._curAttrData, region = core?._bufferService?.buffer
  if (!attr || !region || !core?.coreService) return null
  const mode = term.modes
  const alternate = b.type === 'alternate'
  let data = `\x1b[?6l\x1b[?7l\x1b[?1049${alternate ? 'h' : 'l'}\x1b[r\x1b[0m\x1b[2J`
  let style = '\x1b[0m', nonempty = false
  for (let y = 0; y < term.rows; y++) {
    const line = b.getLine(b.viewportY + y)
    if (!line) continue
    data += `\x1b[${y + 1};1H`
    let last = term.cols - 1
    while (last >= 0) {
      const c = line.getCell(last)
      if (c && (c.getChars() || !c.isBgDefault() || c.isInverse())) break
      last--
    }
    for (let x = 0; x <= last; x++) {
      const cell = line.getCell(x)
      if (!cell || cell.getWidth() === 0) continue
      const next = sgr(cell)
      if (next !== style) { data += next; style = next }
      const chars = cell.getChars()
      if (chars.trim()) nonempty = true
      data += chars || ' '
    }
  }
  if (!nonempty) return null
  data += `\x1b[${region.scrollTop + 1};${region.scrollBottom + 1}r`
  // Do not restore focus reporting (1004): opening/focusing must emit no PTY
  // bytes. The agent can opt in again through subsequent live output.
  for (const [code, on] of [[1, mode.applicationCursorKeysMode], [6, mode.originMode], [7, mode.wraparoundMode], [45, mode.reverseWraparoundMode], [2004, mode.bracketedPasteMode]]) data += `\x1b[?${code}${on ? 'h' : 'l'}`
  const mouse = { none: 0, x10: 9, vt200: 1000, drag: 1002, any: 1003 }[mode.mouseTrackingMode]
  for (const code of [9, 1000, 1002, 1003]) data += `\x1b[?${code}l`
  if (mouse) data += `\x1b[?${mouse}h`
  data += `\x1b[?1006${core.coreMouseService?.activeEncoding === 'SGR' ? 'h' : 'l'}`
  data += `\x1b[4${mode.insertMode ? 'h' : 'l'}${mode.applicationKeypadMode ? '\x1b=' : '\x1b>'}`
  const y = mode.originMode ? b.cursorY - region.scrollTop : b.cursorY
  data += `\x1b[${y + 1};${Math.min(b.cursorX, term.cols - 1) + 1}H${sgr(attr)}\x1b[?25${core.coreService.isCursorHidden ? 'l' : 'h'}`
  // xterm's pending-wrap cursor is one cell beyond the right edge. CUP
  // alone loses that state, so rewrite its final glyph before the next delta.
  if (b.cursorX >= term.cols && mode.wraparoundMode) {
    const line = b.getLine(b.viewportY + b.cursorY)
    let x = term.cols - 1
    while (x > 0 && line?.getCell(x)?.getWidth() === 0) x--
    const c = line?.getCell(x)
    if (c) data += `\x1b[${y + 1};${x + 1}H${sgr(c)}${c.getChars() || ' '}${sgr(attr)}`
  }
  return { data, cols: term.cols, rows: term.rows }
}
