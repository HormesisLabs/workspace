import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dropPaneToken, launchTokenPrefix, mintPaneToken, PANE_TOKEN_HEADER, resetPaneTokensForTest, retiredPaneTokenCount, sessionForPaneToken } from './pane-token'
import { secretsCallerOf } from './secrets/caller'
import { redactLogData, redactSecrets, resetRedactorForTest } from './secrets/redactor'
import { dispatchToastAction, registerSenderCheckedToastActionPrefix, runToastAction } from './toast-actions'

/**
 * 439 s1 r2/r3 (the agent's reviews). The pane token proves which pane calls a secrets route; the source-pane and ancestor
 * headers do not. r3/r4: it lives in a 0600 file only the agent CLI's launch line names (never in an environment, never
 * the pane's shell), is masked from the moment it exists for the rest of the process, and retires with the PTY. Sender-checked toast actions
 * never run without the IPC event that names the sender.
 */
afterEach(() => { resetPaneTokensForTest(); resetRedactorForTest() })

const deps = {
  leafForSession: (s: string) => (s === 'sess-a' ? { tabId: 'tab-a', paneId: 'pane-a' } : s === 'sess-b' ? { tabId: 'tab-b', paneId: 'pane-b' } : null),
  projectForTab: (t: string) => (t === 'tab-a' ? 'p-acme' : t === 'tab-b' ? 'p-billy' : null),
}
const headers = (h: Record<string, string>) => (name: string) => h[name]

describe('439 r2 pane token', () => {
  it('is random per PTY, maps back to its session, and dies with it (a respawn keeps its newer token)', () => {
    const a = mintPaneToken('sess-a').token
    const b = mintPaneToken('sess-b').token
    expect(a).not.toBe(b)
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(sessionForPaneToken(a)).toBe('sess-a')
    const a2 = mintPaneToken('sess-a').token
    expect(sessionForPaneToken(a)).toBeNull()
    dropPaneToken('sess-a', a) // the old PTY's late exit
    expect(sessionForPaneToken(a2)).toBe('sess-a')
    dropPaneToken('sess-a', a2)
    expect(sessionForPaneToken(a2)).toBeNull()
    for (const bad of [undefined, '', 'x'.repeat(43), `${b}x`, 42]) expect(sessionForPaneToken(bad)).toBeNull()
  })

  it('the secrets caller is the token\'s pane and project; the source-pane and pid headers carry no authority', () => {
    const a = mintPaneToken('sess-a').token
    expect(secretsCallerOf(headers({ [PANE_TOKEN_HEADER]: a }), deps)).toEqual({ paneId: 'pane-a', sessionId: 'sess-a', projectId: 'p-acme' })
    // Pane A claims to be pane B: still pane A.
    expect(secretsCallerOf(headers({ [PANE_TOKEN_HEADER]: a, 'x-hormesis-source-pane': 'sess-b', 'x-hormesis-source-pids': '1234' }), deps)).toMatchObject({ projectId: 'p-acme' })
    // No token, or an invented one: nobody, whatever the headers claim.
    for (const h of [{ 'x-hormesis-source-pane': 'sess-b' }, { 'x-hormesis-source-pids': '1234,5678' }, { [PANE_TOKEN_HEADER]: 'A'.repeat(43), 'x-hormesis-source-pane': 'sess-b' }] as Array<Record<string, string>>) {
      expect(secretsCallerOf(headers(h), deps)).toEqual({ paneId: null, sessionId: null, projectId: null })
    }
  })
})

describe('439 r3 pane token: file, redaction, retirement', () => {
  it('lives in a 0600 file in a 0700 directory, and the file goes when the token is retired (a late old drop keeps the new one)', () => {
    const first = mintPaneToken('sess-a')
    expect(readFileSync(first.file, 'utf8') === first.token).toBe(true)
    expect(statSync(first.file).mode & 0o777).toBe(0o600)
    expect(statSync(dirname(first.file)).mode & 0o777).toBe(0o700)
    expect(first.file.includes(first.token)).toBe(false)
    const second = mintPaneToken('sess-a') // a respawn under the same id retires the first at once
    expect(existsSync(first.file)).toBe(false)
    dropPaneToken('sess-a', first.token)
    expect(existsSync(second.file)).toBe(true)
    dropPaneToken('sess-a', second.token)
    expect(existsSync(second.file)).toBe(false)
  })

  it('is redacted from mint (journal text, logger arguments) and stays masked after retirement for the rest of the process (r4)', () => {
    const { token } = mintPaneToken('sess-a')
    const line = `HORMESIS_PANE_TOKEN=${token}`
    expect(redactSecrets(line)).toBe('HORMESIS_PANE_TOKEN=[secret:HORMESIS_PANE_TOKEN]')
    expect(JSON.stringify(redactLogData([line, { env: { t: token } }, new Error(token)])).includes(token)).toBe(false)
    expect(redactSecrets(Buffer.from(token).toString('base64')).includes('[secret:HORMESIS_PANE_TOKEN]')).toBe(true)
    dropPaneToken('sess-a') // retired: never valid again, still masked (output may be held anywhere and released later)
    expect(sessionForPaneToken(token)).toBeNull()
    expect(retiredPaneTokenCount()).toBe(1)
    expect(redactSecrets(line)).toBe('HORMESIS_PANE_TOKEN=[secret:HORMESIS_PANE_TOKEN]')
    const next = mintPaneToken('sess-a').token // a later PTY: both masked
    expect(redactSecrets(`${token} ${next}`)).toBe('[secret:HORMESIS_PANE_TOKEN] [secret:HORMESIS_PANE_TOKEN]')
  })

  it('r4: the launch prefix names the file for one CLI, and only a plain path (else none: fail closed)', () => {
    const { file } = mintPaneToken('sess-a')
    expect(launchTokenPrefix(file)).toBe(`HORMESIS_PANE_TOKEN_FILE=${file}`)
    for (const bad of [undefined, '', '/tmp/a b/c', "/tmp/a'b", '/tmp/$(x)', '/tmp/a;b']) expect(launchTokenPrefix(bad)).toBeNull()
  })
})

describe('439 r2 sender-checked toast actions', () => {
  it('get the IPC event; without one they are refused and never run, and never fall through to a plain handler', async () => {
    const seen: unknown[] = []
    const off = registerSenderCheckedToastActionPrefix('probe439:allow:', (action, toastId, event) => { seen.push([action, toastId, event]) })
    const event = { sender: 'top' }
    expect(dispatchToastAction('probe439:allow:r1', 't1', event)).toBe(true)
    // r3 on hw-305 (438's dispatcher answers with a result): refused, so false, and not handed to any other handler.
    expect(dispatchToastAction('probe439:allow:r2', 't2')).toBe(false)
    expect(runToastAction('probe439:allow:r2', 't2')).toEqual({ ok: false, reason: 'not sent from the app window' })
    await vi.waitFor(() => expect(seen).toEqual([['probe439:allow:r1', 't1', event]]))
    off()
  })
})
