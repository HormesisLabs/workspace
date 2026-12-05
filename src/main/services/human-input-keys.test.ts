import { describe, it, expect } from 'vitest'
import { classifyHumanKeys, isHumanKeystroke } from './human-input-keys'

// WS-027 r7: any real key press touches the composer; terminal-generated
// reports never do.

describe('isHumanKeystroke', () => {
  it('terminal-generated reports are not key presses', () => {
    for (const report of [
      '\x1b[I', '\x1b[O', // focus in / out
      '\x1b[<35;42;7M', '\x1b[<0;10;3m', '\x1b[<35;1;1M\x1b[<35;2;1M', // SGR mouse, motion bursts
      '\x1b[M #!', // X10 mouse
      '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[12;40R', '\x1b[?0u', '\x1b[?2026;2$y', // DA1/DA2/CPR/kitty/DECRPM
      '\x1bP>|xterm.js(5.5.0)\x1b\\', '\x1b]11;rgb:1e1e/1e1e/2e2e\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\', // XTVERSION, OSC colour replies
    ]) {
      expect(isHumanKeystroke(report), JSON.stringify(report)).toBe(false)
    }
  })

  it('every key is a key press — text, Enter, Option-Enter, Esc, Ctrl-C, Ctrl-L, arrows, digits, paste', () => {
    for (const keys of ['h', '\r', '\x1b\r', '\x1b', '\x03', '\x0c', '\x1b[A', '1', 'y', '\x7f', '\x1b[200~pasted\x1b[201~']) {
      expect(isHumanKeystroke(keys), JSON.stringify(keys)).toBe(true)
    }
  })

  it('a report riding along with a key press still counts the key', () => {
    expect(isHumanKeystroke('\x1b[<35;1;1Mx')).toBe(true)
    expect(isHumanKeystroke('\x1b[I\r')).toBe(true)
  })
})

// WS-027 r8: what a key press says about the composer.
describe('classifyHumanKeys', () => {
  it('Enter submits; Shift/Alt-Enter only add a line', () => {
    expect(classifyHumanKeys('\r')).toBe('submit')
    expect(classifyHumanKeys('\r\n')).toBe('submit')
    for (const k of ['\x1b[13;2u', '\x1b\r', '\n', '\x1b[27;2;13~']) expect(classifyHumanKeys(k), JSON.stringify(k)).toBe('newline')
  })
  it('Ctrl-C and Ctrl-U clear; Esc, arrows, Tab, Home/End, F-keys and kitty-encoded keys only navigate', () => {
    expect(classifyHumanKeys('\x03')).toBe('clear')
    expect(classifyHumanKeys('\x15')).toBe('clear')
    for (const k of ['\x1b', '\x1b\x1b', '\x1b[A', '\x1b[B\x1b[B', '\x1b[1;5C', '\x1bOH', '\x1b[3~', '\x1b[5;2~', '\t', '\x1b[Z', '\x1bOP', '\x1b[97;5u']) {
      expect(classifyHumanKeys(k), JSON.stringify(k)).toBe('navigation')
    }
  })
  it('anything else is text — a likely draft', () => {
    for (const k of ['x', '1', ' ', '\x0c', 'hello world', '\x7f', '\x1b[Ax', 'y\r']) expect(classifyHumanKeys(k), JSON.stringify(k)).toBe('text')
  })
  it('reports are not keys; a report riding along with a key still classifies the key', () => {
    expect(classifyHumanKeys('\x1b[I')).toBe('none')
    expect(classifyHumanKeys('\x1b[<35;42;7M')).toBe('none')
    expect(classifyHumanKeys('\x1b[I\r')).toBe('submit')
    expect(classifyHumanKeys('\x1b[<35;1;1Mx')).toBe('text')
  })
})
