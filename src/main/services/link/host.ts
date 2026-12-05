import { app, BrowserWindow, safeStorage, type IpcMainInvokeEvent } from 'electron'
import { hostname, tmpdir } from 'os'
import { join } from 'path'
import { FEATURES } from '../../../shared/feature-flags'
import { getDb, domains } from '../database'
import { tabStore } from '../tab-store'
import { ptyManager } from '../pty-manager'
import { pushToast } from '../toast'
import { registerSenderCheckedToastActionPrefix } from '../toast-actions'
import { exportRedact } from './export-redact'
import { readAgentLastMessage } from '../agent-last-message'
import { getLogger } from '../logger'
import { loadOrMintIdentity, type Sealer } from './identity'
import { LinkStore } from './store'
import { Mailbox } from './mailbox'
import { LinkTaint, setLinkTaint } from './provenance'
import { LinkGateway } from './gateway'
import { LinkService, type HumanAsk, type LinkLocal, type LocalPane, type LinkNote } from './service'
import { dialLocal, dialSsh } from './dial'
import { ownHostKeys } from './host-keys'
import { formatPairingCode } from '../../../shared/link'
import { randomBytes } from 'crypto'
import { LinkAsks, LINK_NO_ACTION, LINK_YES_ACTION, codeNotice, linkedNotice } from './cards'

/**
 * The link's live ports in the app (529): this machine's panes and projects, delivery through pty-manager's own
 * draft-safe queueInput, the human's cards (two buttons, answered from the app window's top frame only, as the
 * secrets cards are), the export redactor, and the gateway. Started from index.ts only with FEATURES.workspaceLink.
 */

const log = getLogger('link')
let service: LinkService | null = null
let gateway: LinkGateway | null = null
let taint: LinkTaint | null = null

export { LINK_YES_ACTION, LINK_NO_ACTION }
/** The human's open link/share asks (cards.ts): yes only from a click in the main window's top frame. */
const asks = new LinkAsks({ push: (card) => { pushToast(card) }, newId: () => randomBytes(9).toString('hex') })

export function linkService(): LinkService | null { return service }
export function linkTaintStore(): LinkTaint | null { return taint }

const sealer: Sealer = {
  available: () => safeStorage.isEncryptionAvailable(),
  seal: (plain) => safeStorage.encryptString(plain).toString('base64'),
  unseal: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
}

function fromMainTopFrame(e: unknown): boolean {
  try {
    const ev = e as IpcMainInvokeEvent
    const win = BrowserWindow.fromWebContents(ev.sender)
    return !!win && win.webContents === ev.sender && !!ev.senderFrame && ev.senderFrame === ev.sender.mainFrame
  } catch { return false }
}

function localPorts(userData: string): LinkLocal {
  return {
    panes: (): LocalPane[] => {
      const live = new Set(ptyManager.listSessions().map((s) => s.id))
      return tabStore.listActiveAgentPanes().filter((p) => !p.restoring && live.has(p.sessionId)).map((p) => ({
        paneId: p.paneId, sessionId: p.sessionId, projectId: p.domainId, name: p.displayName || p.title || p.tabTitle || 'agent',
        role: p.group, title: p.title, state: p.lastActivityMs && Date.now() - p.lastActivityMs < 60_000 ? 'working' : 'idle',
      }))
    },
    projects: () => {
      try { return getDb().select({ id: domains.id, name: domains.name }).from(domains).all().map((d) => ({ id: d.id, name: d.name })) } catch { return [] }
    },
    deliver: ({ sessionId, text, senderWho, stillWanted }) => {
      const h = ptyManager.queueInput(sessionId, text, { source: 'workspace-link', sender: { who: senderWho, what: 'a message from another machine' }, stillWanted })
      return {
        decided: h.decided.then((d) => ({ parked: d.parked, ...(d.reason ? { reason: d.reason } : {}) })),
        delivery: h.delivery.then((r) => ({ submitted: !!r.submitted, ...(r.submitted ? {} : { reason: 'typed but not submitted' }) })),
      }
    },
    lastMessage: async (paneId) => {
      const found = tabStore.findPaneById(paneId)
      if (!found || (found.leaf.paneKind !== 'claude' && found.leaf.paneKind !== 'codex')) return null
      const r = await readAgentLastMessage(found.leaf, 4000)
      return r.found && r.text ? { text: r.text, at: r.timestamp ?? Date.now() } : null
    },
    redact: (t) => exportRedact(t, userData),
    ownHostKeys: () => ownHostKeys(),
    askHuman: (ask) => askHuman(ask),
    notify: (n) => notify(n),
  }
}

