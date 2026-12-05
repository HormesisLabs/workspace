import { it, expect } from 'vitest'
import { detectAgentDialog, DialogWatch, visibleText } from './agent-dialogs'
it('holds the update choice on the 672b menu before the skip footer arrives', () => {
  const watch = new DialogWatch()
  watch.feed('Update available · 0.166.0 → 0.171.0', 1)
  watch.feed('› 1. Update now (runs `brew upgrade --cask codex`)', 2)
  expect(watch.current?.kind).toBe('codex-update')
})
const menu='Update available! 0.159.2 -> 0.160.0\n> 1. Update now (runs `brew upgrade --cask codex`)\n2. Skip\n3. Skip until next version\nPress enter to continue'
it('recognizes the Codex update menu before brew exists, including split paints',()=>{
 const w=new DialogWatch();w.feed('\x1b[?2004hUpdate avail',1);w.feed('able! 0.159.2 -> 0.160.0 Update now (ru',2)
 expect(w.current).toBeNull();w.feed('ns `brew upgrade --cask codex`)',3)
 expect(w.current?.kind).toBe('codex-update')
})
it.each(['Press enter to continue','enter continue · esc skip'])('recognizes the menu choice plus footer %s',footer=>{
 expect(detectAgentDialog(visibleText('3. Skip until next version '+footer))?.kind).toBe('codex-update')
})
it('an update advisory or a quoted option alone is not a menu',()=>{
 expect(detectAgentDialog(visibleText('Update available! Run brew upgrade --cask codex'))).toBeNull()
 expect(detectAgentDialog(visibleText('The option says Update now (runs brew).'))).toBeNull()
 expect(detectAgentDialog(visibleText('Press enter to continue'))).toBeNull()
})
it('navigation keeps the menu held; the human answer and updater output close it',()=>{
 const w=new DialogWatch();w.feed(menu,1);w.humanKey(2,'\x1b[B');w.feed('> 2. Skip',3);expect(w.current?.kind).toBe('codex-update')
 w.humanKey(4,'\r');expect(w.current?.kind).toBe('codex-update')
 expect(w.feed('Updating Codex via brew...',5).closed?.kind).toBe('codex-update');expect(w.current).toBeNull()
})
