import { it, expect, vi } from 'vitest'
import { DraftInbox, type InboxDeliveryResult } from './draft-inbox'

let session = 'initial'
let hold: boolean
let sent: string[]
let release: ((r: InboxDeliveryResult) => void) | undefined
let inbox: DraftInbox
const pending: Promise<InboxDeliveryResult>[] = []
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }))
vi.mock('./tab-store', () => ({ tabStore: {
  projectNameOfTab: () => null,
  findPaneById: () => ({ leaf: { sessionId: session } }),
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  getSession: () => ({}),
  queueInput: (id: string, text: string, meta: {source:string}) => {
    const h = inbox.submit(id, text, meta)
    pending.push(h.delivery)
    return h
  },
} }))

it.each(['no body delivered', 'in flight'])('settles a reclaim once with the actual inbox and a PTY result of %s', async mode => {
  const { heavySlots, resetHeavySlots } = await import('./heavy-slots')
  resetHeavySlots()
  pending.length = 0
  session = 'initial'
  hold = true
  sent = []
  release = undefined
  inbox = new DraftInbox({
    exists: () => true, quickHold: () => ({hold:false}),
    deliver: async (id) => {
      if (hold) {
        if (mode === 'in flight') return new Promise(r => {release = result => { sent.push(id); r(result) }})
        return {typed:false, submitted:false, method:'bracketed-paste', typedAt:1}
      }
      sent.push(id)
      return {typed:true, submitted:true, method:'bracketed-paste'}
    },
  })
  const b = heavySlots(), host = { availableMem:32*1024**3, freeDisk:400*1024**3 }
  const sample = () => b.feedSample([],host)
  const turn = () => new Promise(resolve => setImmediate(resolve))
  try {
    sample()
    const id = b.take({kind:'render',owner:{paneId:'same-pane',role:'tp'},pid:500}).ticket.id
    sample(); sample(); sample()
    expect(b.endedTicket(id)?.state).toBe('reclaimed')
    await vi.waitFor(() => expect(pending.length).toBe(1))
    if (mode === 'in flight') {
      sample(); sample(); await turn()
      expect(pending.length).toBe(1)
      release!({typed:true, submitted:true, method:'bracketed-paste'})
    }
    await pending[0]
    await turn()
    session = 'returned'
    hold = false
    sample(); await turn(); sample(); await turn()
    expect(sent).toEqual([mode === 'in flight' ? 'initial' : 'returned'])
  } finally { inbox.dispose(); resetHeavySlots() }
})
