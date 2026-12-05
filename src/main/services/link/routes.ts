import type { Express, Request, RequestHandler, Response } from 'express'
import type { AddressInfo } from 'net'
import { FEATURES } from '../../../shared/feature-flags'
import { installEffectBoundary } from './effect-boundary'
import { peerProcessOf } from './peer-process'
import { linkService, linkTaintStore, offerCode } from './host'
import { LinkRefusal } from './wire'
import { SSH_TARGET } from './dial'
import { forcedCommandLines } from './forced-command'
import type { LinkReach } from './store'
import { PANE_TOKEN_HEADER, sessionForPaneToken } from '../pane-token'
import { tabStore } from '../tab-store'
import { ptyManager } from '../pty-manager'
import { app as electronApp } from 'electron'
import { join } from 'path'

/**
 * HTTP behind `workspace.link.*` (529 step a), every route behind the API key, and the effect boundary.
 *   GET  /api/link                         this Workspace's link identity, its links, the live code's status
 *   POST /api/link/offer                   a one-time code (also shown to this machine's human)
 *   POST /api/link/pair     { reach, code } dial the machine at `reach` ("ssh user@host[:port]") with the code
 *   POST /api/link/:id/grants { message?, presence?, lastMessage?, projects? }  narrowing is free; widening asks the human
 *   POST /api/link/:id/reach  { reach }   where this machine dials the peer (both directions)
 *   POST /api/link/:id/connect | /revoke
 *   GET  /api/link/:host/peers             the peer's shared projects and agents (pane ids + generations)
 *   POST /api/link/send     { host, paneId, generation?, prompt, replyTo? }  → { op, state }
 *   GET  /api/link/receipt/:op             a sent message's receipt
 *   GET  /api/link/:host/last-message?paneId=
 *   GET  /api/link/forced-command          the authorized_keys line(s) for THIS machine
 * Off (404) unless FEATURES.workspaceLink.
 */

export interface LinkApiHost {
  callerSession(req: Request): string | null
  /** The calling pane's id and display name, from Workspace's own pane list. */
  callerPane(req: Request): { paneId: string; name: string } | null
  helperPath(): string
  sessionOfPid(pid: number): string | null
  paneOfSession(sessionId: string): string | null
  spawnerOf(paneId: string): string | null
  paneOfAnyId(id: string): string | null
}

const refusalStatus = (code: string) => (code === 'no-link' || code === 'unknown-target' ? 404 : code === 'not-connected' || code === 'timeout' || code === 'transport' ? 503 : code === 'declined-here' ? 403 : 409)

function fail(res: Response, e: unknown): void {
  const code = e instanceof LinkRefusal ? e.code : 'error'
  res.status(e instanceof LinkRefusal ? refusalStatus(code) : 500).json({ ok: false, code, error: e instanceof LinkRefusal ? refusalWords(code) : String(e) })
}

/** What each refusal means, in words an agent can act on. */
export function refusalWords(code: string): string {
  const words: Record<string, string> = {
    'no-link': 'no link by that name or id: workspace.link.list shows them',
    'not-connected': 'that Workspace is not connected now; messages wait in the outbox (24 h) and go when it is',
    'unknown-target': 'no such agent known on that Workspace: call workspace.link.peers first (pane ids and generations)',
    'wrong-code': 'the code did not match; the other machine has fewer tries left (3 in all)',
    attempts: 'that code was tried 3 times and is dead: show a new one on the other machine',
    expired: 'that code expired (10 minutes): show a new one on the other machine',
    used: 'that code was already used: show a new one',
    'no-offer': 'the other machine shows no code: run workspace.link.offer there',
    'declined-here': "this machine's human said no",
    'declined-there': "the other machine's human said no",
    'identity-changed': "the other Workspace's key changed (a reinstall or another machine): pair again",
    'host-key-mismatch': 'the ssh host key is not that machine\'s own: someone may be in between; check the address',
    'host-key-unverified': "the other machine could not read its own ssh host keys, so the pairing cannot be bound to them",
    'already-linked': 'these two Workspaces are already linked',
    revoked: 'that link was revoked',
    clone: 'the same Workspace key showed up twice at once (a copied Workspace): pair the copy again',
    'update-needed': 'the other Workspace speaks another link version: update both',
    transport: 'could not reach it (ssh, or the other Workspace is not running)',
    'too-long': 'the message is over 32 000 characters',
    empty: 'the message is empty',
    'outbox-full': 'too many undelivered messages wait for that Workspace',
    'unknown-project': 'no such project here',
  }
  return words[code] ?? code
}

