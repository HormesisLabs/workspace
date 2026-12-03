import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { interpreterCommand, windowsGitBash, type InterpreterProbe } from './interpreter'
import { runProcess } from './runner'

const isWin = process.platform === 'win32'

const ALIASES = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps'
const win = (files: string[], over: Partial<InterpreterProbe> = {}): InterpreterProbe => ({
  platform: 'win32', pathVar: '', exists: (p) => files.includes(p), gitBash: () => 'C:\\Program Files\\Git\\bin\\bash.exe', ...over,
})
const on = (interpreter: string, probe: InterpreterProbe) => interpreterCommand(interpreter, probe.pathVar, probe)

describe('interpreterCommand', () => {
  it('macOS and Linux: the interpreter by its own name', () => {
    for (const i of ['node', 'python3', 'sh']) expect(on(i, win([], { platform: 'darwin' }))).toEqual({ file: i, args: [] })
  })

  it('Windows sh: Git Bash, never a bash found on PATH (WSL\'s launcher); nothing without Git', () => {
    const pathVar = 'C:\\Windows\\System32'
    expect(on('sh', win(['C:\\Windows\\System32\\bash.exe'], { pathVar }))).toEqual({ file: 'C:\\Program Files\\Git\\bin\\bash.exe', args: [] })
    expect(on('sh', win(['C:\\Windows\\System32\\bash.exe'], { pathVar, gitBash: () => null }))).toBeNull()
  })

  it('Windows python3: python3.exe, else the py launcher, else python.exe, else the Store alias', () => {
    const files = ['C:\\Py\\python.exe', 'C:\\Launcher\\py.exe', `${ALIASES}\\python3.exe`]
    const pathVar = `${ALIASES}\\;C:\\Py;C:\\Launcher`
    expect(on('python3', win([...files, 'C:\\Py\\python3.exe'], { pathVar }))).toEqual({ file: 'C:\\Py\\python3.exe', args: [] })
    expect(on('python3', win(files, { pathVar }))).toEqual({ file: 'C:\\Launcher\\py.exe', args: ['-3'] })
    expect(on('python3', win(files.filter((f) => !f.includes('py.exe')), { pathVar }))).toEqual({ file: 'C:\\Py\\python.exe', args: [] })
    expect(on('python3', win([`${ALIASES}\\python3.exe`], { pathVar }))).toEqual({ file: `${ALIASES}\\python3.exe`, args: [] })
    expect(on('python3', win([], { pathVar }))).toBeNull()
  })

  it('Windows: a relative PATH entry is never searched, so a project cannot plant a python.exe', () => {
    expect(on('python3', win(['python.exe', '.\\python.exe', 'bin\\python.exe'], { pathVar: '.;bin;' }))).toBeNull()
  })

  it('node is left to the OS on every platform', () => {
    expect(on('node', win([]))).toEqual({ file: 'node', args: [] })
  })
})

describe.skipIf(!isWin)('on this Windows machine', () => {
  let dir = ''
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'hw interpreter ')) })
  afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
  const run = (interpreter: string, script: string, stdin?: string) => runProcess({
    interpreter, scriptPath: script, cwd: dir, env: { PATH: process.env.PATH ?? '' }, timeoutSec: 30, maxOutputKB: 16, redactValues: [], ...(stdin === undefined ? {} : { stdin }),
  })

  it.skipIf(!isWin || !windowsGitBash())('runs a .sh from a folder with a space, with stdin', async () => {
    const script = join(dir, 'a.sh')
    writeFileSync(script, 'read -r x\nprintf \'{"value":%s}\' "$x"\n')
    expect(await run('sh', script, '7\n')).toMatchObject({ ok: true, stdout: '{"value":7}' })
  })

  it('says why when nothing runs it, instead of a spawn error', async () => {
    const script = join(dir, 'a.py')
    writeFileSync(script, 'print(1)\n')
    const r = await runProcess({ interpreter: 'python3', scriptPath: script, cwd: dir, env: { PATH: dir }, timeoutSec: 5, maxOutputKB: 16, redactValues: [] })
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('Python 3 was not found') })
  })
})
