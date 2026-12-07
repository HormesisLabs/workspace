import { afterEach, expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, lstat } from 'fs/promises'
import { join, relative } from 'path'
import { tmpdir } from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { buildAntigravityCommand, antigravityPromptReady, antigravityComposer, discoverAntigravity, extractAntigravityMessage, antigravityGrowing, removeAntigravityTempDir } from './antigravity'
import { antigravityAdapter } from './agent-adapters/antigravity'
import { readAgentLastMessage } from './agent-last-message'
import { detectAgentDialog, visibleText } from './agent-dialogs'
import { visibleAgentStatus } from '../../shared/agent-visible-status'
import { requestedResume, resumeCommand } from './canonical-resume'

const roots: string[] = []
afterEach(async () => { for (const p of roots.splice(0)) await rm(p, { recursive: true, force: true }) })
const present = (p: string) => lstat(p).then(() => true, () => false)
it("removes the pane's own mkdtemp hw-agy- folder on exit", async () => {
  const mine = await mkdtemp(join(tmpdir(), 'hw-agy-'))
  roots.push(mine)
  await writeFile(join(mine, 'pane.log'), 'x')
  expect(await removeAntigravityTempDir(mine)).toBe(true)
  expect(await present(mine)).toBe(false)
})
// Codex review of 50f23125 (tmp/reviews/329-50f23125): a folder Workspace did not make is never removed, whatever its name.
it.each(['absolute user path', 'relative path', 'symlink ancestor'])('keeps a hw-agy-named folder outside the real tmpdir: %s', async (mode) => {
  const root = await mkdtemp(join(tmpdir(), 'cleanup-review-'))
  roots.push(root)
  const user = join(root, 'user-data')
  await mkdir(user)
  const victim = join(user, 'hw-agy-AbC123')
  await mkdir(victim)
  const marker = join(victim, 'keep.txt')
  await writeFile(marker, 'user data')
  let dir = victim
  if (mode === 'relative path') dir = relative(process.cwd(), victim)
  if (mode === 'symlink ancestor') {
    await symlink(user, join(root, 'alias'))
    dir = join(root, 'alias', 'hw-agy-AbC123')
  }
  expect(await removeAntigravityTempDir(dir)).toBe(false)
  expect(await readFile(marker, 'utf8')).toBe('user data')
})
it('keeps empty and substring-only names, and never follows a hw-agy-named symlink inside tmpdir', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cleanup-review-'))
  roots.push(root)
  const victim = join(root, 'contains-hw-agy-only')
  await mkdir(victim)
  const marker = join(victim, 'keep.txt')
  await writeFile(marker, 'user data')
  const link = join(tmpdir(), `hw-agy-${Math.random().toString(36).slice(2, 8).padEnd(6, 'x')}`)
  await symlink(victim, link)
  roots.push(link)
  for (const dir of [undefined, '', victim, join(tmpdir(), 'hw-agy-'), join(tmpdir(), 'hw-agy-toolong1')]) expect(await removeAntigravityTempDir(dir)).toBe(false)
  expect(await removeAntigravityTempDir(link)).toBe(false)
  expect(await present(link)).toBe(true)
  expect(await readFile(marker, 'utf8')).toBe('user data')
})
it('refuses inline briefs and resumes only an exact conversation id', () => {
  expect(buildAntigravityCommand()).toBe('agy')
  expect(() => buildAntigravityCommand({brief:'hello'})).toThrow(/queueInput/)

  expect(buildAntigravityCommand({ conversationId: '12345678-1234-1234-1234-123456789abc' })).toBe('agy --conversation 12345678-1234-1234-1234-123456789abc')
  expect(() => buildAntigravityCommand({ conversationId: '../bad' })).toThrow()
  expect(resumeCommand(requestedResume('antigravity', '12345678-1234-1234-1234-123456789abc')!)).toBe('agy --conversation 12345678-1234-1234-1234-123456789abc')
})
it('runs the fake agy in an isolated home and resumes its exact transcript', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hw-544-fake-')); roots.push(root)
  const run = promisify(execFile) // hermetic-env: every call below passes an explicit isolated env
  const fixture = join(process.cwd(), 'src/test/fixtures/fake-agy.mjs')
  const env = { PATH: process.env.PATH, HOME: root, HW_AGY_FIXTURE_HOME: root }
  const result = await run(process.execPath, [fixture, '-p', 'hi', '--output-format', 'json'], { cwd: root, env })
  const id = JSON.parse(result.stdout).conversation_id
  expect(await discoverAntigravity({ root: join(root, '.gemini/antigravity-cli/brain'), cwd: root, since: Date.now() - 10000 })).toMatchObject({ conversationId: id })
  const resumed = await run(process.execPath, [fixture, '--conversation', id, '-p', 'again'], { cwd: root, env })
  expect(JSON.parse(resumed.stdout).conversation_id).toBe(id)
  const interactive = await new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, [fixture, '--conversation', id, '-i', 'first brief'], { cwd: root, env }, (err, stdout) => err ? reject(err) : resolve(stdout))
    child.stdin!.end('/quit\n')
  })
  expect(interactive).toContain('> ')
  const transcript = await readFile(join(root, '.gemini/antigravity-cli/brain', id, '.system_generated/logs/transcript.jsonl'), 'utf8')
  expect(transcript).toContain('first brief')
  const path = join(root, '.gemini/antigravity-cli/brain', id, '.system_generated/logs/transcript.jsonl')
  expect(await readAgentLastMessage({ paneKind:'antigravity', antigravitySessionId:id, cwd:root }, 1000, { resolvePath:async()=>path })).toMatchObject({ found:true, conversationId:id, text:'fake answer: first brief', turnEnded:null })
  expect(antigravityGrowing(path, Date.now())).toBe(true)
  expect(antigravityGrowing(path, Date.now()+5000)).toBe(false)
})
it('requires an empty composer prompt, not a banner or a consent screen', () => {
  expect(antigravityPromptReady('Antigravity\nLoading…')).toBe(false)
  expect(antigravityPromptReady('Antigravity\n> ')).toBe(true)
  expect(antigravityPromptReady('Sign in\n> ')).toBe(false)
  expect(antigravityPromptReady('Antigravity\n> human draft')).toBe(false)
  expect(antigravityComposer({ lines: ['> human draft'], cursorY: 0 })).toBe('human draft')
  expect(antigravityComposer({ lines: ['Allow this tool?', '> 1. Yes'], cursorY: 1 })).toBeNull()
  expect(antigravityComposer({ lines: ['> hello', 'world'], cursorY: 1 })).toBe('hello\nworld')
})
it('refuses a fresh directory that links to another transcript', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hw-544-link-')); roots.push(root)
  const file = join(root, 'private.jsonl')
  await writeFile(file, JSON.stringify({ type: 'USER_INPUT', workspacePaths: ['/test'], content: 'not ours' }))
  const dir = join(root, '12345678-1234-1234-1234-123456789abc', '.system_generated/logs')
  await mkdir(dir, { recursive: true }); await symlink(file, join(dir, 'transcript.jsonl'))
  expect(await discoverAntigravity({ root, cwd: '/test', since: Date.now() - 10000 })).toBeNull()
})
it('never declares a planner response complete without an explicit marker', () => {
  const rows = [{ type: 'USER_INPUT', content: 'hi' }, { type: 'PLANNER_RESPONSE', content: 'answer' }]
  expect(extractAntigravityMessage(rows)).toMatchObject({ text: 'answer', fromCurrentTurn: true, turnEnded: null })
  expect(extractAntigravityMessage([...rows, { type: 'USER_INPUT', content: 'next' }])).toMatchObject({ text: 'answer', fromCurrentTurn: false, turnEnded: false })
})
it('binds only a unique fresh transcript with matching workspace, never guesses between siblings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hw-544-test-')); roots.push(root)
  const since = Date.now() - 1000
  const create = async (id: string, cwd: string) => {
    const dir = join(root, id, '.system_generated', 'logs'); await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'transcript.jsonl'), JSON.stringify({ type: 'USER_INPUT', workspacePaths: [cwd], content: 'hi' }) + '\n')
  }
  await create('12345678-1234-1234-1234-123456789abc', '/test')
  expect(await discoverAntigravity({ root, cwd: '/else', since })).toBeNull()
  expect(await discoverAntigravity({ root, cwd: '/test', since: Date.now() + 10000 })).toBeNull()
  expect(await discoverAntigravity({ root, cwd: '/test', since })).toMatchObject({ conversationId: '12345678-1234-1234-1234-123456789abc' })
  await create('22345678-1234-1234-1234-123456789abc', '/test')
  expect(await discoverAntigravity({ root, cwd: '/test', since })).toBeNull()
})

