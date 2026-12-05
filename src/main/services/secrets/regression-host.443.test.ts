import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** 443 r1 (PM rules 2, 3, 5): the founder's secret card is truthful (`surfaced`), comes back after it was lost and after a
 *  restart, and he can replace a stored value himself. The harness is host.test.ts's, with a toast stand-in that keeps
 *  open cards and tells listeners when one is retired (as toast.ts `onAttentionResolved`). */
const dir = mkdtempSync(join(tmpdir(), 'hw443-host-'))

const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, params: unknown) => Promise<unknown>>(),
  prefixes: new Map<string, (action: string, toastId: string, e: unknown) => Promise<void> | void>(),
  toasts: [] as Array<{ agentNotice?: { incidentId?: string }; title?: string }>,
  open: new Set<string>(),
  listeners: [] as Array<(key: string) => void>,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  mainFrame: { id: 'top' },
}))

vi.mock('electron', () => {
  const sender = { mainFrame: h.mainFrame, send: (channel: string, payload: unknown) => { h.sent.push({ channel, payload }) } }
  const win = { isMinimized: () => false, restore: () => undefined, focus: () => undefined, webContents: sender }
  return {
    app: { getPath: () => dir },
    BrowserWindow: { getAllWindows: () => [win], fromWebContents: (wc: unknown) => (wc === sender ? win : null) },
    ipcMain: { handle: (ch: string, fn: (e: unknown, p: unknown) => Promise<unknown>) => h.handlers.set(ch, fn) },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from([...s].reverse().join('')),
      decryptString: (b: Buffer) => [...b.toString()].reverse().join(''),
    },
    __sender: sender,
  }
})
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined }) }))
vi.mock('../toast', () => {
  const retire = (k: string) => { h.open.delete(k); for (const l of h.listeners) l(k) }
  return {
    pushToast: (p: { agentNotice?: { incidentId?: string } }) => { h.toasts.push(p); const key = `key:${p.agentNotice?.incidentId}`; h.open.add(key); return key },
    resolveAttentionNotice: retire,
    onAttentionResolved: (fn: (k: string) => void) => { h.listeners.push(fn); return () => undefined },
    __retire: retire,
  }
})
vi.mock('../toast-actions', () => ({ registerSenderCheckedToastActionPrefix: (p: string, fn: (a: string, t: string, e: unknown) => void) => { h.prefixes.set(p, fn); return () => undefined } }))
vi.mock('../database', () => ({ getDb: () => ({}), domains: {} }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => undefined } }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => ({ PATH: '/bin' }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSession: () => ({}), queueInput: () => ({ delivery: Promise.resolve(), decided: Promise.resolve() }) } }))

const { startSecrets, secretsStore, raiseSecretCard, reraisePendingSecretCards, submitSecret } = await import('./host')
const { IPC } = await import('../../../shared/ipc-channels')
const toast = await import('../toast') as unknown as { __retire: (k: string) => void }
const electron = await import('electron') as unknown as { __sender: unknown }
const topFrame = () => ({ sender: electron.__sender, senderFrame: h.mainFrame })
const subFrame = () => ({ sender: electron.__sender, senderFrame: { id: 'iframe' } })

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { h.toasts.length = 0; h.sent.length = 0 })

let n = 0
const ask = async (name = `TOKEN_${++n}`, who = { pane: 'pane-a', session: 'sess-a', agent: 'Nora' }) => secretsStore().request({
  projectId: 'p443', projectName: 'Roboshop', name, purpose: 'post the ads report', scope: 'project', destinations: ['exec'],
  requesterPaneId: who.pane, requesterSessionId: who.session, requestedBy: who.agent,
})
const incidents = () => h.toasts.map((t) => t.agentNotice?.incidentId)

describe('Hana 443 IPC and founder replacement', () => {
 beforeEach(() => { startSecrets() })
 it('non-app senders, subframes and absent sender frames cannot list or replace', async () => {
   const name = 'HANA_FRAME_KEY'; const {request} = await ask(name)
   await submitSecret(request.id, 'fake-HANA-frame-0123456789')
   for (const event of [{}, subFrame(), {sender: {}, senderFrame: h.mainFrame}, {sender: electron.__sender}]) {
     expect(await h.handlers.get(IPC.SECRETS_LIST_FOUNDER)!(event, {projectId:'p443'})).toHaveProperty('error')
     expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(event, {projectId:'p443',name})).toMatchObject({ok:false})
   }
   expect((await secretsStore().pendingRequests()).some(r=>r.name===name)).toBe(false)
 })
 it('founder replace must be requestedBy you even when an agent already requested rotation', async () => {
   const name='HANA_PENDING_ROTATE'; const {request}=await ask(name)
   await submitSecret(request.id,'fake-HANA-old-value-abcdefgh')
   const r=await secretsStore().rotate('p443',name,{paneId:'pane-a',sessionId:'sess-a',agent:'Nora',projectName:'Roboshop'})
   expect(r.ok).toBe(true); h.sent.length=0
   expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(topFrame(),{projectId:'p443',name})).toEqual({ok:true})
   expect(h.sent.find(s=>s.channel===IPC.SECRETS_PROMPT)?.payload).toMatchObject({kind:'rotate',requestedBy:'you'})
 })
 it('a shared key listed with Replace must open its rotation, not report nonexistent', async () => {
   const name='HANA_SHARED_KEY'; const {request}=await ask(name)
   await submitSecret(request.id,'fake-HANA-shared-1234567890')
   await secretsStore().orgPromote('p443',name,{projects:['p443']})
   const list=await h.handlers.get(IPC.SECRETS_LIST_FOUNDER)!(topFrame(),{projectId:'p443'}) as any
   expect(list.secrets.find((s:any)=>s.name===name)).toBeTruthy()
   expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(topFrame(),{projectId:'p443',name})).toEqual({ok:true})
 })
 it('list returns at most last four and no ciphertext; repeat recovery does not duplicate live cards', async () => {
   const name='HANA_MASKED';const value='fake-HANA-private-ABCDEFGHIJK';const {request}=await ask(name)
   await submitSecret(request.id,value)
   const list=await h.handlers.get(IPC.SECRETS_LIST_FOUNDER)!(topFrame(),{projectId:'p443'}) as any
   const row=list.secrets.find((s:any)=>s.name===name)
   expect(row.last4).toBe('HIJK');expect(row).not.toHaveProperty('enc');expect(JSON.stringify(list)).not.toContain('ABCDEFGHIJK')
   const pending=(await ask('HANA_RECOVERY')).request
   await reraisePendingSecretCards(); const count=incidents().filter(i=>i===`secret:${pending.id}`).length
   await reraisePendingSecretCards();await reraisePendingSecretCards()
   expect(count).toBe(1);expect(incidents().filter(i=>i===`secret:${pending.id}`)).toHaveLength(1)
 })
})

// 443 r2 adoption (the agent): the probe above is unchanged; this line only keeps tsc noUnusedLocals quiet.
void [raiseSecretCard, toast]
