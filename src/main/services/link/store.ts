import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import type { LinkState, LinkSummary, LinkUnreachableReason } from '../../../shared/link'
import { writeFileAtomic } from './atomic-file'
import { shortFingerprint } from './identity'

/**
 * Link records (529, plan §3 "Host / link"): `<userData>/link/links.json`, 0600, written atomically. Holds the
 * peer's PINNED public key and fingerprint, the SSH host key pinned for its address, what this machine grants the
 * peer, and the link's state. No private key and no session secret is ever in it. Pins are permanent: a different
 * key under the same workspace id is `identity-changed`, never a silent re-pair. Level A only (the founder's own
 * machines) in this lane.
 */

/** Where this machine dials the peer. `ssh`: the founder's own key through his agent; `local`: the rig's socket. */
export type LinkReach =
  | { kind: 'ssh'; target: string; port?: number }
  | { kind: 'local'; descriptor: string }

export interface LinkGrants {
  presence: boolean
  message: boolean
  lastMessage: boolean
  /** The projects the peer may see and message into (ids on THIS machine). Empty = none. */
  projects: string[]
}

export interface LinkRecord {
  id: string
  peer: { name: string; workspaceId: string; fingerprint: string; publicKey: string }
  /** The PEER's SSH host key this side pins when it dials (`<type> <base64>`): seen at pairing (and bound by its
   *  transcript), or, for the side that answered, learned later over the authenticated session (`hostkeys`). */
  peerHostKey: string | null
  /** THIS machine's own host key that the peer pinned at pairing: the answering side's check on a later open when
   *  its own keys cannot be read. */
  ownHostKey: string | null
  reach: LinkReach | null
  level: 'A-own'
  grants: LinkGrants
  /** Bumps on every grant change; work queued under an older epoch is revalidated before it runs. */
  grantsEpoch: number
  /** The peer's grants to US, as its last `grants` frame said, with their epoch. */
  peerGrants: { ep: number; presence: boolean; message: boolean; lastMessage: boolean } | null
  protocolVersion: number
  state: LinkState
  reason?: LinkUnreachableReason
  lastSeenAt: number | null
  pairedAt: number
  revokedAt?: number
  /** The last session id this side opened as a dialler, offered as `resume` so a reconnect is not taken for a clone. */
  lastSessionId?: string
  /** Set when the same key showed up on two live sessions: nothing is admitted or dialled until the human revokes and
   *  pairs again (review r1). Never cleared by the service itself. */
  quarantined?: 'clone'
}

interface StoreFile { v: 1; links: LinkRecord[] }

export const NO_GRANTS: LinkGrants = { presence: false, message: false, lastMessage: false, projects: [] }

export class LinkStore {
  private links: LinkRecord[] = []
  private readonly file: string

  constructor(dir: string) {
    this.file = join(dir, 'links.json')
    if (existsSync(this.file)) {
      const f = JSON.parse(readFileSync(this.file, 'utf8')) as StoreFile
      if (f?.v === 1 && Array.isArray(f.links)) this.links = f.links
    }
  }

  private save(): void {
    writeFileAtomic(this.file, JSON.stringify({ v: 1, links: this.links } satisfies StoreFile, null, 2))
  }

  list(): LinkRecord[] { return this.links.map((l) => structuredClone(l)) }

  get(id: string): LinkRecord | null {
    const l = this.links.find((x) => x.id === id)
    return l ? structuredClone(l) : null
  }

  byWorkspace(workspaceId: string): LinkRecord | null {
    const l = this.links.find((x) => x.peer.workspaceId === workspaceId && x.state !== 'revoked')
    return l ? structuredClone(l) : null
  }

  /** A link by id, or by the peer's display name (case-insensitive) when exactly one live link has it. */
  resolve(host: string): LinkRecord | null {
    const byId = this.links.find((x) => x.id === host)
    if (byId) return structuredClone(byId)
    const named = this.links.filter((x) => x.state !== 'revoked' && x.peer.name.toLowerCase() === host.trim().toLowerCase())
    return named.length === 1 ? structuredClone(named[0]) : null
  }

  /** Write the pins after both humans confirmed. A revoked record for the same peer stays as history. */
  addPaired(input: Omit<LinkRecord, 'id' | 'level' | 'grantsEpoch' | 'peerGrants' | 'state' | 'lastSeenAt' | 'protocolVersion'> & { protocolVersion: number }): LinkRecord {
    const live = this.links.find((x) => x.peer.workspaceId === input.peer.workspaceId && x.state !== 'revoked')
    if (live) throw new Error(`already linked with ${live.peer.name}`)
    const rec: LinkRecord = { ...input, id: randomUUID(), level: 'A-own', grantsEpoch: 1, peerGrants: null, state: 'paired', lastSeenAt: null }
    this.links.push(rec)
    this.save()
    return structuredClone(rec)
  }

  update(id: string, patch: (r: LinkRecord) => void): LinkRecord | null {
    const l = this.links.find((x) => x.id === id)
    if (!l) return null
    patch(l)
    this.save()
    return structuredClone(l)
  }

  /** Change what this machine grants; bumps the epoch only when something changed. */
  setGrants(id: string, next: Partial<LinkGrants>): LinkRecord | null {
    return this.update(id, (r) => {
      const merged: LinkGrants = { ...r.grants, ...next, projects: next.projects ? [...new Set(next.projects)] : r.grants.projects }
      if (JSON.stringify(merged) !== JSON.stringify(r.grants)) { r.grants = merged; r.grantsEpoch += 1 }
    })
  }

  revoke(id: string, now: number): LinkRecord | null {
    return this.update(id, (r) => { r.state = 'revoked'; r.revokedAt = now; r.grants = { ...NO_GRANTS }; r.grantsEpoch += 1 })
  }
}

export function summarize(r: LinkRecord): LinkSummary {
  return {
    id: r.id, name: r.peer.name, workspaceId: r.peer.workspaceId, fingerprint: shortFingerprint(r.peer.fingerprint),
    state: r.state, ...(r.reason ? { reason: r.reason } : {}), lastSeenAt: r.lastSeenAt,
    grants: { presence: r.grants.presence, message: r.grants.message, 'last-message': r.grants.lastMessage, projects: [...r.grants.projects] },
    reach: r.reach ? (r.reach.kind === 'ssh' ? `ssh ${r.reach.target}${r.reach.port ? `:${r.reach.port}` : ''}` : 'local') : null,
    pairedAt: r.pairedAt,
  }
}
