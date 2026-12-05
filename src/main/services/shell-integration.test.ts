import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureShellIntegration, LAUNCH_SENTINEL, shellIntegrationFor, SHIM_FILES } from './shell-integration'

// First run r5 (VERDICT-224-launchline F1/F2), through the REAL shells: the shims must load the user's own startup
// files unchanged, hand ZDOTDIR/HISTFILE back, mark the prompt, and keep only OUR launch lines out of history.

const hasZsh = process.platform !== 'win32' && existsSync('/bin/zsh')
const hasBash = process.platform !== 'win32' && existsSync('/bin/bash')
let root: string
let home: string
let shim: string

/** Run `cmd` in the pane shell the way pty-manager starts it (login + interactive), with a clean env and a fake HOME. */
function inPaneShell(shell: 'zsh' | 'bash', cmd: string): string {
  if (process.platform === 'win32') throw new Error('POSIX shell integration only; caller must skip on Windows')
  const env: Record<string, string> = { HOME: home, PATH: '/usr/bin:/bin', TERM: 'dumb' }
  const integ = shellIntegrationFor(`/bin/${shell}`, env, shim)!
  const args = integ.args ? [...integ.args, '-c', cmd] : ['-l', '-i', '-c', cmd]
  return execFileSync(`/bin/${shell}`, args, { env: { ...env, ...integ.env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 })
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'hw-shim-'))
  home = join(root, 'home')
  shim = join(root, 'userData', 'shell-integration')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.zshenv'), 'export FROM_ZSHENV=1\n')
  writeFileSync(join(home, '.zprofile'), 'export FROM_ZPROFILE=1\n')
  writeFileSync(join(home, '.zshrc'), 'export FROM_ZSHRC=1\nsetopt EXTENDED_HISTORY\n')
  writeFileSync(join(home, '.zlogin'), 'export FROM_ZLOGIN=1\n')
  writeFileSync(join(home, '.bash_profile'), 'export FROM_BASH_PROFILE=1\nHISTCONTROL=ignoredups\nPROMPT_COMMAND="echo mine"\n')
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('shims', () => {
  it('are written once and rewritten only when they differ', () => {
    ensureShellIntegration(shim)
    for (const [rel, body] of Object.entries(SHIM_FILES)) expect(readFileSync(join(shim, rel), 'utf8')).toBe(body)
  })

  it('never write anything into HOME', () => {
    ensureShellIntegration(shim)
    expect(existsSync(join(home, '.zshrc.hormesis'))).toBe(false)
    expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe('export FROM_ZSHRC=1\nsetopt EXTENDED_HISTORY\n')
  })
})

describe.skipIf(!hasZsh)('zsh (ZDOTDIR shim)', () => {
  it("loads every one of the user's startup files and hands ZDOTDIR and HISTFILE back", () => {
    const out = inPaneShell('zsh', 'print -r -- "$FROM_ZSHENV$FROM_ZPROFILE$FROM_ZSHRC$FROM_ZLOGIN|$ZDOTDIR|${HISTFILE:-unset}|$options[extendedhistory]"').trim()
    const [loaded, zdotdir, histfile, ext] = out.split('|')
    expect(loaded).toBe('1111')
    expect(zdotdir).toBe(home)
    // /etc/zshrc (macOS) derives HISTFILE from ZDOTDIR while the shim is in place: it must point at the user's.
    if (histfile !== 'unset') expect(histfile).toBe(join(home, '.zsh_history'))
    expect(ext).toBe('on') // the user's own setopt survives
  })

  it('drops exactly our launch lines from history, and nothing the user types', () => {
    const verdict = (line: string) => inPaneShell('zsh', `_hw_skip_launch ${JSON.stringify(`${line}\n`)} && print keep || print drop`).trim()
    const ours = ` ${LAUNCH_SENTINEL}` // 439 s1 r5: every line main types starts with it
    expect(verdict(`${ours}printf '\\033[H\\033[2J\\033[3J'; COLORFGBG="15;0" claude --session-id 1 --settings '{"theme":"dark"}'`)).toBe('drop')
    expect(verdict(`${ours}COLORFGBG="15;0" claude --resume abc --settings '{"theme":"dark"}'`)).toBe('drop')
    expect(verdict(`${ours}printf '\\033[H\\033[2J\\033[3J'; CLAUDE_CONFIG_DIR='/a/b' COLORFGBG="15;0" claude --session-id 1`)).toBe('drop') // an account pane
    // 439 s1 r5 (the agent's r4 review): a quoted account path with spaces, behind the pane-token file.
    expect(verdict(`${ours}printf '\\033[H\\033[2J\\033[3J'; CLAUDE_CONFIG_DIR='/a/my account' HORMESIS_PANE_TOKEN_FILE=/t/f COLORFGBG="15;0" claude --session-id 1`)).toBe('drop')
    expect(verdict(`${ours}printf '\\033[H\\033[2J\\033[3J'; codex --approve-for-me`)).toBe('drop')
    expect(verdict('claude --resume abc')).toBe('keep') // typed by the user, no leading space
    expect(verdict(' claude --resume abc')).toBe('keep') // …or with one: only the sentinel marks ours
    expect(verdict('ls -la')).toBe('keep')
  })

  it('spells the launch sentinel out literally in the hook, exactly as main types it (439 s1 r5)', () => {
    expect(SHIM_FILES['zsh/.zshrc']).toContain(`_hw_skip_launch() { [[ "$1" != ' ${LAUNCH_SENTINEL}'* ]] }`)
    expect(LAUNCH_SENTINEL).toMatch(/^[a-z -]+; $/) // nothing a single-quoted zsh pattern would treat specially
  })

  it('marks every prompt with OSC 133;A', () => {
    expect(inPaneShell('zsh', '_hw_prompt_mark')).toBe('\x1b]133;A\x07')
  })

  // 437: the exit status of what just ran (an agent that exited), first among the precmds, $? handed on unchanged.
  it('reports the last exit status with OSC 133;D;<status> before any other precmd, and keeps $?', () => {
    expect(inPaneShell('zsh', '(exit 137); _hw_exit_mark; print -n "|$?"')).toBe('\x1b]133;D;137\x07|137')
    expect(inPaneShell('zsh', 'print -n "${precmd_functions[1]}"')).toBe('_hw_exit_mark')
  })
})

describe.skipIf(!hasBash)('bash (--rcfile shim)', () => {
  it('loads the login profile, adds ignorespace to the user\'s HISTCONTROL and prepends the prompt mark', () => {
    const out = inPaneShell('bash', 'echo "$FROM_BASH_PROFILE|$HISTCONTROL|$PROMPT_COMMAND"').trim()
    expect(out).toBe('1|ignoredups:ignorespace|__hw_prompt_mark; echo mine')
  })

  // 437: the same OSC 133;D;<status> before the prompt mark, $? handed on to the user's PROMPT_COMMAND.
  it('reports the last exit status with OSC 133;D;<status> before the prompt mark, and keeps $?', () => {
    expect(inPaneShell('bash', '(exit 3); __hw_prompt_mark; printf "|%s" "$?"')).toBe('\x1b]133;D;3\x07\x1b]133;A\x07|3')
  })

  it('leaves an ignorespace/ignoreboth user alone', () => {
    writeFileSync(join(home, '.bash_profile'), 'HISTCONTROL=ignoreboth\n')
    expect(inPaneShell('bash', 'echo "$HISTCONTROL"').trim()).toBe('ignoreboth')
  })
})
