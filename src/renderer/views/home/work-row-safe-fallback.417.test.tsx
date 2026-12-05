/** Review receipts display only safe text. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { WorkPanel } from '../../components/workpanel/WorkPanel'
import { workRows, applyWorkCloses } from '../home-work-model'
const now=new Date(2026,9,11,13).getTime()
const end=(paneId:string)=>({paneId,sessionId:paneId,title:'Example reviewer',projectId:'p'})
function rows(text:string,evidence?:string){return workRows({now,runs:[],agents:[],receipts:[{id:'r',at:now-1000,updatedAt:now-1000,source:end('s'),target:end('t'),kind:'review',status:'delivered',text,truncated:false,...(evidence?{closed:{at:now-1,by:'delivered' as const,evidence}}:{})}]}).rows}
function mount(rs:ReturnType<typeof rows>){const c=render(<WorkPanel rows={rs} now={now} open closedGroups={[]} sort="newest" onToggleOpen={vi.fn()} onToggleGroup={vi.fn()} onSort={vi.fn()} onSelect={vi.fn()} onOpen={vi.fn()} onShow={vi.fn()} onNeedsYou={vi.fn()} canShow={()=>true}/>).container; expect(c.querySelector('[data-work-row]')).not.toBeNull();return c}
afterEach(cleanup)
import { handoffWhat, rowTextAllowed } from './work-row-words'
it.each([
 ['Contact ada@example.test about review','ada@example.test'],
 ['Inspect passphrase sunshine before release','sunshine'],
 ['Inspect password sunshine before release','sunshine'],
 ['Inspect "pass" "sunshine" before release','sunshine'],
 ['Inspect PASS hunter2 before release','hunter2'],
 ['Inspect token abc123 before release','abc123'],
])('title never displays private value: %s',(text,bad)=>{
 const rs=rows(text),c=mount(rs)
 const title=c.querySelector('.work-panel-title strong')!.textContent!
 expect(title).not.toContain(bad)
})
it.each(['password sunshine','token abc123','PASS hunter2'])('safe folder fallback: %s',value=>{
 const c=mount(rows(`Inspect ${value} before release\nRead tmp/next191/417-safe-fallback/BRIEF.md`))
 expect(c.querySelector('.work-panel-title strong')?.textContent).toBe('417 · safe fallback')
})
it.each(['Inspect /Users/example/private/notes.md before release','Inspect https://user:pw@example.test/release before release','Inspect sk-' + 'ant-FAKE-ONLY-012345678901234567890 before release'])('raw refusal precedes cleanup: %s',text=>{
 expect(handoffWhat(text+'\nRead tmp/next191/417-safe-fallback/BRIEF.md')).toBeUndefined()
 expect(mount(rows(text+'\nRead tmp/next191/417-safe-fallback/BRIEF.md')).querySelector('.work-panel-title strong')?.textContent).toBe('417 · safe fallback')
})
it.each([
 ['VERDICT: PASS hunter2','Passed'],['VERDICT: FAIL password sunshine','Failed'],
 ['DONE: token abc123 ada@example.test /Users/example/private/notes.md','Done'],
 ['DELIVERED: arbitrary closing prose sunshine','Delivered'],
 ['NOT DELIVERED: arbitrary closing prose sunshine','Not delivered'],
])('completion draws only fixed word: %s',(e,word)=>{
 const c=mount(rows('Review the parser changes','turn: '+e))
 expect(c.querySelector('.work-panel-outcome')?.textContent).toBe(word)
 expect(c.querySelector('[data-work-row]')!.getAttribute('title')).not.toMatch(/hunter2|sunshine|abc123|ada@example|\/Users\/|arbitrary closing/)
})
it('a safe selected sentence may precede a private later sentence',()=>{
 expect(handoffWhat('Review the parser changes. password sunshine\nRead tmp/next191/417-safe-fallback/BRIEF.md')).toBe('Review the parser changes')
})
it('legacy arbitrary outcome is never drawn',()=>{
 const rs=rows('Review the parser changes').map(r=>({...r,outcome:'password sunshine'}))
 expect(mount(rs).querySelector('.work-panel-outcome')).toBeNull()
})

it.each([['Contact ada@example.test about review','ada@example.test'],['Inspect passphrase sunshine before release','sunshine']])('new title must not promote private text over safe old folder title: %s',(text,bad)=>{
 const rs=rows(text+'\nRead tmp/next191/417-safe-fallback/BRIEF.md'),c=mount(rs)
 expect(rs[0].task).toBe('417 · safe fallback')
 expect(c.querySelector('.work-panel-title strong')!.textContent).not.toContain(bad)
})

it.each(['password sunshine','ada@example.test','arbitrary closing prose'])('legacy failed completion keeps summary out of row title attribute: %s',summary=>{
 const rs=applyWorkCloses(rows('Review the parser changes'),{r:{kind:'not-delivered',summary,at:now}},now)
 const c=mount(rs)
 expect(c.querySelector('.work-panel-outcome')?.textContent).toBe('Not delivered')
 expect(c.querySelector('[data-work-row]')!.getAttribute('title')).not.toContain(summary)
})

// r6 pins: what IS displayed, not only what is not.
it.each(['Contact ada@example.test about review','Inspect passphrase sunshine before release','Inspect password sunshine before release','Inspect "pass" "sunshine" before release','Inspect PASS hunter2 before release','Inspect token abc123 before release'])('an unsafe plain brief is titled "Hand-off", in the row and its tooltip: %s',text=>{
 const c=mount(rows(text))
 expect(c.querySelector('.work-panel-title strong')!.textContent).toBe('Hand-off')
 expect(c.querySelector('[data-work-row]')!.getAttribute('title')).not.toMatch(/sunshine|hunter2|abc123|ada@example/)
})
it.each(['ada@example.test','a@b.io','Mail root@host now','Inspect passphrase sunshine','Use the pass phrase sunshine','passcode 1234','pw sunshine'])('the allow test refuses: %s',t=>expect(rowTextAllowed(t)).toBe(false))
it('an ended row\'s tooltip is its title, its fixed word and nothing from the close',()=>{
 const rs=applyWorkCloses(rows('Review the parser changes'),{r:{kind:'not-delivered',summary:'arbitrary closing prose',at:now}},now)
 expect(mount(rs).querySelector('[data-work-row]')!.getAttribute('title')).toBe('Review the parser changes\nNot delivered\nDouble-click to open')
})

// A private URL must stay out of the title and tooltip.
it.each(['https://example.test#sunshine','https://example.test?sunshine','https://example.test/a#sunshine'])('private URL cannot be promoted: %s', url=>{
 const brief=`Review ${url} before release`;
 expect(rowTextAllowed(brief)).toBe(false);
});
it.each(['https://example.test#sunshine','https://example.test?sunshine'])('private URL absent from rendered title and tooltip: %s',url=>{
 const c=mount(rows(`Review ${url} before release\nRead tmp/next191/417-safe-fallback/BRIEF.md`));
 expect(c.querySelector('.work-panel-title strong')!.textContent).not.toContain('sunshine');
 expect(c.querySelector('[data-work-row]')!.getAttribute('title')).not.toContain('sunshine');
});

it('12-character mixed-case credential value is refused even when its uppercase letter is first',()=>{
 const c=mount(rows('Inspect token Qzmxvbnlkjhg before release'));
 expect(c.querySelector('.work-panel-title strong')!.textContent).not.toContain('Qzmxvbnlkjhg');
 expect(c.querySelector('[data-work-row]')!.getAttribute('title')).not.toContain('Qzmxvbnlkjhg');
});

// r8 pins: what IS displayed for the agent's cases, and the controls that must keep passing.
it.each(['https://example.test?sunshine','https://example.test/a?sunshine','https://example.test/a?x=1','https://example.test/a?','https://user:pw@example.test/a','https://example.test/a#top','ftp://example.test/a'])('r8: a URL with a query, userinfo, fragment or other scheme refuses the text and the safe folder title shows: %s',url=>{
 expect(rowTextAllowed(`Review ${url} before release`)).toBe(false)
 const c=mount(rows(`Review ${url} before release\nRead tmp/next191/417-safe-fallback/BRIEF.md`))
 expect(c.querySelector('.work-panel-title strong')!.textContent).toBe('417 · safe fallback')
 expect(c.querySelector('[data-work-row]')!.getAttribute('title')).not.toMatch(/sunshine|x=1|pw@|#top|example\.test/)
})
it.each(['Compare https://example.test/release and rerun the gate','See https://example.test/a/b.html.','Open (https://example.test:8080/a), then rerun'])('r8 control: a plain URL still passes: %s',t=>expect(rowTextAllowed(t)).toBe(true))
it.each(['Inspect token Qzmxvbnlkjhg before release','Inspect key QZMXVBNLKJHg before release','Use the session aBcDeFgHiJkLmN now'])('r8: a 12+ character mixed-case value after a maybe-word reads "Hand-off": %s',text=>{
 expect(rowTextAllowed(text)).toBe(false)
 const c=mount(rows(text))
 expect(c.querySelector('.work-panel-title strong')!.textContent).toBe('Hand-off')
 expect(c.querySelector('[data-work-row]')!.getAttribute('title')).not.toMatch(/Qzmx|QZMX|aBcD/)
})
it.each(['Fix the session restore bug','Review the token refresh','Check the key bindings','Pass the review to Uma'])('r8 control: an ordinary title still shows: %s',t=>expect(rowTextAllowed(t)).toBe(true))