/** A card with two buttons for THIS machine's human (cards.ts). Unanswered in 10 minutes = no. */
function askHuman(ask: HumanAsk): Promise<boolean> { return asks.ask(ask) }

function answer(id: string, yes: boolean): void { asks.answer(id, yes) }

function notify(n: LinkNote): void {
  if (n.kind === 'paired') pushToast(linkedNotice(n.link.name))
  log.info('link-note', n as unknown as Record<string, unknown>)
}

/** Start the link (index.ts, after the API server): identity, stores, gateway, service. No-op with the flag off. */
export async function startLink(input: { userData: string; helperPath: string; myName?: string }): Promise<void> {
  if (!FEATURES.workspaceLink || service) return
  const dir = join(input.userData, 'link')
  const id = loadOrMintIdentity(dir, sealer)
  if (!id.ok) { log.warn('link-off', { reason: id.reason, detail: id.detail }); return }
  if (id.replaced) log.warn('link-identity-replaced', { setAside: id.replaced })
  const store = new LinkStore(dir)
  if (id.replaced) for (const l of store.list()) store.update(l.id, (x) => { if (x.state !== 'revoked') { x.state = 'unreachable'; x.reason = 'identity-changed' } })
  taint = new LinkTaint(dir)
  // Proven gone = Workspace has no pane by that id (closed, not merely asleep or archived). Lanes: unknown = live.
  // No automatic pruning (lead ruling, round 4): a full store refuses new link work and raises the Health item.
  setLinkTaint(taint, {
    spawnerOf: (paneId) => tabStore.findPaneById(paneId)?.leaf.spawnedByPaneId ?? null,
    paneOfSession: (sessionId) => tabStore.findLeafBySession(sessionId)?.paneId ?? null,
  })
  const myName = input.myName ?? hostname().replace(/\.local$/, '')
  service = new LinkService({
    identity: id.identity, myName, store, mailbox: new Mailbox(dir), taint, local: localPorts(input.userData),
    transports: {
      dial: (link, opts) => {
        if (link.reach?.kind === 'ssh') return dialSsh({ target: link.reach.target, port: link.reach.port, dir, knownHostsName: opts.knownHostsName, pinnedHostKey: link.peerHostKey, pairing: opts.pairing })
        if (link.reach?.kind === 'local') return dialLocal({ descriptor: link.reach.descriptor, helper: input.helperPath })
        throw new Error('this link has no address to dial')
      },
    },
    log: (event, data) => log.info(event, data ?? {}),
  })
  registerSenderCheckedToastActionPrefix(LINK_YES_ACTION, (action, _t, e) => { if (fromMainTopFrame(e)) answer(action.slice(LINK_YES_ACTION.length), true) })
  registerSenderCheckedToastActionPrefix(LINK_NO_ACTION, (action, _t, e) => { if (fromMainTopFrame(e)) answer(action.slice(LINK_NO_ACTION.length), false) })
  gateway = new LinkGateway({
    userData: input.userData, workspaceId: id.identity.workspaceId, tmpdir: tmpdir(),
    onConnection: (c) => { void service?.accept(c.socket, c.via, c.head) },
    onRefused: (why) => log.warn('link-gateway-refused', { why }),
  })
  try { await gateway.start() } catch (err) { log.warn('link-gateway-off', { error: String(err) }); gateway = null }
  service.start()
  // Its own quit listener (index.ts's before-quit handler is executed by quit tests with listed bindings).
  app.once('will-quit', () => { void stopLink() })
  log.info('link-started', { workspaceId: id.identity.workspaceId, gateway: gateway?.address ?? null })
}

export async function stopLink(): Promise<void> {
  await service?.stop()
  await gateway?.stop()
  service = null
  gateway = null
}

/** For `workspace.link.offer`: the code, also shown to this machine's human. */
export async function offerCode(): Promise<{ code: string; display: string; expiresAt: number } | null> {
  if (!service) return null
  const o = await service.offer()
  pushToast(codeNotice(formatPairingCode(o.code), o.expiresAt, Date.now()))
  return o
}
