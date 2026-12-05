import { afterEach, describe, expect, it } from 'vitest'
import express from 'express'
import type { AddressInfo } from 'net'
import type { Server } from 'http'
import { spawn } from 'child_process'
import { mkdtempSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { trackTempDir } from '../../test-support/temp-dirs'
import { applyWorkspaceHooks } from '../claude-config'
import { hookToastScript } from '../hook-toast-script'
import { installFreshStartApi, setFreshStartHandoff } from './fresh-start-route'

// 725 r3: the installed SessionStart(clear) hook, run for real against the route: its stdout is what Claude reads.
let server: Server | null = null
afterEach(() => { server?.close(); setFreshStartHandoff(null) })

async function run(source: string, foreign = false): Promise<string> {
  const app = express()
  app.use(express.json())
  installFreshStartApi(app, (_req, _res, next) => next(), () => !foreign)
  server = app.listen(0, '127.0.0.1')
  await new Promise((r) => server!.once('listening', r))
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'fresh-hook-')))
  writeFileSync(join(dir, 'api-key'), 'k')
  writeFileSync(join(dir, 'hook.js'), hookToastScript(join(dir, 'api-key'), (server.address() as AddressInfo).port))
  const env = { ...process.env, HORMESIS_PANE_ID: 's-pm', HORMESIS_API_PORT: '', HORMESIS_API_KEY_PATH: '' }
  const child = spawn(process.execPath, [join(dir, 'hook.js'), 'fresh'], { env })
  let out = ''
  child.stdout.on('data', (c) => { out += c })
  child.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', source, session_id: 'c-new' }))
  await new Promise((r) => child.on('close', r))
  return out
}

describe('725 the SessionStart(clear) hand-off hook', () => {
  it('is installed on SessionStart with the clear matcher, beside the wake poll', () => {
    const hooks = applyWorkspaceHooks({}, 'node', '/x/hook.js') as { SessionStart: Array<{ matcher: string; hooks: Array<{ command: string; async?: boolean }> }> }
    const fresh = hooks.SessionStart.find((b) => b.hooks.some((h) => / fresh #/.test(h.command)))!
    expect(fresh.matcher).toBe('clear')
    expect(fresh.hooks[0].async).toBeUndefined()
    expect(hooks.SessionStart.some((b) => b.hooks.some((h) => / poll #/.test(h.command)))).toBe(true)
  })
  it('prints the hand-off as the new conversation\'s additionalContext', async () => {
    setFreshStartHandoff((pane, conversation) => `note for ${pane} ${conversation}`)
    expect(JSON.parse(await run('clear'))).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'note for s-pm c-new' } })
  })
  it('prints nothing when nothing waits, on another source, or from a foreign session', async () => {
    setFreshStartHandoff(() => null)
    expect(await run('clear')).toBe('')
    server!.close()
    setFreshStartHandoff(() => 'x')
    expect(await run('startup')).toBe('')
    server!.close()
    expect(await run('clear', true)).toBe('')
  })
})