export function parseReach(raw: unknown): LinkReach | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  const ssh = /^ssh\s+(\S+?)(?::(\d{1,5}))?$/.exec(s)
  if (ssh && SSH_TARGET.test(ssh[1]) && !ssh[1].startsWith('-')) {
    const port = ssh[2] ? Number(ssh[2]) : undefined
    if (port !== undefined && (port < 1 || port > 65535)) return null
    return { kind: 'ssh', target: ssh[1], ...(port ? { port } : {}) }
  }
  const local = /^local\s+(.+)$/.exec(s)
  if (local) return { kind: 'local', descriptor: local[1] }
  return null
}

/** The effect boundary and the routes that carry taint, installed BEFORE every route they guard (api-server.ts). */
export function installLinkBoundary(app: Express, auth: RequestHandler, host: LinkApiHost): void {
  if (!FEATURES.workspaceLink) return
  installEffectBoundary(app, {
    taint: () => linkTaintStore(),
    spawnerOf: (p) => host.spawnerOf(p),
    paneOfSession: (s) => host.paneOfSession(s),
    tokenSession: (req) => sessionForPaneToken(req.header(PANE_TOKEN_HEADER)),
    headerSession: (req) => host.callerSession(req),
    peerProcess: (req) => peerProcessOf(req.socket.remotePort ?? 0, (req.socket.address() as AddressInfo).port),
    sessionOfPid: (pid) => host.sessionOfPid(pid),
    paneOfAnyId: (id) => host.paneOfAnyId(id),
  }, auth)
}

