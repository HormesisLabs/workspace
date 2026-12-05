import { describe, it, expect } from 'vitest'
import { buildCodexCommand, buildCodexResumeCommand, extractCodexResumeId, applyCodexAutoReview } from './codex'

const ID = '019f6a46-246a-7d90-9d96-9478c99a69d0'

it('applies auto-review to generated launches and exact resumes while preserving custom policy', () => {
  expect(applyCodexAutoReview('codex', true)).toBe('codex --approve-for-me')
  expect(applyCodexAutoReview(`codex resume ${ID}`, true)).toBe(`codex resume ${ID} --approve-for-me`)
  expect(applyCodexAutoReview('codex', false)).toBe('codex')
  for (const command of ['codex -a on-request', 'codex --sandbox read-only', 'echo codex', 'codex; echo done']) {
    expect(applyCodexAutoReview(command, true)).toBe(command)
  }
})

describe('codex command builders', () => {
  it('fresh spawn is a bare codex', () => {
    expect(buildCodexCommand()).toBe('codex')
  })

  it('resume uses the subcommand form (no --resume flag in current builds)', () => {
    expect(buildCodexResumeCommand(ID)).toBe(`codex resume ${ID}`)
  })
})

describe('extractCodexResumeId', () => {
  it('extracts the uuid from a resume command', () => {
    expect(extractCodexResumeId(`codex resume ${ID}`)).toBe(ID)
  })

  it('is null for a bare codex / picker / --last (no per-session identity)', () => {
    expect(extractCodexResumeId('codex')).toBeNull()
    expect(extractCodexResumeId('codex resume')).toBeNull()
    expect(extractCodexResumeId('codex resume --last')).toBeNull()
  })

  it('is null for non-uuid ids (nothing untrusted flows onward)', () => {
    expect(extractCodexResumeId('codex resume ../../etc/passwd')).toBeNull()
    expect(extractCodexResumeId('codex resume my-session-name')).toBeNull()
  })

  it('is null for claude commands and undefined input', () => {
    expect(extractCodexResumeId(`claude --resume ${ID}`)).toBeNull()
    expect(extractCodexResumeId(undefined)).toBeNull()
  })
})


import { applyCodexStartupConfig } from './codex'
it.each([
  '/opt/homebrew/bin/codex', "'/Applications/Codex CLI/bin/codex'", '"/Applications/Codex CLI/bin/codex"',
  '"C:\\Program Files\\Codex\\codex.exe"', 'codex.cmd', 'codex.bat',
])('suppresses startup updates for the explicit executable %s', executable => {
  const command = executable + ' -s read-only -a never'
  const prepared = applyCodexStartupConfig(command)
  expect(prepared).toBe(executable + ' -c check_for_update_on_startup=false -s read-only -a never')
  expect(applyCodexStartupConfig(prepared)).toBe(prepared)
})
it.each(['codex','codex --approve-for-me',`codex resume ${ID}`])('disables startup updates for HW launch %s',command=>{
 expect(applyCodexStartupConfig(command)).toBe(command+' -c check_for_update_on_startup=false')
})
it('puts startup config before a quoted initial prompt, never into its text',()=>{
 expect(applyCodexStartupConfig("codex 'read the brief; then work'" )).toBe("codex -c check_for_update_on_startup=false 'read the brief; then work'")
 expect(applyCodexStartupConfig("codex -- 'my prompt'")).toBe("codex -c check_for_update_on_startup=false -- 'my prompt'")
})
it('does not rewrite a custom wrapper or add a second override',()=>{
 expect(applyCodexStartupConfig("my-wrapper codex")).toBe("my-wrapper codex")
 const line=applyCodexStartupConfig('codex');expect(applyCodexStartupConfig(line)).toBe(line)
})

