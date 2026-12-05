import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 439 slice 1: the Electron side of shared keys. The allow card follows 433's Needs-you contract; the founder's Org
 * page acts only over renderer IPC from the app's top frame; nothing logged, toasted, sent or queued holds a value.
 * Made-up values only.
 */
const FAKE = 'fake-sk-ORG-0000-NOT-REAL'
const FAKE2 = 'fake-sk-ORG-1111-NOT-REAL'
const dir = mkdtempSync(join(tmpdir(), 'hw439-host-'))

const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, params: unknown) => Promise<unknown>>(),
  prefixes: new Map<string, (action: string) => Promise<void> | void>(),
  toasts: [] as unknown[],
  resolved: [] as string[],
  queued: [] as Array<{ id: string; text: string; meta: unknown }>,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  logs: [] as string[],
  ever: [] as unknown[],
  mainFrame: { id: 'top' },
}))

vi.mock('electron', () => {
  const sender = { mainFrame: h.mainFrame, send: (channel: string, payload: unknown) => { h.ever.push(payload); h.sent.push({ channel, payload }) } }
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
vi.mock('../logger', () => ({ getLogger: () => ({ info: (m: string) => h.logs.push(m), warn: (m: string) => h.logs.push(m), error: (m: string) => h.logs.push(m), debug: (m: string) => h.logs.push(m) }) }))
vi.mock('../toast', () => ({ pushToast: (p: unknown) => { h.ever.push(p); h.toasts.push(p); return `key-${h.toasts.length}` }, resolveAttentionNotice: (k: string) => h.resolved.push(k) }))

vi.mock('../database', () => ({ getDb: () => ({}), domains: {} }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => undefined } }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => ({ PATH: '/bin' }) }))
vi.mock('../pty-manager', () => ({
  ptyManager: {
    getSession: () => ({}),
    queueInput: (id: string, text: string, meta: unknown) => { h.ever.push(text); h.queued.push({ id, text, meta }); return { delivery: Promise.resolve(), decided: Promise.resolve() } },
  },
}))

const { startSecrets, secretsStore, raiseSecretCard } = await import('./host')
const { secretAskOf, secretAskTask } = await import('../../../shared/secret-ask')
const { classifyNeedsYou } = await import('../../../shared/needs-you-class')
const { resetRedactorForTest } = await import('./redactor')
const { IPC } = await import('../../../shared/ipc-channels')
const { FEATURES } = await import('../../../shared/feature-flags')
const { orgDisplayName } = await import('../../../shared/secrets')
/** D5: neutral in the public build, the founder's name in the founder build. */
const ORG_NAME = orgDisplayName(FEATURES.founderTools)
const electron = await import('electron') as unknown as { __sender: { mainFrame: unknown } }

const topFrame = () => ({ sender: electron.__sender, senderFrame: h.mainFrame })
const subFrame = () => ({ sender: electron.__sender, senderFrame: { id: 'iframe' } })
const ipc = (ch: string, frame: unknown, params?: unknown) => h.handlers.get(ch)!(frame, params)

afterAll(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { h.toasts.length = 0; h.queued.length = 0; h.sent.length = 0; h.resolved.length = 0 })

startSecrets()

/** A project key the founder typed in p1, then shared from the Org page (IPC). */
async function sharedKey(name: string, share: unknown = { projects: ['p2'] }) {
  const { request } = await secretsStore().request({ projectId: 'p1', projectName: 'Roboshop', name, purpose: 'voiceovers', scope: 'project', destinations: ['exec'], requesterPaneId: 'pane-n', requesterSessionId: 'sess-n', requestedBy: 'Nora' })
  await ipc(IPC.SECRETS_SUBMIT, topFrame(), { requestId: request.id, value: FAKE })
  expect(await ipc(IPC.ORG_PROMOTE, topFrame(), { projectId: 'p1', name, share })).toEqual({ ok: true })
}
async function askFromBirdBite(name: string) {
  const a = await secretsStore().askOrg({ projectId: 'p2', projectName: 'BirdBite', name, purpose: 'trailer voiceover', scope: 'project', destinations: ['exec'], requesterPaneId: 'pane-z', requesterSessionId: 'sess-z', requestedBy: 'Zoe' })
  if (!a?.ok) throw new Error('no ask')
  return a.request
}


import ts from 'typescript'
// s1 r3 adaptation (hw-305): 438's dispatcher calls runToastAction, so the extracted function gets it injected too.
import { dispatchToastAction, runToastAction } from '../toast-actions'
const src=readFileSync('src/main/services/update-notifier.ts','utf8')
const ast=ts.createSourceFile('x.ts',src,ts.ScriptTarget.ES2022,true)
const node=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='registerToastActionDispatcher')!
const fn=ts.transpileModule(ts.createPrinter().printNode(ts.EmitHint.Unspecified,node,ast),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
new Function('ipcMain','IPC','dispatchToastAction','runToastAction',fn+';registerToastActionDispatcher(()=>null,true)')({handle:(ch:string,cb:any)=>h.handlers.set(ch,cb)},IPC,dispatchToastAction,runToastAction)
const settle=async()=>{for(let i=0;i<12;i++)await secretsStore().ready()}
void [secretAskOf,secretAskTask,classifyNeedsYou,ORG_NAME,FAKE2,readdirSync]
describe('Hana 439 independent Allow alias boundary',()=>{
 it.each(['subframe','foreign-webcontents','topframe'])('generic toast action from %s',async(kind)=>{
  const name='ALIAS_'+kind.replace(/-/g,'_').toUpperCase();await sharedKey(name);const ask=await askFromBirdBite(name);raiseSecretCard(ask,{again:false});
  expect(await secretsStore().checkUse('p2',[name],'exec',{paneId:'pane-z',agent:'Zoe'})).toMatchObject({ok:false});
  const event=kind==='topframe'?topFrame():kind==='subframe'?subFrame():{sender:{mainFrame:h.mainFrame},senderFrame:h.mainFrame};
  await ipc(IPC.TOAST_ACTION,event,{toastId:'invented-id',action:'secrets:allow:'+ask.id});await settle();
  expect((await secretsStore().getRequest(ask.id))?.status,'only the app top frame may allow via any alias').toBe(kind==='topframe'?'set':'pending');
  expect((await secretsStore().checkUse('p2',[name],'exec',{paneId:'pane-z',agent:'Zoe'})).ok).toBe(kind==='topframe');
 });
})
