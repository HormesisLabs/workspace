import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { join, relative, resolve } from 'path'

/**
 * 232 guard (QA-14): the main process never waits on a synchronous modal.
 *
 * `dialog.showMessageBoxSync` holds the main thread until someone answers. The busy-agent quit question was one: an
 * instance quit by SIGTERM (which Electron turns into a normal quit, so the question opens with nobody at it) sat in it,
 * could not answer the single-instance handshake, and every relaunch hung invisibly after "Logger ready" (5/5).
 * Ask with `dialog.showMessageBox(window, …)` (a sheet) instead.
 *
 * `showErrorBox` is allowed: the startup watchdog shows it as the process's last act before it exits.
 */
const MAIN = resolve('src/main')
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? sources(join(dir, e.name)) : /\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [join(dir, e.name)] : [])

describe('no synchronous modal in the main process (232)', () => {
  it('nothing in src/main calls dialog.showMessageBoxSync / showOpenDialogSync / showSaveDialogSync', () => {
    const hits = sources(MAIN).flatMap(f => readFileSync(f, 'utf8').split('\n').flatMap((line, i) =>
      /\b(showMessageBoxSync|showOpenDialogSync|showSaveDialogSync)\s*\(/.test(line) && !/^\s*(\/\/|\*)/.test(line) ? [`${relative(resolve('.'), f)}:${i + 1}: ${line.trim()}`] : []))
    expect(hits).toEqual([])
  })
})