export function installLinkApi(app: Express, auth: RequestHandler, host: LinkApiHost): void {
  if (!FEATURES.workspaceLink) return
  const svc = () => {
    const s = linkService()
    if (!s) throw new LinkRefusal('link-off')
    return s
  }
  const route = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res)
      if (!res.headersSent) res.json({ ok: true, ...(out as object) })
    } catch (e) { fail(res, e) }
  }

  app.get('/api/link', auth, route(() => {
    const s = svc()
    return { workspaceId: s.identity.workspaceId, fingerprint: s.identity.fingerprint.slice(0, 16), links: s.list(), code: s.offers.status() }
  }))
  app.post('/api/link/offer', auth, route(async () => {
    const o = await offerCode()
    if (!o) throw new LinkRefusal('link-off')
    return { code: o.display, expiresAt: new Date(o.expiresAt).toISOString(), note: 'Shown to this machine\'s human too. Type it on the other machine with workspace.link.pair; both screens then show six words to compare.' }
  }))
  app.post('/api/link/pair', auth, route(async (req) => {
    const b = (req.body ?? {}) as { reach?: unknown; code?: unknown }
    const reach = parseReach(b.reach)
    if (!reach) throw new LinkRefusal('bad-reach')
    if (typeof b.code !== 'string') throw new LinkRefusal('bad-code')
    return { link: await svc().pair({ reach, code: b.code }) }
  }))
  app.post('/api/link/send', auth, route(async (req) => {
    const b = (req.body ?? {}) as { host?: unknown; paneId?: unknown; generation?: unknown; prompt?: unknown; replyTo?: unknown }
    if (typeof b.host !== 'string' || typeof b.paneId !== 'string' || typeof b.prompt !== 'string') throw new LinkRefusal('bad-request')
    const caller = host.callerPane(req)
    return svc().send({ host: b.host, paneId: b.paneId, ...(typeof b.generation === 'string' ? { generation: b.generation } : {}), text: b.prompt, from: caller ? { pane: caller.paneId, name: caller.name } : { name: 'someone on this machine' }, ...(typeof b.replyTo === 'string' ? { replyTo: b.replyTo } : {}) })
  }))
  app.get('/api/link/receipt/:op', auth, route((req) => {
    const r = svc().receipt(String(req.params.op))
    if (!r) throw new LinkRefusal('no-receipt')
    return { receipt: r }
  }))
  app.get('/api/link/forced-command', auth, route(() => ({ lines: forcedCommandLines({ platform: process.platform, helperPath: host.helperPath(), execPath: process.execPath }) })))
  app.get('/api/link/:host/peers', auth, route(async (req) => svc().directory(String(req.params.host))))
  app.get('/api/link/:host/last-message', auth, route(async (req) => {
    const q = req.query as Record<string, unknown>
    if (typeof q.paneId !== 'string') throw new LinkRefusal('bad-request')
    return svc().lastMessage(String(req.params.host), q.paneId, typeof q.generation === 'string' ? q.generation : undefined)
  }))
  app.post('/api/link/:id/grants', auth, route(async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const next = {
      ...(typeof b.message === 'boolean' ? { message: b.message } : {}),
      ...(typeof b.presence === 'boolean' ? { presence: b.presence } : {}),
      ...(typeof b.lastMessage === 'boolean' ? { lastMessage: b.lastMessage } : {}),
      ...(Array.isArray(b.projects) ? { projects: b.projects.filter((x): x is string => typeof x === 'string').slice(0, 200) } : {}),
    }
    // Over HTTP the caller is an agent (or a script): widening always goes through this machine's human.
    return { link: await svc().setGrants(String(req.params.id), next, 'agent') }
  }))
  app.post('/api/link/:id/reach', auth, route(async (req) => {
    const reach = parseReach((req.body ?? {}).reach)
    if (!reach) throw new LinkRefusal('bad-reach')
    return { link: await svc().setReach(String(req.params.id), reach) }
  }))
  app.post('/api/link/:id/connect', auth, route(async (req) => ({ link: await svc().connect(String(req.params.id)) })))
  app.post('/api/link/:id/revoke', auth, route((req) => ({ link: svc().revoke(String(req.params.id)) })))
}

/** The app's host for the routes: Workspace's own pane list and PTY table. */
export function appLinkHost(callerSession: (req: Request) => string | null): LinkApiHost {
  return {
    callerSession,
    callerPane: (req) => {
      const sess = callerSession(req)
      const p = sess ? tabStore.listActiveAgentPanes().find((x) => x.sessionId === sess) : undefined
      return p ? { paneId: p.paneId, name: p.displayName || p.title || p.tabTitle || 'an agent' } : null
    },
    helperPath: () => (electronApp.isPackaged ? join(process.resourcesPath, 'link', 'hormesis-link.mjs') : join(electronApp.getAppPath(), 'resources', 'link', 'hormesis-link.mjs')),
    sessionOfPid: (pid) => ptyManager.listSessions().find((s) => s.pid === pid)?.id ?? null,
    paneOfSession: (sessionId) => tabStore.findLeafBySession(sessionId)?.paneId ?? null,
    spawnerOf: (paneId) => tabStore.findPaneById(paneId)?.leaf.spawnedByPaneId ?? null,
    paneOfAnyId: (id) => tabStore.findPaneByAnyId(id)?.leaf.id ?? null,
  }
}

/** api-server.ts's one call: the boundary first, then the link's own routes. */
export function installLinkRoutes(app: Express, auth: RequestHandler, callerSession: (req: Request) => string | null): void {
  if (!FEATURES.workspaceLink) return
  const host = appLinkHost(callerSession)
  installLinkBoundary(app, auth, host)
  installLinkApi(app, auth, host)
}
