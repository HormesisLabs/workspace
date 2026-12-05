/**
 * Founder secrets for agents (306). Shared shapes only: no value ever travels in any type here
 * except `SecretSubmit`, which is renderer → main over IPC and nowhere else.
 *
 * An agent knows a secret by NAME. The human types the value into a masked dialog; main encrypts it
 * (Electron safeStorage, key in the macOS Keychain) and hands it only to a child process's env, a
 * gitignored .env file or the Railway CLI's stdin — whichever destinations the human saw on the card.
 */
import { FEATURES } from './feature-flags'

/** Where a stored value may go. `exec` is always granted; the other two must be named on the request. */
export type SecretDestination = 'exec' | 'env-file' | 'railway'
export const SECRET_DESTINATIONS: readonly SecretDestination[] = ['exec', 'env-file', 'railway']

/** `project`: any agent pane in the project. `requester`: only the pane that asked. */
export type SecretScope = 'project' | 'requester'

/**
 * 587: a secret that is a FILE (an App Store Connect .p8, a service-account JSON, a Firebase plist, a signing file).
 * `app-store-connect` is the typed form: the .p8 plus its Key ID and Issuer ID, stored as ONE secret. The human picks or
 * drops the file in the dialog (the agent may only PROPOSE a path); main reads it on Save and never before; a command
 * gets a private temporary copy at $NAME. Absent means a typed text value (306).
 */
export type SecretFileType = 'file' | 'app-store-connect'
export const SECRET_FILE_TYPES: readonly SecretFileType[] = ['file', 'app-store-connect']
/** 587: files over this are refused at Save (keys, service-account JSONs and plists are a few KB). */
export const SECRET_FILE_MAX_BYTES = 1024 * 1024
/** 587: App Store Connect: the Key ID is 10 upper-case letters or digits (it is in the file name AuthKey_<Key ID>.p8);
 *  the Issuer ID is a UUID (App Store Connect → Users and Access → Integrations → App Store Connect API). */
export const ASC_KEY_ID_RE = /^[A-Z0-9]{10}$/
export const ASC_ISSUER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** 587: the Key ID a downloaded key's name carries (AuthKey_ABC123DEFG.p8 → ABC123DEFG), else null. */
export function ascKeyIdFromFileName(fileName: string): string | null {
  const m = /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(fileName)
  return m ? m[1] : null
}
/** 587: the env vars a command gets for a file secret NAME: the copy's path, then the typed key's fields. */
export function fileSecretEnvNames(name: string, type: SecretFileType): string[] {
  return type === 'app-store-connect' ? [name, `${name}_KEY_ID`, `${name}_ISSUER_ID`] : [name]
}
/** 587: the words the card, the dialog and the audit use for a file type. */
export function secretFileTypeLabel(type: SecretFileType): string {
  return type === 'app-store-connect' ? 'App Store Connect key' : 'file'
}

/** Env-var style, so the name is the variable an exec child sees. */
export const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/

/** Shorter values cannot be redacted without mangling ordinary output, so they are refused at entry. */
export const SECRET_MIN_LENGTH = 8
/** r2 (F7): a cap keeps every value's forms (base64 of up to 4 bytes per character) bounded for redaction and the
 *  journal's hold-back. API keys, tokens and connection strings are far shorter. */
export const SECRET_MAX_LENGTH = 4096
/** Last-4 shown in lists only when the value is at least this long (4 of 8 would be half the value). */
export const SECRET_LAST4_MIN_LENGTH = 12
/** A pending request expires after this long. */
export const SECRET_REQUEST_TTL_MS = 24 * 60 * 60 * 1000

/** Toast action prefixes for the card's buttons (registered in main). */
export const SECRET_ENTER_ACTION = 'secrets:enter:'
export const SECRET_DECLINE_ACTION = 'secrets:decline:'
/** 439: "Allow for <project>" on a shared key's card (the card still carries ENTER, which opens the same choice in the
 *  dialog, so every 433 surface routes it to main). */
export const SECRET_ALLOW_ACTION = 'secrets:allow:'
/** 439 s2: "Undo" on the toast that tells the human a lead shared a key (sender-checked in main, like the card's). */
export const SECRET_UNDO_SHARE_ACTION = 'secrets:undo-share:'
/** 439 s2: the most projects one agent share may add. */
export const AGENT_SHARE_MAX_PROJECTS = 20

/** 439: a shared (org) key reaches all projects, or the chosen ones; each project's first use still asks the human. */
export type OrgShare = 'all' | { projects: string[] }

/** The org's own records (a shared key's rotation, its audit lines) carry this instead of a project id. */
export const ORG_PROJECT = '#org'

export function shareCovers(share: OrgShare, projectId: string): boolean {
  return share === 'all' || share.projects.includes(projectId)
}

