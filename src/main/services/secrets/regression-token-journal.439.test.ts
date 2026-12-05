import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterAll,it,expect,vi} from 'vitest'
// Hani F.'s r2 transcript probe, adopted for s1 r3. Adaptations (s1/r3/PROBES.diff): r3's mint returns { token, file }
// (r2 returned the token); one case added per the PM's ruling 2: the same token through the logger's own hook chain.
const dir=mkdtempSync(join(tmpdir(),'hw439-hana-token-journal-'))
vi.mock('electron',()=>({app:{getPath:()=>dir}}))
vi.mock('../settings',()=>({getPerformancePrefsSync:()=>({scrollbackMB:16})}))
const {mintPaneToken,resetPaneTokensForTest}=await import('../pane-token')
const {appendScrollback,readScrollback,flushAll,dropScrollback}=await import('../scrollback-journal')
const {redactSecrets,resetRedactorForTest}=await import('./redactor')
const tokenOf=(r:unknown)=>typeof r==='string'?r:(r as {token:string}).token
afterAll(()=>{dropScrollback('synthetic-pane');resetPaneTokensForTest();resetRedactorForTest();rmSync(dir,{recursive:true,force:true})})
it('a pane environment diagnostic must not persist its bearer token in a transcript',async()=>{
 const token=tokenOf(mintPaneToken('synthetic-session'));
 appendScrollback('synthetic-pane','HORMESIS_PANE_TOKEN='+token+'\r\n');const text=await readScrollback('synthetic-pane');await flushAll();
 expect.soft(redactSecrets(token).includes(token),'shared logger/API redactor recognizes the token').toBe(false);
 expect.soft(text.includes(token),'replayed transcript exposes a live token').toBe(false);
 expect(readFileSync(join(dir,'scrollback','synthetic-pane.log'),'utf8').includes(token),'persisted transcript exposes a live token').toBe(false);
})
it('added for r3 (PM ruling 2): main.log never carries a live token, through the logger hook chain',async()=>{
 const token=tokenOf(mintPaneToken('synthetic-session-log'));
 await import('../logger')
 const log=(await import('electron-log/main')).default
 const message={data:[`spawned with HORMESIS_PANE_TOKEN=${token}`,{env:{t:token}},new Error(`bad ${token}`)],level:'info',date:new Date()} as unknown as Parameters<(typeof log.hooks)[number]>[0]
 let out=message
 for(const hook of log.hooks) out=(hook(out,log.transports.file as never,'file')||out) as typeof message
 const written=out.data.map((d)=>d instanceof Error?`${d.message}\n${d.stack}`:typeof d==='string'?d:JSON.stringify(d)).join('\n')
 expect(written.includes(token),'a log line exposes a live token').toBe(false)
 expect(written).toContain('[secret:HORMESIS_PANE_TOKEN]')
})
