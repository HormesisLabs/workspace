import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync, lstatSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  applyStatusLine, restoreStatusLine, enableStatusLine, disableStatusLine, installedStatusLine, readState, scanTopLevel,
  STATUSLINE_MARKER,
} from './claude-statusline'

/**
 * Every path here is a temp dir passed in explicitly — the module never
 * resolves a home directory, so these tests cannot reach the real ~/.claude.
 */
const ROOT = mkdtempSync(join(tmpdir(), 'hw-statusline-install-'))
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))
let n = 0
function paths() {
  const dir = join(ROOT, String(n++))
  return { dir, settingsPath: join(dir, 'claude', 'settings.json'), statePath: join(dir, 'userData', 'claude-statusline-state.json') }
}
const CMD = `"/abs/node" "/ud/claude-statusline.js" # ${STATUSLINE_MARKER}`
const CMD2 = `"/other/node" "/ud/claude-statusline.js" # ${STATUSLINE_MARKER}`

const FIXTURES: Record<string, string> = {
  pretty: '{\n  "model": "opus",\n  "hooks": {\n    "Stop": [ { "matcher": "*", "hooks": [] } ]\n  },\n  "env": { "A": "1" }\n}\n',
  single: '{\n  "model": "opus"\n}',
  compact: '{"model":"opus","permissions":{"allow":["Bash(ls)"]}}',
  spaced: '{ "model" : "opus" , "x": [1, 2] }',
  tabsCrlf: '{\r\n\t"model": "opus",\r\n\t"theme": "dark"\r\n}\r\n',
  emptyTight: '{}',
  emptyLoose: '{ \n\n }\n',
  bom: '﻿{\n  "model": "opus"\n}\n',
  escapes: '{\n  "weird \\"key\\" }": "va}l\\\\ue \\" {",\n  "n": -1.5e3\n}\n',
  priorFirst: '{\n  "statusLine": {\n    "type": "command",\n    "command": "~/.claude/statusline.sh",\n    "padding": 0,\n    "refreshInterval": 5\n  },\n  "model": "opus"\n}\n',
  priorMiddleCompact: '{"a":1,"statusLine":{"type":"command","command":"jq -r \'.model.display_name\'"},"b":2}',
  priorNoType: '{\n    "statusLine": {"command": "echo hi"}\n}\n',
}

describe('statusLine text transforms', () => {
  for (const [name, original] of Object.entries(FIXTURES)) {
    it(`round-trips byte-for-byte: ${name}`, () => {
      const { text, state } = applyStatusLine(original, CMD)
      const parsed = JSON.parse(text.replace(/^﻿/, ''))
      expect(parsed.statusLine.command).toBe(CMD)
      // Every other key is semantically untouched.
      const before = JSON.parse(original.replace(/^﻿/, ''))
      const { statusLine: _a, ...restAfter } = parsed
      const { statusLine: _b, ...restBefore } = before
      expect(restAfter).toEqual(restBefore)
      expect(restoreStatusLine(text, state)).toEqual({ text: original, outcome: 'restored' })
    })
  }

  it('keeps the user statusLine fields and key order, swapping only command, and chains the old command', () => {
    const { text, state } = applyStatusLine(FIXTURES.priorFirst, CMD)
    expect(JSON.parse(text).statusLine).toEqual({ type: 'command', command: CMD, padding: 0, refreshInterval: 5 })
    expect(Object.keys(JSON.parse(text).statusLine)).toEqual(['type', 'command', 'padding', 'refreshInterval'])
    expect(state.chainCommand).toBe('~/.claude/statusline.sh')
    expect(Object.keys(JSON.parse(text))).toEqual(['statusLine', 'model'])
  })

  it('inserts in the file\'s own style', () => {
    expect(applyStatusLine(FIXTURES.compact, CMD).text).toBe(`{"model":"opus","permissions":{"allow":["Bash(ls)"]},"statusLine":${JSON.stringify({ type: 'command', command: CMD })}}`)
    expect(applyStatusLine(FIXTURES.tabsCrlf, CMD).text).toBe(`{\r\n\t"model": "opus",\r\n\t"theme": "dark",\r\n\t"statusLine": {\r\n\t\t"type": "command",\r\n\t\t"command": ${JSON.stringify(CMD)}\r\n\t}\r\n}\r\n`)
  })

  it('restore preserves edits made elsewhere while enabled', () => {
    const { text, state } = applyStatusLine(FIXTURES.pretty, CMD)
    const edited = text.replace('"model": "opus"', '"model": "sonnet"')
    expect(restoreStatusLine(edited, state).text).toBe(FIXTURES.pretty.replace('"model": "opus"', '"model": "sonnet"'))
    const prior = applyStatusLine(FIXTURES.priorFirst, CMD)
    const editedPrior = prior.text.replace('"model": "opus"', '"model": "haiku"')
    expect(restoreStatusLine(editedPrior, prior.state).text).toBe(FIXTURES.priorFirst.replace('"model": "opus"', '"model": "haiku"'))
  })

  it('never overwrites a statusLine the user put back while enabled', () => {
    const { text, state } = applyStatusLine(FIXTURES.single, CMD)
    const replaced = text.replace(JSON.stringify(CMD), '"my-new-line.sh"')
    expect(restoreStatusLine(replaced, state)).toEqual({ text: replaced, outcome: 'user-replaced' })
    expect(restoreStatusLine(FIXTURES.single, state)).toEqual({ text: FIXTURES.single, outcome: 'already-removed' })
  })

  it('refuses ambiguous or foreign input instead of guessing', () => {
    expect(() => applyStatusLine('{"statusLine":{"type":"command","command":"a"},"statusLine":{"type":"command","command":"b"}}', CMD)).toThrow(/duplicate/)
    expect(() => applyStatusLine('{"model": "opus",}', CMD)).toThrow(/not valid JSON/)
    expect(() => applyStatusLine('[1]', CMD)).toThrow(/not a JSON object/)
    expect(() => applyStatusLine('{"statusLine":{"type":"future-kind"}}', CMD)).toThrow(/not a command statusLine/)
    expect(() => applyStatusLine('{"statusLine":"echo"}', CMD)).toThrow(/not a command statusLine/)
  })

  it('scans nested strings with braces and escapes correctly', () => {
    const scan = scanTopLevel(FIXTURES.escapes)
    expect(scan.members.map(m => m.key)).toEqual(['weird "key" }', 'n'])
  })
})

