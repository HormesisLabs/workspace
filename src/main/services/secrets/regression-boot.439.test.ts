import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'

/**
 * 306 r3 (F4): the boot unlock is SUCCESS-ONLY. A store holding a value this machine cannot decrypt (here: a fake
 * ciphertext the fake keychain rejects) stays locked for the session: the redactor stays blocked, the human is told,
 * and only revoking the undecryptable secret unlocks it. No real keychain, no real value.
 */
const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw306-unlock-')))
const h = vi.hoisted(() => ({ toasts: [] as Array<{ title: string; detail?: string }> }))

vi.mock('electron', () => ({
  app: { getPath: () => dir },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => undefined },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ok:${s}`),
    decryptString: (b: Buffer) => { const t = b.toString(); if (!t.startsWith('ok:')) throw new Error('bad ciphertext'); return t.slice(3) },
  },
}))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined }) }))
vi.mock('../toast', () => ({ pushToast: (p: { title: string; detail?: string }) => { h.toasts.push(p); return 'k' }, resolveAttentionNotice: () => undefined }))
// s1 r2 adaptation: host now registers its secret toast actions as sender-checked (the agent's review #1).
vi.mock('../toast-actions', () => ({ registerToastActionPrefix: () => () => undefined, registerSenderCheckedToastActionPrefix: () => () => undefined }))
vi.mock('../database', () => ({ getDb: () => ({}), domains: {} }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => undefined } }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => ({}) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSession: () => undefined, queueInput: () => ({ delivery: Promise.resolve() }) } }))


vi.mock('../settings',()=>({getPerformancePrefsSync:()=>({scrollbackMB:16})}))
const FAKE='fake-HANA-SHARED-BOOT-NOT-A-REAL-KEY';
mkdirSync(join(dir,'secrets'),{recursive:true});
afterAll(()=>{vi.resetModules()});
it.each(['project','shared','shared-locked'])('boot redaction covers %s store',async(kind)=>{
 vi.resetModules();h.toasts.length=0;
 const enc=Buffer.from(kind==='shared-locked'?'unreadable':`ok:${FAKE}`).toString('base64');
 const common={name:'BOOT_KEY',enc,last4:'KEY',createdAt:'',lastUsedAt:null,purpose:'test',destinations:['exec']};
 writeFileSync(join(dir,'secrets','store.json'),JSON.stringify({version:1,requests:[],usedPanes:['used-pane'],secrets:kind==='project'?[{...common,projectId:'p1',updatedAt:'',consumers:[],scope:'project',requesterPaneId:null,requestedBy:'test'}]:[],orgSecrets:kind!=='project'?[{...common,share:'all',rotatedAt:null}]:[],orgGrants:[]}));
 const host=await import('./host');const red=await import('./redactor');const journal=await import('../scrollback-journal');
 host.beginSecretsRedaction();
 expect.soft(red.redactionPending(),'boot must hold secret-using panes before async decrypt').toBe(true);
 journal.appendScrollback('used-pane',`restored ${FAKE}\r\n`);
 await red.whenRedactionReady(5000);
 const output=await journal.readScrollback('used-pane');await journal.flushAll();
 expect.soft(output,'resumed output must never expose the shared value').not.toContain(FAKE);
 // s1 r2 adaptation: a pane held by a FAILED unlock is never written (306 r4), so no file is the strictest pass (as wiring.test.ts reads it).
 const logPath=join(dir,'scrollback','used-pane.log');const disk=existsSync(logPath)?readFileSync(logPath,'utf8'):'';expect.soft(disk,'saved journal must not contain the value').not.toContain(FAKE);
 if(kind==='shared-locked')expect.soft(red.redactionBlocked(),'undecryptable shared-only store must keep exposure held').toBe(true);
 journal.dropScrollback('used-pane');red.resetRedactorForTest();
});