it('labels a missing agy as Antigravity, never Claude', () => {
  expect(visibleAgentStatus('gone', false, {cliMissing:'antigravity'})).toMatchObject({availability:'antigravity-missing'})
})

it('reads the fresh real 1.4.12 transcript timestamp field', () => {
  const rows = [{type:'USER_INPUT',created_at:'2026-11-01T07:04:40Z',content:'hi'}, {type:'PLANNER_RESPONSE',status:'DONE',created_at:'2026-11-01T07:04:41Z',content:'ok'}]
  expect(extractAntigravityMessage(rows)).toMatchObject({text:'ok',timestamp:Date.parse('2026-11-01T07:04:41Z'),turnEnded:null})
})

it('binds concurrent same-cwd panes by their own fresh CLI log, without transcript cwd metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hw-544-log-')); roots.push(root)
  const id = '12345678-1234-1234-1234-123456789abc'
  const dir = join(root, id, '.system_generated/logs'); await mkdir(dir, {recursive:true})
  await writeFile(join(dir, 'transcript.jsonl'), JSON.stringify({type:'USER_INPUT',content:'hi'}))
  const logPath = join(root, 'pane.log')
  await writeFile(logPath, `I server.go:315] Creating CLI server backend: product=antigravity workspaceDirs=[${root}] appDataDir=/unused
I server.go:1241] Created conversation ${id} (backend=BACKEND_TYPE_UNSPECIFIED)
`)
  expect(await discoverAntigravity({root,cwd:root,since:Date.now()-1000,logPath})).toMatchObject({conversationId:id})
  expect(await discoverAntigravity({root,cwd:'/else',since:Date.now()-1000,logPath})).toBeNull()
  expect(await discoverAntigravity({root,cwd:root,since:Date.now()+1000,logPath})).toBeNull()
  expect(await discoverAntigravity({root,cwd:root,since:Date.now()-1000,logPath,excludeIds:new Set([id])})).toBeNull()
  await writeFile(logPath, `Created conversation ${id} (backend=BACKEND_TYPE_UNSPECIFIED)
Created conversation 22345678-1234-1234-1234-123456789abc (backend=BACKEND_TYPE_UNSPECIFIED)
`)
  expect(await discoverAntigravity({root,cwd:root,since:Date.now()-1000,logPath})).toBeNull()
})