/** 439 (D5): the org's name on the sidebar row and the Org page. Neutral in the public build. */
export function orgDisplayName(founderBuild: boolean): string {
  return founderBuild ? 'Hormesis Labs' : 'Organisation'
}
/** This build's org name: the one place the flag is read for it (host.ts and the Org page's heading use it). */
export const ORG_NAME = orgDisplayName(FEATURES.founderTools)
/** N6 (359, founder 5 Dec on the row "Hormesis Labs": "is this where we generally keep the keys? It's not obvious at all"):
 *  every way in to the Org page (the sidebar row, the rail button, the page's tab) says what it holds, in both builds.
 *  The org's name stays on the page itself, as its heading (Org.tsx). */
export const KEYS_PAGE_TITLE = 'Keys'
/** The titles the Org page's tab was opened with before N6 (either build): a restored tab still wearing one, never
 *  renamed by the human, takes KEYS_PAGE_TITLE (tab-store hydrate). */
export const isOldOrgTabTitle = (title: string | null | undefined): boolean =>
  title === orgDisplayName(true) || title === orgDisplayName(false)

/** 443 r1: a secret card's incident: `secret:<requestId>` when first raised, `secret:<requestId>:<n>` when raised again
 *  after its card was lost (a new incident, so pushToast's 24 h dedup cannot fold it into a card that is gone). */
export const SECRET_INCIDENT_PREFIX = 'secret:'
export const secretIncident = (requestId: string, raise = 1): string => `${SECRET_INCIDENT_PREFIX}${requestId}${raise > 1 ? `:${raise}` : ''}`
/** 443 r1 (PM): a secret card is the founder's alone: only he can enter the value, so it is never handed to a lead. */
export const isSecretAsk = (notice: { incidentId?: string; needsYou?: object } | undefined): boolean =>
  (notice?.needsYou as { need?: unknown } | undefined)?.need === 'secret' || !!notice?.incidentId?.startsWith(SECRET_INCIDENT_PREFIX)

export interface SecretRailwayTarget {
  service?: string
  environment?: string
}

/** What the dialog shows. Metadata only. */
export interface SecretPromptMeta {
  requestId: string
  name: string
  /** 439: `allow` asks to use a shared key in one project (no value is typed). 661: `grant` asks to let a stored
   *  secret go to one more destination (`adds`); also answered Allow/Decline, never with a value. */
  kind: 'new' | 'rotate' | 'allow' | 'grant'
  /** 661: the destinations a `grant` ask would add. */
  adds?: SecretDestination[]
  projectName: string
  purpose: string
  requestedBy: string
  scope: SecretScope
  destinations: SecretDestination[]
  envFile?: string
  railway?: SecretRailwayTarget
  expiresAt: string
  /** 439: the human's own rotation of a shared key (Org page); every project that may use it gets the new value. */
  org?: true
  /** 587: a file secret: the dialog asks for a file (and, for an App Store Connect key, its Key ID and Issuer ID). */
  type?: SecretFileType
  /** 587: the path (a `*` / `?` glob in its last segment, `~` for home) the agent proposed; the human confirms. */
  proposedPath?: string
}

/** 587: a file the agent's proposed path matches, for the dialog's list. Metadata only: main never reads it here. */
export interface SecretFileCandidate {
  path: string
  name: string
  size: number
  modifiedAt: string
  /** Over SECRET_FILE_MAX_BYTES: shown, not choosable. */
  tooLarge?: true
}

/** 587: renderer → main, IPC only. The human's Save names a PATH; main reads the file then. The fields are an App Store
 *  Connect key's Key ID and Issuer ID (identifiers from its page, not the key). */
export interface SecretFileSubmit {
  requestId: string
  path: string
  fields?: { KEY_ID?: string; ISSUER_ID?: string }
}

/** Renderer → main, IPC only. The one shape that carries a value. */
export interface SecretSubmit {
  requestId: string
  value: string
}

export type SecretSubmitResult = { ok: true; name: string } | { ok: false; error: string }

/** A stored secret as `workspace.secrets.list` shows it. */
export interface SecretView {
  name: string
  last4: string
  createdAt: string
  updatedAt: string
  lastUsedAt: string | null
  consumers: string[]
  scope: SecretScope
  destinations: SecretDestination[]
  purpose: string
  /** 439: a shared key this project may ask for or use (its last 4 are never shown to agents). */
  org?: true
  grant?: OrgGrantState | 'none'
  /** 587: a file secret, by the name of the file the human chose (never its content). */
  type?: SecretFileType
  fileName?: string
}

/** 443 r2: a row of Project settings → Secrets (the founder's own list; renderer IPC only). A shared key carries how
 *  widely it is shared, and its Replace is the founder's shared rotation. */
export interface FounderSecretRow extends SecretView {
  shared?: 'all' | number
}

export type OrgGrantState = 'allowed' | 'denied' | 'pending'