import { applyCodexRestrictedFolders, codexRestrictedFlag } from './codex'
describe('577 r2: the session override, in the only form Codex 0.166 obeys', () => {
  it('a table, one entry per folder; the dotted form is taken without a word and does nothing', () => {
    expect(codexRestrictedFlag(['/w/p/a', '/w/p'], 'darwin')).toBe(`-c 'projects={"/w/p/a"={trust_level="untrusted"},"/w/p"={trust_level="untrusted"}}'`)
  })
  it('a space or a dot in a path stays inside the quotes, and a quote in one cannot end them', () => {
    expect(codexRestrictedFlag(['/App Support/p.v2'], 'darwin')).toBe(`-c 'projects={"/App Support/p.v2"={trust_level="untrusted"}}'`)
    expect(codexRestrictedFlag([`/w/it's`], 'darwin')).toBe(`-c 'projects={"/w/it'\\''s"={trust_level="untrusted"}}'`)
    expect(codexRestrictedFlag(['/w/a"b'], 'darwin')).toBe(`-c 'projects={"/w/a\\"b"={trust_level="untrusted"}}'`)
  })
  it('Windows: double quotes for its shells, literal strings for its backslashes', () => {
    expect(codexRestrictedFlag(['C:\\w\\My Proj.v2'], 'win32')).toBe(`-c "projects={'C:\\w\\My Proj.v2'={trust_level='untrusted'}}"`)
  })
  it.each(['C:\\w\\$(calc)', 'C:\\w\\a`b', 'C:\\w\\%PATH%', 'C:\\w\\a&b', 'C:\\w\\a^b', `C:\\w\\it's`, 'C:\\w\\a"b', 'C:\\w\\a|b', 'C:\\w\\a<b', 'C:\\w\\(a)'])('Windows: %s can\'t be typed safely, so there is no flag', (folder) => {
    expect(codexRestrictedFlag([folder], 'win32')).toBeNull()
    expect(applyCodexRestrictedFolders(`codex ${'-c check_for_update_on_startup=false'}`, [folder], 'win32')).toBeNull()
  })
  it.each(['/w/a\x7fb', '/w/a\nb', '/w/a\x1b[Ab', '/w/a\x15b'])('a control character edits the typed line, whatever the quotes: %j', (folder) => {
    expect(codexRestrictedFlag([folder], 'darwin')).toBeNull()
    expect(codexRestrictedFlag([folder], 'win32')).toBeNull()
  })
  it('one bad name among good ones is enough', () => {
    expect(codexRestrictedFlag(['/w/ok', '/w/a\x7fb'], 'darwin')).toBeNull()
  })
  const flag = codexRestrictedFlag(['/w/a'], 'darwin')
  const startup = '-c check_for_update_on_startup=false'
  it('lands beside the startup flag on every launch form, so before a prompt and never inside one', () => {
    expect(applyCodexRestrictedFolders(`codex --approve-for-me ${startup}`, ['/w/a'], 'darwin')).toBe(`codex --approve-for-me ${startup} ${flag}`)
    expect(applyCodexRestrictedFolders(`codex resume 01a1b41a-88ce-7d93-98af-564de6c57f7a ${startup}`, ['/w/a'], 'darwin')).toContain(`${startup} ${flag}`)
    expect(applyCodexRestrictedFolders(`codex ${startup} 'read the brief'`, ['/w/a'], 'darwin')).toBe(`codex ${startup} ${flag} 'read the brief'`)
  })
  it('works on the whole typed line, and a second look adds nothing', () => {
    const line = `\x15 true launch; codex ${startup}\r`
    const once = applyCodexRestrictedFolders(line, ['/w/a'], 'darwin')!
    expect(once).toBe(`\x15 true launch; codex ${startup} ${flag}\r`)
    expect(applyCodexRestrictedFolders(once, ['/w/a'], 'darwin')).toBe(once)
  })
  it('no folders, or a wrapper\'s own line: untouched', () => {
    expect(applyCodexRestrictedFolders(`codex ${startup}`, [], 'darwin')).toBe(`codex ${startup}`)
    expect(applyCodexRestrictedFolders('my-wrapper codex', ['/w/a'], 'darwin')).toBe('my-wrapper codex')
  })
  it('a path with a dollar sign goes in as written', () => {
    expect(applyCodexRestrictedFolders(`codex ${startup}`, ['/w/$&'], 'darwin')).toContain('"/w/$&"=')
  })
})

