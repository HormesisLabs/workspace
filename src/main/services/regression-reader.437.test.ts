import { it, expect, vi } from 'vitest'
vi.mock('child_process',()=>{const execFile=(_exe:unknown,_args:unknown,_opts:unknown,cb:(e:Error,s:string)=>void)=>cb(Object.assign(new Error('ps interrupted after output'),{code:2}),'6000 4242 Fri Oct 17 05:41:00 2026 claude --resume original\n');return {execFile,default:{execFile}}})
import {readProcessTable} from './pane-claude-process'
it('a pid-specific ps error is final even when stdout contains a complete row',async()=>{
 await expect(readProcessTable({pids:[6000]})).rejects.toThrow('ps interrupted after output')
})