/** 439: the founder's Org page (renderer IPC only). Names, projects and metadata; never a value. */
export interface OrgKeyView {
  name: string
  last4: string
  purpose: string
  share: OrgShare
  destinations: SecretDestination[]
  createdAt: string
  rotatedAt: string | null
  promotedFrom?: { projectId: string }
  grants: Array<{ projectId: string; state: OrgGrantState; destinations: SecretDestination[]; lastUsedAt: string | null; requestedBy: string; sharedBy?: string }>
  lastUsedAt: string | null
  /** 439 s2: the human marked it "founder only": agents cannot share it. */
  founderOnly?: true
}

/** 439 s2: one agent share, for the Keys tab's history (newest first). */
export interface OrgShareView {
  id: string
  name: string
  /** The project that owns the key (the sharing lead's). */
  projectId: string
  toProjects: string[]
  by: string
  at: string
  undoneAt?: string
  /** Why Undo cannot run any more (the human changed the key since), else absent. */
  undoBlocked?: string
}

export interface OrgProjectKeyView {
  projectId: string
  name: string
  purpose: string
  destinations: SecretDestination[]
  lastUsedAt: string | null
  /** Why it cannot be shared yet (a key only one agent may use; a shared key of that name exists), else absent. */
  blocked?: string
  /** 439 s2: the human marked it "founder only": agents cannot share it. */
  founderOnly?: true
}

export interface OrgKeysSnapshot {
  keys: OrgKeyView[]
  projectKeys: OrgProjectKeyView[]
  /** 439 s2: shares made by leads, newest first (capped). */
  shares: OrgShareView[]
  locked: string | null
}

export interface OrgUsageLine {
  at: string
  event: string
  projectId: string
  agent: string | null
  detail?: string
}

export interface SecretRequestView {
  requestId: string
  name: string
  kind: 'new' | 'rotate' | 'allow' | 'grant'
  /** 661: what a `grant` ask would add. */
  adds?: SecretDestination[]
  status: 'pending' | 'set' | 'declined' | 'expired' | 'revoked'
  requestedBy: string
  createdAt: string
  expiresAt: string
  /** 587: a file secret. */
  type?: SecretFileType
}

/** 661: the title prefix of a `grant` card ("New use for NAME · Project"); `secret-ask.ts` reads it. */
export const SECRET_GRANT_TITLE = 'New use for'

export function validSecretName(name: unknown): name is string {
  return typeof name === 'string' && SECRET_NAME_RE.test(name)
}

/** Why a value cannot be stored, or null. Never echoes the value. */
export function secretValueProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'The value must be text.'
  if (value.length < SECRET_MIN_LENGTH) return `The value must be at least ${SECRET_MIN_LENGTH} characters.`
  if (value.length > SECRET_MAX_LENGTH) return `The value must be at most ${SECRET_MAX_LENGTH} characters.`
  if (value.includes('\0')) return 'The value contains a NUL character.'
  if (value.trim() !== value) return 'The value starts or ends with whitespace; paste it again without it.'
  return null
}

/** The list's last-4 column: the tail only when the value is long enough that 4 characters are a small part of it. */
export function last4Of(value: string): string {
  return value.length >= SECRET_LAST4_MIN_LENGTH ? value.slice(-4) : '••••'
}

export function parseDestinations(raw: unknown): SecretDestination[] | null {
  if (raw === undefined || raw === null) return ['exec']
  const list = Array.isArray(raw) ? raw : [raw]
  const out = new Set<SecretDestination>(['exec'])
  for (const d of list) {
    if (typeof d !== 'string' || !(SECRET_DESTINATIONS as readonly string[]).includes(d)) return null
    out.add(d as SecretDestination)
  }
  return SECRET_DESTINATIONS.filter((d) => out.has(d))
}

/** 587: a request's type from the API: absent or 'text' is a typed value; null is not a type. */
export function parseSecretType(raw: unknown): SecretFileType | 'text' | null {
  if (raw === undefined || raw === null || raw === 'text') return 'text'
  return typeof raw === 'string' && (SECRET_FILE_TYPES as readonly string[]).includes(raw) ? raw as SecretFileType : null
}

/** One line per destination, in the words the card and dialog use. */
export function destinationLine(d: SecretDestination, meta: { name: string; envFile?: string; railway?: SecretRailwayTarget; type?: SecretFileType }): string {
  if (d === 'exec' && meta.type) {
    const fields = fileSecretEnvNames(meta.name, meta.type).slice(1).map((n) => `$${n}`)
    return `Commands an agent runs get a private copy at $${meta.name}${fields.length ? `, with ${fields.join(' and ')}` : ''} (that command only; deleted when it ends)`
  }
  if (d === 'exec') return `Commands an agent runs get it as $${meta.name} (that command only)`
  if (d === 'env-file') return `Written into ${meta.envFile ?? '.env'} in the project (only if git ignores it)`
  const where = [meta.railway?.service && `service ${meta.railway.service}`, meta.railway?.environment && `environment ${meta.railway.environment}`].filter(Boolean).join(', ')
  return `Set as a Railway variable${where ? ` (${where})` : ''}`
}
