import { it, expect } from 'vitest'
import { ComposerTracker, type ComposerKey, type ComposerReading } from './composer-state'

/**
 * 672b: one test per transition of the composer state machine (docs/composer-state.md). The screen is a fake: a
 * snapshot is the composer's signature (null = no composer on screen) and what it reads.
 */
type Snap = { sig: string | null; reading: ComposerReading }
const view = { signature: (s: Snap) => s.sig, reading: (s: Snap) => s.reading }
const EMPTY: Snap = { sig: '› (placeholder)@2', reading: 'empty' }
const TEXT: Snap = { sig: '› hello@7', reading: 'text' }
const RECALL_RELEASE = 300_000

/** A tracker over a fake mirror: `out` receives a chunk (numbered in order), `parse` parses everything received so far
 *  (each chunk read as the snapshot it was received with). */
function rig() {
  const t = new ComposerTracker<Snap>(view)
  let screen: Snap = EMPTY
  const pending: Array<{ seq: number; snap: Snap }> = []
  let fed = 0, parsed = 0, now = 1_000_000
  return {
    t,
    get now() { return now },
    advance(ms: number) { now += ms },
    out(snap: Snap) { pending.push({ seq: ++fed, snap }) },
    parse() { for (const c of pending.splice(0)) { screen = c.snap; parsed = c.seq; t.parsed(c.seq, now, () => screen) } },
    key(kind: ComposerKey) { t.key(kind, now, fed, parsed, () => screen) },
    settle(opts: { behind?: boolean } = {}) { return t.settle(now, { behind: opts.behind ?? pending.length > 0, snap: () => screen }, RECALL_RELEASE) },
    show(snap: Snap) { this.out(snap); this.parse() },
  }
}


const start=(label:string)=>{
 const r=rig()
 if(label==='noText')r.key('noInsert')
 if(label==='shownEmpty'){r.key('insert');r.show(TEXT);r.key('noInsert');r.show(EMPTY)} // r3: keys must prove it empty
 if(label==='pending-draft')r.key('insert')
 if(label==='pending-recall')r.key('recall')
 return r
}
for(const mode of ['clean','noText','shownEmpty','pending-draft','pending-recall']){
 for(const key of ['insert','recall','noInsert','submit'] as const){
  it(mode+' then '+key,()=>{
   const r=start(mode);r.key(key)
   // 672b r3: keys are replayed. One typed character then a Backspace PROVES it empty again (quiet, no write until the
   // screen agrees twice); an Enter on a provably empty composer sends nothing (no send recorded).
   if(mode==='pending-draft'&&key==='noInsert'){expect([r.t.phase,r.t.hold(),r.t.state.submitAt!==undefined]).toEqual(['noText','quiet',false]);return}
   // 672b r4: an Enter (no popup open, no Esc before it) SENDS the composer: proven empty again (quiet, no write until seen).
   if(mode.startsWith('pending')&&key==='submit'){expect([r.t.phase,r.t.hold(),r.t.state.submitAt!==undefined]).toEqual(['noText','quiet',true]);return}
   const pending=mode.startsWith('pending')||key==='insert'||key==='recall'
   const draft=mode==='pending-draft'||key==='insert'
   expect([r.t.phase,r.t.hold(),r.t.state.submitAt!==undefined]).toEqual([pending?'pending':'noText',pending?(draft?'draft':'blocked'):'quiet',mode.startsWith('pending')&&key==='submit'])
  })
 }
 for(const read of ['text','empty',null] as const){
  it(mode+' sees '+read,()=>{
   const r=start(mode),prev=[r.t.phase,r.t.hold()];r.show({sig:'different-signature',reading:read})
   // 672b r3 (asymmetric safety): an empty redraw is no proof against keys that may have added text: nothing to ask (no
   // text visible), but no write (blocked) until the keys prove it empty or a turn boundary / the countdown releases.
   const emptyAfter=mode==='pending-draft'||mode==='pending-recall'?['pending','blocked']:['shownEmpty','quiet']
   expect([r.t.phase,r.t.hold()]).toEqual(mode==='clean'||read===null?prev:read==='text'?['pending','draft']:emptyAfter)
  })
 }
}
