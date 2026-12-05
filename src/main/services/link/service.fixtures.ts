import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Duplex } from 'stream'
import { duplexPair } from './pipe.fixtures'
import { ephemeralIdentity, type LinkIdentity } from './identity'
import { LinkStore } from './store'
import { Mailbox } from './mailbox'
import { LinkTaint } from './provenance'
import { LinkService, type HumanAsk, type LinkLocal, type LocalPane, type LinkNote } from './service'
import type { DialedTransport } from './dial'

/** Two (or more) link services on in-memory pipes, each with a fake machine: panes, a typing log, a human. */

export interface FakeMachine {
  name: string
  dir: string
  identity: LinkIdentity
  service: LinkService
  store: LinkStore
  mailbox: Mailbox
  taint: LinkTaint
  panes: LocalPane[]
  projects: Array<{ id: string; name: string }>
  typed: Array<{ sessionId: string; text: string; who: string }>
  asks: HumanAsk[]
  notes: LinkNote[]
  /** What the human answers next (default yes). */
  answers: boolean[]
  /** Park every delivery until `release()`. */
  parkNext: boolean
  parked: Array<{ release: (submitted: boolean) => void; stillWanted: () => boolean }>
  /** Every byte that crossed a pipe this machine dialled or accepted. */
  wireLog: string[]
  logs: Array<Record<string, unknown>>
  clock: { now: number }
  /** Tests: replace the tail read (e.g. a slow one). */
  lastMessageImpl?: (paneId: string) => Promise<{ text: string; at: number } | null>
  /** r5: the answering ends of the pipes this machine accepted (a test can stall one: `pause()`). */
  accepted: Duplex[]
}

export function makeMachine(name: string, opts: { dir?: string; identity?: LinkIdentity; clock?: { now: number }; mkdir: (prefix: string) => string; registry: Map<string, FakeMachine>; timers?: boolean; pingMs?: number }): FakeMachine {
  const dir = opts.dir ?? opts.mkdir(`hw-link-svc-${name}-`)
  const clock = opts.clock ?? { now: 1_800_000_000_000 }
  const now = () => clock.now
  const m = {
    name, dir, identity: opts.identity ?? ephemeralIdentity(), panes: [] as LocalPane[], projects: [] as Array<{ id: string; name: string }>,
    typed: [] as FakeMachine['typed'], asks: [] as HumanAsk[], notes: [] as LinkNote[], answers: [] as boolean[], parkNext: false,
    parked: [] as FakeMachine['parked'], wireLog: [] as string[], clock, accepted: [] as Duplex[],
  } as unknown as FakeMachine
  m.store = new LinkStore(dir)
  m.mailbox = new Mailbox(dir, now)
  m.taint = new LinkTaint(dir, now)
  const local: LinkLocal = {
    panes: () => m.panes,
    projects: () => m.projects,
    deliver: ({ sessionId, text, senderWho, stillWanted }) => {
      if (m.parkNext) {
        let release!: (submitted: boolean) => void
        const delivery = new Promise<{ submitted: boolean; reason?: string }>((r) => { release = (submitted) => { if (submitted) m.typed.push({ sessionId, text, who: senderWho }); r({ submitted, ...(submitted ? {} : { reason: 'withdrawn' }) }) } })
        m.parked.push({ release, stillWanted })
        return { decided: Promise.resolve({ parked: true, reason: 'the human is typing' }), delivery }
      }
      m.typed.push({ sessionId, text, who: senderWho })
      return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ submitted: true }) }
    },
    lastMessage: async (paneId) => (m.lastMessageImpl ? m.lastMessageImpl(paneId) : { text: `last message of ${paneId}`, at: clock.now }),
    redact: (t) => t.replace(/sk-SECRETVALUE123/g, '[redacted]'),
    ownHostKeys: async () => null,
    askHuman: async (ask) => { m.asks.push(ask); return m.answers.length ? m.answers.shift()! : true },
    notify: (n) => m.notes.push(n),
  }
  const log = (s: Duplex) => { s.on('data', (d: Buffer) => m.wireLog.push(d.toString('utf8'))) }
  m.logs = []
  m.service = new LinkService({
    identity: m.identity, myName: name, store: m.store, mailbox: m.mailbox, taint: m.taint, local, now, timers: opts.timers ?? false,
    ...(opts.pingMs ? { pingMs: opts.pingMs } : {}),
    log: (event, data) => m.logs.push({ event, ...(data ?? {}) }),
    transports: {
      dial: (link): DialedTransport => {
        const target = link.reach?.kind === 'local' ? opts.registry.get(link.reach.descriptor) : undefined
        const [mine, theirs] = duplexPair()
        log(mine); log(theirs)
        if (!target) setTimeout(() => theirs.destroy(), 0)
        else { target.accepted.push(theirs); void target.service.accept(theirs, 'local') }
        return { stream: mine, via: 'local', hostKey: () => null, stderr: () => '', close: () => { try { mine.end() } catch { /* gone */ } } }
      },
    },
  })
  opts.registry.set(name, m)
  return m
}

export function tmpMaker(track: (d: string) => string): (prefix: string) => string {
  return (prefix) => track(mkdtempSync(join(tmpdir(), prefix)))
}

export const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
