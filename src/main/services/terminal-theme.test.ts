import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { tmpdir } from 'os'
import {
  colorfgbgFor,
  setColorScheme,
  getColorScheme,
  themeFilePath,
  __setThemeFilePathForTest,
  __resetColorSchemeForTest,
} from './terminal-theme'

const FLAG = join(tmpdir(), `hw-term-theme-test-${process.pid}`, 'term-theme')

afterEach(() => {
  __setThemeFilePathForTest(null)
  __resetColorSchemeForTest()
  rmSync(join(tmpdir(), `hw-term-theme-test-${process.pid}`), { recursive: true, force: true })
})

describe('colorfgbgFor', () => {
  it('maps light to a light-background COLORFGBG and dark to dark', () => {
    expect(colorfgbgFor('light')).toBe('0;15')
    expect(colorfgbgFor('dark')).toBe('15;0')
  })
})

describe('setColorScheme', () => {
  it('writes the scheme (with newline) to the flag file and updates state', () => {
    __setThemeFilePathForTest(FLAG)
    setColorScheme('light')
    expect(getColorScheme()).toBe('light')
    expect(existsSync(FLAG)).toBe(true)
    expect(readFileSync(FLAG, 'utf8')).toBe('light\n')

    setColorScheme('dark')
    expect(getColorScheme()).toBe('dark')
    expect(readFileSync(FLAG, 'utf8')).toBe('dark\n')
  })

  it('themeFilePath honors the test override', () => {
    __setThemeFilePathForTest(FLAG)
    expect(themeFilePath()).toBe(FLAG)
  })
})

// 665 r2 (review r1, required 1): main restores the focused pane before the renderer's window exists, so the scheme it
// reads then is not this run's report. It was a hard-coded dark: a relaunch after a light session started Claude dark.
describe('665: the scheme before the renderer has reported', () => {
  const write = (text: string) => { mkdirSync(dirname(FLAG), { recursive: true }); writeFileSync(FLAG, text) }

  it('is the scheme the app last applied, read from the flag file', () => {
    __setThemeFilePathForTest(FLAG)
    write('light\n')
    expect(getColorScheme()).toBe('light')
    __resetColorSchemeForTest()
    write('dark\n')
    expect(getColorScheme()).toBe('dark')
  })

  it('is dark with no flag file, an unreadable one or anything that is not a scheme', () => {
    __setThemeFilePathForTest(FLAG)
    expect(getColorScheme()).toBe('dark')
    __resetColorSchemeForTest()
    write('sepia\n')
    expect(getColorScheme()).toBe('dark')
    __resetColorSchemeForTest()
    rmSync(FLAG); mkdirSync(FLAG, { recursive: true }) // a directory where the flag should be: the read throws
    expect(getColorScheme()).toBe('dark')
  })

  it("the renderer's report wins over the file from then on", () => {
    __setThemeFilePathForTest(FLAG)
    write('light\n')
    expect(getColorScheme()).toBe('light')
    setColorScheme('dark')
    write('light\n') // another instance rewrote the shared flag: this run keeps what its own renderer said
    expect(getColorScheme()).toBe('dark')
  })

  it('the file is read once, not on every spawn', () => {
    __setThemeFilePathForTest(FLAG)
    write('light\n')
    expect(getColorScheme()).toBe('light')
    write('dark\n')
    expect(getColorScheme()).toBe('light')
  })
})
