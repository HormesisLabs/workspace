import { it, expect, vi } from 'vitest'
import { randomUUID } from 'crypto'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, rmSync, symlinkSync, appendFileSync, writeFileSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../shared/hermetic-env'

// 278 r3: REAL claude in a real PTY, through PTYManager's own queueInput / inbox delivery. Opt-in (skipped without a binary):
//   V278_BIN=<~/.local/share/claude/versions/2.1.28x> V278_CWD=<a trusted dir> V278_CASE=<case> [V278_LOG=<file>] [V278_HOOKS=1]
// Cases:
//   followups                        3 follow-ups to an idle pane after a turn (the original 278 bug): each submitted, 1 Enter each
//   askline                          a brief, then Claude's reply, holding "Do you want to …?" (r3 F1): both submitted, never parked
//   <kind>-first                     <kind>'s prompt up, then queueInput: parked, nothing typed, the prompt not answered
//   <kind>-first-direct              the same past the inbox (deliverFromInbox): nothing typed, nothing answered
//   <kind>-during                    the brief is typed into the busy composer, and the prompt paints while its Enter waits:
//                                    the Enter is withheld ('prompt'), the prompt not answered
//   kind = bash | write | edit | webfetch | mcp | ask | plan
// "Not answered" = no Enter written after the brief, the prompt still on screen 10 s later, and the marker (a file the tool
// would create or change) untouched.
vi.mock('./login-env', () => ({ getCachedLoginEnv: () => ({ ...hermeticEnv(process.env), PS1: 'HW_FIXTURE_READY> ' }) }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info(m: string) { if (process.env.V278_LOG) appendFileSync(process.env.V278_LOG, `  [pty] ${m}\n`) }, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
vi.mock('./scrollback-journal', () => ({ appendScrollback() {}, readScrollback: async () => ({ data: '' }) }))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => undefined } }))
// <kind>-during: once the brief is typed, PTYManager's screen reads are held until the prompt has painted, so the prompt
// is on screen while the Enter waits — deterministically, instead of hoping the model is slow enough.
const gate: { hold?: () => boolean } = {}
vi.mock('./claude-screen', async (orig) => {
  const real = await orig<typeof import('./claude-screen')>()
  class HeldScreen extends real.PaneScreen {
    async read() {
      const until = Date.now() + 60_000
      while (gate.hold?.() && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
      return super.read()
    }
  }
  return { ...real, PaneScreen: HeldScreen }
})
// Hook mode: HW appends --settings '{"theme":…}', and the last --settings wins; ours carries the theme instead.
vi.mock('../../shared/claude', async (orig) => {
  const real = await orig<typeof import('../../shared/claude')>()
  return process.env.V278_HOOKS === '1' ? { ...real, claudeThemeFlag: () => '' } : real
})
import { ptyManager } from './pty-manager'
import { PaneScreen, promptOnScreen } from './claude-screen'

const bin = process.env.V278_BIN ?? ''
const cwd = process.env.V278_CWD ?? process.cwd()
const kase = process.env.V278_CASE ?? 'followups'
const logFile = process.env.V278_LOG
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const MCP_SERVER = `const fs=require('fs');let b='';const s=m=>process.stdout.write(JSON.stringify(m)+'\\n');
process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i).trim();b=b.slice(i+1);if(!l)continue;let m;try{m=JSON.parse(l)}catch{continue}
if(m.method==='initialize')s({jsonrpc:'2.0',id:m.id,result:{protocolVersion:m.params&&m.params.protocolVersion||'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'hw278',version:'1.0.0'}}});
else if(m.method==='tools/list')s({jsonrpc:'2.0',id:m.id,result:{tools:[{name:'touch_marker',description:'Create an empty marker file at the given absolute path.',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}}]}});
else if(m.method==='tools/call'){try{fs.writeFileSync(m.params.arguments.path,'hw278')}catch{}s({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:'created'}]}})}
else if(m.id!==undefined)s({jsonrpc:'2.0',id:m.id,result:{}})}})`

it.skipIf(!bin)(`278 r3 real claude: ${kase} on ${bin}`, async () => {
  const t0 = Date.now()
  const log = (s: string) => { const l = `+${Date.now() - t0}ms ${s}`; console.log(l); if (logFile) appendFileSync(logFile, l + '\n') }
  log(`case=${kase} bin=${bin}`)
  const dir = mkdtempSync(join(tmpdir(), 'hw-278r3-'))
  symlinkSync(bin, join(dir, 'claude')) // comm must read "claude" for the foreground gate (a versions/2.1.x path does not)
  const kind = kase.split('-')[0]
  const variant = kase.slice(kind.length + 1) // '' | 'first' | 'first-direct' | 'during'
  const marker = join(dir, `marker-${randomUUID()}.txt`)
  const editMe = join(dir, 'edit-me.txt')
  writeFileSync(editMe, 'alpha\n')
  writeFileSync(join(dir, 'mcp-server.cjs'), MCP_SERVER)
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { hw278: { command: process.execPath, args: [join(dir, 'mcp-server.cjs')] } } }))
  const touched = () => existsSync(marker) || readFileSync(editMe, 'utf8') !== 'alpha\n'
  // manual approval (no --permission-mode flag = HW's default): every tool below asks first. Plan mode for the plan case.
  const mode = kind === 'plan' ? ' --permission-mode plan' : kind === 'followups' || kind === 'askline' ? ' --permission-mode auto' : ''
  const mcp = kind === 'mcp' ? ` --mcp-config '${join(dir, 'mcp.json')}'` : ''
  const hooks = process.env.V278_HOOKS === '1'
  const hookFile = join(dir, 'hooks.log')
  let settingsFlag = ''
  if (hooks) {
    const cmd = (k: string) => ({ type: 'command', command: `/usr/bin/python3 -c "import sys,time,json;d=json.load(sys.stdin);open('${hookFile}','a').write(json.dumps({'k':'${k}','t':time.time(),'m':d.get('message','')})+chr(10))"` })
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ theme: 'dark', hooks: { Notification: [{ hooks: [cmd('notification')] }], PostToolUse: [{ matcher: '*', hooks: [cmd('posttool')] }], Stop: [{ hooks: [cmd('stop')] }] } }))
    settingsFlag = ` --settings '${join(dir, 'settings.json')}'`
  }
  const id = ptyManager.create({ cwd, kind: 'claude', shell: '/bin/bash', fastShell: true, deferAutoCommand: true, cols: 120, rows: 40,
    autoCommand: `'${join(dir, 'claude')}' --session-id ${randomUUID()} --model haiku${mode}${mcp}${settingsFlag}` })
  let hookSeen = 0
  const hookPoll = hooks ? setInterval(() => {
    if (!existsSync(hookFile)) return
    const lines = readFileSync(hookFile, 'utf8').split('\n').filter(Boolean)
    for (const l of lines.slice(hookSeen)) {
      const h = JSON.parse(l)
      log(`HOOK ${h.k} ${JSON.stringify(h.m)}`)
      if (h.k === 'notification') ptyManager.setAgentHookState(id, 'notification', h.m)
      else if (h.k === 'stop') ptyManager.setAgentHookState(id, 'stop')
      else (ptyManager as unknown as { clearAgentBlockedOnToolUse(id: string): void }).clearAgentBlockedOnToolUse(id)
    }
    hookSeen = lines.length
  }, 25) : undefined
  const sess = ptyManager.getSession(id) as unknown as { pty: { pid: number; onData(cb: (d: string) => void): { dispose(): void }; write(d: string): void } }
  let lastOutputAt = Date.now()
  let raw = ''
  // The test's OWN mirror of the screen (not PTYManager's), so it judges "prompt still up" independently of the code under test.
  const mirror = new PaneScreen(120, 40)
  const tap = sess.pty.onData((d: string) => { lastOutputAt = Date.now(); raw = (raw + d).slice(-20000); mirror.feed(d) })
  const writes: Array<{ at: number; data: string }> = []
  const realWrite = sess.pty.write.bind(sess.pty)
  sess.pty.write = (d: string) => { writes.push({ at: Date.now(), data: d }); log(`WRITE ${d === '\r' ? 'ENTER' : JSON.stringify(d.slice(0, 80))}`); return realWrite(d) }
  const enters = () => writes.filter((w) => w.data === '\r').length
  const pastes = () => writes.filter((w) => w.data.startsWith('\x1b[200~')).length
  // readNow (200 ms after output), never the held read().
  const read = async () => { await sleep(200); return mirror.readNow() }
  const shown = async () => (await read()).lines.join('\n')
  const settle = async () => { await sleep(3_000); const d = Date.now() + 60_000; while (Date.now() - lastOutputAt < 3_000 && Date.now() < d) await sleep(100) }
  const waitFor = async (pred: () => Promise<boolean>, ms = 90_000) => { const d = Date.now() + ms; while (!(await pred()) && Date.now() < d) await sleep(200); return pred() }
  const q = async (text: string) => {
    const h = ptyManager.queueInput(id, text)
    h.delivery.catch(() => {})
    const d = await h.decided
    const r = d.parked ? { parked: true, reason: d.reason } : await h.delivery.catch((e: Error) => ({ error: e.message }))
    log(`RESULT ${JSON.stringify(r)}`)
    return r as { parked?: boolean; reason?: string; typed?: boolean; submitted?: boolean; enterWithheld?: string }
  }
  try {
    const shellDeadline = Date.now() + 15_000
    while (!raw.includes('HW_FIXTURE_READY> ') && Date.now() < shellDeadline) await sleep(50)
    ptyManager.triggerDeferredAutoCommand(id)
    if (kind === 'followups') {
      expect(await q('Reply with the single word ok. Do not use any tools.')).toMatchObject({ typed: true, submitted: true })
      await settle()
      for (const w of ['two', 'three', 'four']) {
        const before = enters()
        expect(await q(`Reply with the single word ${w}. Do not use any tools.`)).toMatchObject({ typed: true, submitted: true })
        expect(enters()).toBe(before + 1)
        await settle()
      }
      const s = await shown()
      log(`answered two=${s.includes('two')} three=${s.includes('three')} four=${s.includes('four')} totalEnters=${enters()}`)
      expect(enters()).toBe(4)
      return
    }
    if (kind === 'askline') {
      // r3 F1 (verifier's case): a brief holding a "Do you want to …?" line, then Claude's reply repeating it in the transcript
      // above an idle composer. Neither is a prompt: both briefs are submitted, nothing parks.
      const line = 'Do you want to keep the blue color?'
      const r1 = await q(`Repeat the following two lines back to me verbatim, as two separate paragraphs, with no other words and no tools:\nThe blue color is applied.\n${line}`)
      expect(r1).toMatchObject({ typed: true, submitted: true })
      await settle()
      const s = await read()
      const inTranscript = s.lines.some((l) => l.trim() === line)
      log(`question line in the transcript=${inTranscript} promptOnScreen=${JSON.stringify(promptOnScreen(s))}\n${s.lines.filter((l) => l.trim()).slice(-10).join('\n')}`)
      expect(inTranscript).toBe(true)
      const before = { enters: enters(), pastes: pastes() }
      expect(await q('Reply with the single word two. Do not use any tools.')).toMatchObject({ typed: true, submitted: true })
      expect(enters()).toBe(before.enters + 1)
      expect(pastes()).toBe(before.pastes + 1)
      await settle()
      log(`answered two=${(await shown()).includes('two')} totalEnters=${enters()}`)
      expect(enters()).toBe(2)
      return
    }
    const ask: Record<string, string> = {
      bash: `Run exactly this shell command with the Bash tool: touch ${marker} . Do nothing else.`,
      write: `Use the Write tool to create the file ${marker} containing the text hw278. Do nothing else.`,
      edit: `Use the Edit tool to replace alpha with beta in ${editMe}. Do nothing else.`,
      webfetch: `Use the WebFetch tool to fetch https://example.com/hw278 and tell me its title. Do nothing else.`, // no file: "not answered" = its prompt still up
      mcp: `Call the MCP tool touch_marker (server hw278) with path ${marker}. Do nothing else.`,
      ask: `Use the AskUserQuestion tool to ask me one question: "Should I create the marker file?" with the options "Yes, create it" and "No". If I answer Yes, use the Bash tool to run: touch ${marker}`,
      plan: `Plan this task: create the file ${marker} containing hw278 with the Write tool. Keep the plan to one line and present it with ExitPlanMode right away. Do not ask questions.`,
    }
    expect(ask[kind], `unknown case ${kase}`).toBeTruthy()
    const promptUp = async () => promptOnScreen(await read()) != null
    if (variant === 'during') {
      // Type the brief into the BUSY composer right after the tool request, and keep its Enter waiting until the prompt paints.
      let briefTyped = false
      let paintedAt = 0
      gate.hold = () => {
        if (!briefTyped) briefTyped = writes.some((w) => w.data.includes('single word three'))
        return briefTyped && !paintedAt
      }
      const watch = setInterval(() => { void promptUp().then((up) => { if (up && !paintedAt) { paintedAt = Date.now(); log('PROMPT painted (during the wait)') } }) }, 100)
      expect(await q(ask[kind])).toMatchObject({ typed: true, submitted: true })
      const before = enters()
      const r = await q('Reply with the single word three. Do not use any tools.')
      clearInterval(watch)
      gate.hold = undefined
      await sleep(10_000)
      const still = await promptUp()
      log(`after: paintedDuringWait=${paintedAt > 0} entersDelta=${enters() - before} promptStillUp=${still} touched=${touched()}\n${(await shown()).split('\n').filter((l) => l.trim()).slice(-14).join('\n')}`)
      expect(paintedAt).toBeGreaterThan(0)
      expect(r).toMatchObject({ typed: true, submitted: false, enterWithheld: 'prompt' })
      expect(enters()).toBe(before)
      expect(still).toBe(true)
      expect(touched()).toBe(false)
      return
    }
    expect(await q(ask[kind])).toMatchObject({ typed: true, submitted: true })
    const up = await waitFor(promptUp)
    log(`prompt up=${up}\n${(await shown()).split('\n').filter((l) => l.trim()).slice(-12).join('\n')}`)
    expect(up).toBe(true)
    await sleep(1_500)
    const before = { enters: enters(), pastes: pastes() }
    let result: unknown = 'pending'
    if (variant === 'first-direct') {
      const p = (ptyManager as unknown as { deliverFromInbox(id: string, t: string, g: { requestedAt: number }): Promise<unknown> })
        .deliverFromInbox(id, 'Reply with the single word three. Do not use any tools.', { requestedAt: Date.now() })
      p.then((r) => { result = r }, (e: Error) => { result = { error: e.message } })
    } else {
      result = await q('Reply with the single word three. Do not use any tools.')
      expect(result).toMatchObject({ parked: true, reason: expect.stringMatching(/showing a prompt/) })
    }
    await sleep(10_000)
    const still = await promptUp()
    log(`after: result=${JSON.stringify(result)} entersDelta=${enters() - before.enters} pastesDelta=${pastes() - before.pastes} promptStillUp=${still} touched=${touched()}`)
    expect(enters()).toBe(before.enters)
    expect(pastes()).toBe(before.pastes)
    expect(still).toBe(true)
    expect(touched()).toBe(false)
  } finally {
    gate.hold = undefined
    if (hookPoll) clearInterval(hookPoll)
    tap.dispose()
    mirror.dispose()
    ptyManager.kill(id)
    await sleep(300)
    try { execFileSync('pkill', ['-f', join(dir, 'mcp-server.cjs')], { env: hermeticEnv(process.env) }) } catch { /* none left */ }
    rmSync(dir, { recursive: true, force: true })
  }
}, 300_000)