it('recognizes the real agy folder-trust screen and holds messages for the human', () => {
  const screen = 'Do you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n> Yes, I trust this folder\n No, exit\n ↑/↓ Navigate · enter Confirm'
  expect(detectAgentDialog(visibleText(screen))).toEqual({kind:'trust',label:'trust this folder'})
  expect(detectAgentDialog(visibleText('Do you trust the contents of this project?'))).toBeNull()
})

// Opus review probe: initialPrompt is typed raw into the pane's shell (pty-manager typeLaunch), so a control
// character in it is a line-editor key, not text (tab = completion, ESC = key sequence, ^C = abort).
import { buildAntigravityCommand as opusBuild } from './antigravity'
it('opus: a brief with control characters never reaches the typed launch line raw', () => {
  for (const brief of ['col\tcode', 'log \x1b[31mred\x1b[0m', 'stop\x03 here']) {
    let line = ''
    try { line = opusBuild({ brief }) } catch { continue } // refusing it is a fix too
    expect(/[\x00-\x09\x0b-\x1f\x7f]/.test(line)).toBe(false)
  }
})

it('matches both agy and Linux symlink target antigravity in antigravityAdapter.matchProcess', () => {
  expect(antigravityAdapter.matchProcess('agy')).toBe(true)
  expect(antigravityAdapter.matchProcess('/usr/bin/agy --conversation abc')).toBe(true)
  expect(antigravityAdapter.matchProcess('/opt/google/antigravity-cli/antigravity')).toBe(true)
  expect(antigravityAdapter.matchProcess('antigravity --log-file /tmp/x')).toBe(true)
  expect(antigravityAdapter.matchProcess('agy-helper')).toBe(false)
  expect(antigravityAdapter.matchProcess('my-antigravity-tool')).toBe(false)
  expect(antigravityAdapter.matchProcess('/usr/share/antigravity/antigravity --type=renderer')).toBe(false)
  expect(antigravityAdapter.matchProcess('/usr/share/antigravity/antigravity --type=gpu-process')).toBe(false)
})
