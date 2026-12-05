import {expect,it,vi,afterAll} from 'vitest'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,existsSync,rmSync} from 'fs'
import {tmpdir} from 'os'
import {join} from 'path'
import {execFileSync} from 'child_process'
import {hermeticEnv} from '../../../shared/hermetic-env'
const mock=vi.hoisted(()=>({base:'',fail:false,active:[] as {cwd:string}[],archived:[] as {cwd:string}[]}))
vi.mock('electron',()=>({app:{getPath:()=>mock.base}}))
vi.mock('../logger',()=>({getLogger:()=>({info:vi.fn(),warn:vi.fn()})}))
vi.mock('../tab-store',()=>({tabStore:{listActiveAgentPanes:()=>{if(mock.fail)throw Error('synthetic unreadable panes');return mock.active},listArchivedAgentPanes:()=>mock.archived,snapshot:()=>({tabs:{}})}}))
import {allPaneCwds,installWorkerTreesApi} from './live'
import {workerTree} from './host'
import {recordPathOf} from './sweep'
const root=realpathSync(mkdtempSync(join(tmpdir(),'hw-quill-s3-live-')))
afterAll(()=>rmSync(root,{recursive:true,force:true}))
let n=0
async function fixture(){
 const base=join(root,String(n++));mkdirSync(base);const main=join(base,'main');mkdirSync(main)
 const g=(...args:string[])=>execFileSync('git',['-c','user.name=probe','-c','user.email=probe@example.invalid',...args],{cwd:main,env:hermeticEnv(process.env,{})})
 g('init','-q','-b','main');writeFileSync(join(main,'tracked'),'base');g('add','.');g('commit','-qm','base')
 mock.base=join(base,'ud');mock.fail=false;mock.active=[];mock.archived=[]
 const r=await workerTree({cwd:main,projectId:'p',label:'probe',unique:'live'+n,base:mock.base,pressure:()=> 'ok',now:()=>1,kind:'claude',isolate:true,lead:false,sideRole:false,resume:false,spawnedByAgent:true,prepare:async()=>({cloned:[],copied:[],lacks:[],lacksMore:0,setup:null,notes:[]})})
 if(r.isolation?.mode!=='tree')throw Error('fixture failed');return r.isolation
}
// r3 (suggest-only): there is no timer and no live removal any more; the listing route is what the live side runs.
async function list(){const routes:any[]=[];const app=new Proxy({}, {get:(_o,method)=>(...args:any[])=>routes.push({method,args})});installWorkerTreesApi(app as any,vi.fn());const res:any={json:vi.fn(),status:vi.fn(()=>res)};await routes.find(r=>r.method==='get').args[2]({},res);return res.json.mock.calls[0][0]}
it('live wiring fails closed when tab-store cannot enumerate panes',async()=>{
 const f=await fixture();mock.fail=true;expect(allPaneCwds()).toBeNull() /* r2: unknown panes are null (was the '/' sentinel) */;expect((await list()).trees).toMatchObject([{action:'keep'}]);expect(existsSync(f.tree),'live fallback deleted tree while pane enumeration failed').toBe(true)
})
it('live wiring protects archived panes',async()=>{
 const f=await fixture();mock.archived=[{cwd:f.tree}];expect((await list()).trees).toMatchObject([{action:'keep',reason:'a pane works in it'}]);expect(existsSync(f.tree)).toBe(true)
})
it('GET stays read-only beside the separate authenticated reclaim transaction',async()=>{
 const f=await fixture();const routes:any[]=[];const app=new Proxy({}, {get:(_o,method)=>(...args:any[])=>routes.push({method,args})});const auth=vi.fn()
 installWorkerTreesApi(app as any,auth);expect(routes.map(r=>[r.method,r.args[0]])).toEqual([['post','/api/worker-trees/reclaim'],['get','/api/worker-trees']]);expect(routes.every(r=>r.args[1]===auth)).toBe(true)
 const res:any={json:vi.fn(),status:vi.fn(()=>res)};await routes.find(r=>r.method==='get').args[2]({},res)
 expect(res.json.mock.calls[0][0]).toMatchObject({ok:true,trees:[{action:'eligible'}]});expect(existsSync(f.tree)).toBe(true);expect(existsSync(recordPathOf(f.tree))).toBe(true)
})