describe('statusLine install/uninstall on disk', () => {
  function setup(content: string | null) {
    const p = paths()
    if (content !== null) {
      rmSync(p.dir, { recursive: true, force: true })
      mkdirSync(join(p.dir, 'claude'), { recursive: true })
      writeFileSync(p.settingsPath, content)
    }
    return p
  }

  for (const name of ['pretty', 'priorFirst', 'emptyLoose', 'tabsCrlf']) {
    it(`enable → disable restores settings.json byte-for-byte: ${name}`, async () => {
      const p = setup(FIXTURES[name])
      expect((await enableStatusLine(p, CMD)).outcome).toBe('installed')
      expect(readFileSync(p.settingsPath, 'utf8')).toContain(STATUSLINE_MARKER)
      expect(await installedStatusLine(p.settingsPath)).toEqual({ command: CMD })
      expect((await disableStatusLine(p)).outcome).toBe('restored')
      expect(readFileSync(p.settingsPath, 'utf8')).toBe(FIXTURES[name])
      expect(existsSync(p.statePath)).toBe(false)
    })
  }

  it('no settings.json before → none after', async () => {
    const p = setup(null)
    await enableStatusLine(p, CMD)
    expect(JSON.parse(readFileSync(p.settingsPath, 'utf8'))).toEqual({ statusLine: { type: 'command', command: CMD } })
    await disableStatusLine(p)
    expect(existsSync(p.settingsPath)).toBe(false)
  })

  it('is idempotent, updates only the command when node moves, and keeps the first recorded prior', async () => {
    const p = setup(FIXTURES.priorFirst)
    await enableStatusLine(p, CMD)
    const state = await readState(p.statePath)
    expect((await enableStatusLine(p, CMD)).outcome).toBe('unchanged')
    expect((await enableStatusLine(p, CMD2)).outcome).toBe('updated')
    expect(JSON.parse(readFileSync(p.settingsPath, 'utf8')).statusLine).toEqual({ type: 'command', command: CMD2, padding: 0, refreshInterval: 5 })
    expect(await readState(p.statePath)).toEqual(state)
    await disableStatusLine(p)
    expect(readFileSync(p.settingsPath, 'utf8')).toBe(FIXTURES.priorFirst)
  })

  it('concurrent enable/disable calls serialise and end restored', async () => {
    const p = setup(FIXTURES.pretty)
    await Promise.all([enableStatusLine(p, CMD), enableStatusLine(p, CMD), disableStatusLine(p), enableStatusLine(p, CMD), disableStatusLine(p)])
    expect(readFileSync(p.settingsPath, 'utf8')).toBe(FIXTURES.pretty)
  })

  it('an orphaned entry with no state is removed; nothing installed is a no-op', async () => {
    const p = setup(FIXTURES.pretty)
    expect((await disableStatusLine(p)).outcome).toBe('not-installed')
    expect(readFileSync(p.settingsPath, 'utf8')).toBe(FIXTURES.pretty)
    await enableStatusLine(p, CMD)
    rmSync(p.statePath)
    expect((await disableStatusLine(p)).outcome).toBe('restored')
    expect(readFileSync(p.settingsPath, 'utf8')).toBe(FIXTURES.pretty)
  })

  it('invalid settings.json: nothing written, error surfaced', async () => {
    const p = setup('{"model": "opus",}')
    await expect(enableStatusLine(p, CMD)).rejects.toThrow(/not valid JSON/)
    expect(readFileSync(p.settingsPath, 'utf8')).toBe('{"model": "opus",}')
    expect(existsSync(p.statePath)).toBe(false)
  })

  it('rejects a command without the marker (could never be recognised for uninstall)', async () => {
    const p = setup(FIXTURES.pretty)
    await expect(enableStatusLine(p, '"/abs/node" "/x.js"')).rejects.toThrow(/marker/)
    expect(readFileSync(p.settingsPath, 'utf8')).toBe(FIXTURES.pretty)
  })

  it('a symlinked settings.json stays a symlink', async () => {
    const p = setup(null)
    mkdirSync(join(p.dir, 'claude'), { recursive: true })
    const real = join(p.dir, 'dotfiles-settings.json')
    writeFileSync(real, FIXTURES.single)
    symlinkSync(real, p.settingsPath)
    await enableStatusLine(p, CMD)
    expect(lstatSync(p.settingsPath).isSymbolicLink()).toBe(true)
    await disableStatusLine(p)
    expect(lstatSync(p.settingsPath).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe(FIXTURES.single)
  })

  it('stored state carries no settings content beyond the prior statusLine', async () => {
    const p = setup(FIXTURES.pretty)
    await enableStatusLine(p, CMD)
    const raw = readFileSync(p.statePath, 'utf8')
    expect(raw).not.toContain('opus')
    expect(JSON.parse(raw)).toEqual({ version: 1, prior: { kind: 'absent' }, chainCommand: null })
  })
})
