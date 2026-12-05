/**
 * One "machine" of the link rig (scripts/link-rig.mjs): its own OS process, its own userData folder, link key,
 * records and mailbox, a REAL gateway (unix socket / named pipe) and the REAL hormesis-link helper on the dial side,
 * so the bytes between two rig machines are exactly the bytes an SSH hop carries (minus sshd). Its agents are a
 * fixture fleet; "typing" appends to a log, and a park switch stands in for a busy composer.
 * Control: one JSON command per stdin line, one JSON answer per stdout line ({ id, ok, ... }).
 * The link key's sealer is a fixture here (Electron's safeStorage needs the app): the rig proves the link, not it.
 */
import { createInterface } from 'readline'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadOrMintIdentity, type Sealer } from './identity'
import { LinkStore } from './store'
import { Mailbox } from './mailbox'
import { LinkTaint } from './provenance'
import { LinkGateway } from './gateway'
import { LinkService, type LocalPane } from './service'
import { dialLocal } from './dial'

const [userData, name, helper] = process.argv.slice(2)
const dir = join(userData, 'link')
const sealer: Sealer = { available: () => true, seal: (p) => Buffer.from(p).toString('base64'), unseal: (s) => Buffer.from(s, 'base64').toString() }
const id = loadOrMintIdentity(dir, sealer)
if (!id.ok) throw new Error(id.detail)

const panes: LocalPane[] = []
const projects: Array<{ id: string; name: string }> = []
const typed: Array<{ at: number; sessionId: string; text: string }> = []
const asks: unknown[] = []
let park = false
const parked: Array<(submitted: boolean) => void> = []
let answerYes = true

const service = new LinkService({
  identity: id.identity, myName: name, store: new LinkStore(dir), mailbox: new Mailbox(dir), taint: new LinkTaint(dir),
  local: {
    panes: () => panes,
    projects: () => projects,
    deliver: ({ sessionId, text }) => {
      if (park) {
        let release!: (s: boolean) => void
        const delivery = new Promise<{ submitted: boolean }>((r) => { release = (s) => { if (s) typed.push({ at: Date.now(), sessionId, text }); r({ submitted: s }) } })
        parked.push(release)
        return { decided: Promise.resolve({ parked: true, reason: 'composer busy (rig)' }), delivery }
      }
      typed.push({ at: Date.now(), sessionId, text })
      return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ submitted: true }) }
    },
    lastMessage: async (paneId) => ({ text: `rig last message of ${paneId}`, at: Date.now() }),
    redact: (t) => t,
    ownHostKeys: async () => null,
    askHuman: async (ask) => { asks.push(ask); return answerYes },
  },
  transports: {
    dial: (link) => {
      if (link.reach?.kind !== 'local') throw new Error('the rig dials local descriptors only')
      return dialLocal({ descriptor: link.reach.descriptor, helper })
    },
  },
})

const gateway = new LinkGateway({ userData, workspaceId: id.identity.workspaceId, tmpdir: tmpdir(), onConnection: (c) => { void service.accept(c.socket, c.via, c.head) } })

const reply = (msg: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(msg)}\n`)

async function run(cmd: Record<string, unknown>): Promise<Record<string, unknown>> {
  switch (cmd.op) {
    case 'info': return { workspaceId: id!.ok && id.identity.workspaceId, descriptor: gateway.descriptorPath, address: gateway.address, links: service.list() }
    case 'fleet': {
      panes.splice(0, panes.length, ...(cmd.panes as LocalPane[]))
      projects.splice(0, projects.length, ...(cmd.projects as typeof projects))
      return {}
    }
    case 'offer': return { offer: await service.offer() }
    case 'pair': return { link: await service.pair({ reach: { kind: 'local', descriptor: String(cmd.descriptor) }, code: String(cmd.code) }) }
    case 'share': return { link: await service.setGrants(String(cmd.link), { projects: cmd.projects as string[] }, 'human') }
    case 'peers': return { dir: await service.directory(String(cmd.host)) }
    case 'send': return { receipt: await service.send({ host: String(cmd.host), paneId: String(cmd.paneId), text: String(cmd.text), from: { pane: String(cmd.fromPane ?? 'rig-lead'), name: String(cmd.fromName ?? 'Rig lead') } }) }
    case 'receipt': return { receipt: service.receipt(String(cmd.opId)) }
    case 'typed': return { typed }
    case 'asks': return { asks }
    case 'park': park = cmd.on === true; return {}
    case 'release': { const n = parked.length; for (const r of parked.splice(0)) r(true); return { released: n } }
    case 'restart-pane': { const p = panes.find((x) => x.paneId === cmd.paneId); if (p) p.sessionId = `${p.sessionId}-r`; return {} }
    case 'answer': answerYes = cmd.yes === true; return {}
    case 'connect': return { link: await service.connect(String(cmd.link)) }
    case 'revoke': return { link: service.revoke(String(cmd.link)) }
    case 'list': return { links: service.list() }
    case 'counters': return { counters: service.countersOf(String(cmd.link)) }
    case 'stop': await service.stop(); await gateway.stop(); setTimeout(() => process.exit(0), 50); return {}
    default: throw new Error(`unknown op ${String(cmd.op)}`)
  }
}

async function main() {
  await gateway.start()
  service.start()
  reply({ ready: true, workspaceId: id.ok && id.identity.workspaceId, descriptor: gateway.descriptorPath })
  const rl = createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    let cmd: Record<string, unknown>
    try { cmd = JSON.parse(line) } catch { return }
    run(cmd).then((out) => reply({ id: cmd.id, ok: true, ...out }), (e) => reply({ id: cmd.id, ok: false, code: (e as { code?: string }).code ?? null, error: String(e) }))
  })
  rl.on('close', () => { void service.stop().then(() => gateway.stop()).then(() => process.exit(0)) })
}
void main()
