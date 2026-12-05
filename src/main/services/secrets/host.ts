import { app, BrowserWindow, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import type { Request } from 'express'
import { eq } from 'drizzle-orm'
import { IPC } from '../../../shared/ipc-channels'
import {
  destinationLine, ORG_NAME, SECRET_ALLOW_ACTION, SECRET_DECLINE_ACTION, SECRET_ENTER_ACTION, SECRET_GRANT_TITLE, SECRET_UNDO_SHARE_ACTION, secretIncident, validSecretName,
  type FounderSecretRow, type OrgShare, type SecretFileCandidate, type SecretFileType, type SecretPromptMeta, type SecretSubmitResult,
} from '../../../shared/secrets'
import { fileCandidates, prepareSecretFilesRoot, readSecretFile, secretFilesRootFor } from './secret-files'
import type { ProjectResolution } from '../caller-project'
import { getLogger } from '../logger'
import { onAttentionResolved, pushToast, resolveAttentionNotice } from '../toast'
import { registerSenderCheckedToastActionPrefix } from '../toast-actions'
import { getDb, domains } from '../database'
import { tabStore } from '../tab-store'
import { ptyManager } from '../pty-manager'
import { getLaunchEnv } from '../login-env'
import { existsSync, readFileSync } from 'node:fs'
import { addSecretForRedaction, markRedactionFailed, markRedactionReady, redactionBlocked, setRedactionPending, setSecretUsingPanes } from './redactor'
import { ORG_PROJECT, SecretStore, usedPanesOf, type OrgShareRecord, type SecretCipher, type SecretRequest } from './store'
import { isLeadPane, leadOfPane } from '../lead-ownership'
import { baseEnvForExec } from './exec'
import { secretExecRuns } from './exec-host'
import type { SecretsApiHost, SecretsCaller } from './routes'

/**
 * 306: the Electron side of founder secrets. Owns the one store, the human's card, the masked dialog's IPC,
 * and the redactor's boot load. The value's only path in is `SECRETS_SUBMIT` (renderer → main); its only
 * paths out are a child's env, a gitignored .env file and the Railway CLI's stdin (routes.ts).
 *
 * Nothing here logs a value or an IPC argument object.
 */

const logger = getLogger('secrets')
export const SECRETS_INBOX_SOURCE = 'secrets'

/** Electron safeStorage: AES key in the macOS login Keychain ("<app> Safe Storage"), ciphertext on disk. */
export const electronCipher: SecretCipher = {
  available: () => { try { return safeStorage.isEncryptionAvailable() } catch { return false } },
  encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
  decrypt: (enc) => safeStorage.decryptString(Buffer.from(enc, 'base64')),
}

let store: SecretStore | null = null
export function secretsStore(): SecretStore {
  store ??= new SecretStore(join(app.getPath('userData'), 'secrets'), electronCipher)
  return store
}

/** requestId → the attention key pushToast returned for its card, while that card is on the founder's surfaces.
 *  443 r1 (PM rule 2): kept TRUE against the attention store: a card retired by anyone (an answer, a sweep, a hand-over)
 *  leaves this map (`onAttentionResolved`), so `surfaced` is never answered from a card that is gone. */
const cards = new Map<string, string>()
/** 439 s1 r2: the requests main itself put in front of the human this session (a card raised, or the dialog opened).
 *  Only these can be allowed: a request id that main never surfaced is not a live card. */
const surfaced = new Set<string>()
/** 443 r1: how many times each request's card was raised (a re-raise after a lost card is a new incident). */
const raises = new Map<string, number>()
let watching = false
function watchRetiredCards(): void {
  if (watching) return
  watching = true
  try { onAttentionResolved((key) => { for (const [id, k] of cards) if (k === key) cards.delete(id) }) } catch { watching = false /* a test's toast stand-in */ }
}

function promptMeta(r: SecretRequest): SecretPromptMeta {
  return {
    requestId: r.id, name: r.name, kind: r.kind, projectName: r.projectName, purpose: r.purpose, requestedBy: r.requestedBy,
    scope: r.scope, destinations: r.destinations, envFile: r.envFile, railway: r.railway, expiresAt: r.expiresAt,
    ...(r.org ? { org: true as const } : {}), ...(r.adds ? { adds: r.adds } : {}),
    ...(r.type ? { type: r.type } : {}), ...(r.proposedPath ? { proposedPath: r.proposedPath } : {}),
  }
}

/** 587: the card's first button: what the human does next. */
function enterLabel(type: SecretFileType | undefined): string {
  return type === 'app-store-connect' ? 'Choose key file…' : type === 'file' ? 'Choose file…' : 'Enter secret…'
}

/** 587: what the asker is told once the human saved its file secret. Names and how to use them; never the content. */
export function fileSetMessage(name: string, type: SecretFileType, rotated: boolean): string {
  const asc = type === 'app-store-connect'
  return `${name} is ${rotated ? 'replaced' : 'set'}: ${asc ? 'an App Store Connect key (the .p8 with its Key ID and Issuer ID)' : 'a file'}. `
    + `Use it by name: workspace.secrets.exec({name: '${name}', command}). In that command $${name} is the path of a private temporary copy (0600, deleted when the command ends)`
    + (asc
      ? `, $${name}_KEY_ID is the Key ID and $${name}_ISSUER_ID the Issuer ID, e.g. xcodebuild … -authenticationKeyPath "$${name}" -authenticationKeyID "$${name}_KEY_ID" -authenticationKeyIssuerID "$${name}_ISSUER_ID"; for altool, API_PRIVATE_KEYS_DIR="$(dirname "$${name}")".`
      : `, e.g. --key-file "$${name}".`)
    + ' Never read, print or copy the file yourself: its content is hidden from command output as [secret:'
    + `${name}], and a command that just prints it is refused (a guard against accidents, not a sandbox).`
}

/** Raise the founder's card for a pending request, unless its card is on his surfaces now (no second flash). 443 r1
 *  (PM rules 1-3): the card is his alone (archived-asks never hands it over: `isSecretAsk`); one that was lost is raised
 *  again on the next request, as a NEW incident (`secretIncident(id, n)`): pushToast folds an identical incident seen
 *  in the last 24 h into an in-place update of the card it believes is shown, which would show nothing. */
export function raiseSecretCard(r: SecretRequest, _opts?: { again: boolean }): { surfaced: boolean } {
  watchRetiredCards()
  if (cards.has(r.id)) return { surfaced: true } // its card is up (the map is kept true): no second flash
  const raise = (raises.get(r.id) ?? 0) + 1
  const where = r.destinations.map((d) => destinationLine(d, r)).join(' · ')
  if (r.kind === 'allow') return raiseAllowCard(r, where, raise)
  if (r.kind === 'grant') return raiseGrantCard(r, raise)
  const key = pushToast({
    severity: 'warn',
    agentNotice: {
      kind: 'question', incidentId: secretIncident(r.id, raise), paneId: r.requesterPaneId ?? undefined, sessionId: r.requesterSessionId ?? undefined,
      humanRequest: { basis: 'explicit-escalation', reason: `${r.requestedBy} asks for the secret ${r.name}`, context: `${r.purpose}\n${where}` },
      sourceEvent: 'secrets-request',
      needsYou: { ask: 'escalation', need: 'secret' },
    },
    title: `${r.kind === 'rotate' ? 'New value for' : 'Secret for'} ${r.name}${r.projectName ? ` · ${r.projectName}` : ''}`,
    detail: `${r.requestedBy}: ${r.purpose}`.slice(0, 240),
    ttlMs: 0,
    actions: [
      { label: enterLabel(r.type), action: `${SECRET_ENTER_ACTION}${r.id}`, accent: true },
      { label: 'Decline', action: `${SECRET_DECLINE_ACTION}${r.id}` },
    ],
    source: { domainId: r.projectId },
  })
  if (key) { cards.set(r.id, key); raises.set(r.id, raise) }
  return { surfaced: !!key }
}

/**
 * 439: a project's first use of a shared key. The same Needs-you contract as a value card (433): it carries ENTER, so
 * every surface that lists it opens the choice in main's dialog, never the asking pane; Allow and Decline answer it
 * from the card itself. No value is typed for it.
 */
function raiseAllowCard(r: SecretRequest, where: string, raise: number): { surfaced: boolean } {
  const project = r.projectName || 'this project'
  const key = pushToast({
    severity: 'warn',
    agentNotice: {
      kind: 'question', incidentId: secretIncident(r.id, raise), paneId: r.requesterPaneId ?? undefined, sessionId: r.requesterSessionId ?? undefined,
      humanRequest: { basis: 'explicit-escalation', reason: `${r.requestedBy} asks to use the shared key ${r.name} in ${project}`, context: `${r.purpose}\n${where}` },
      sourceEvent: 'secrets-request',
      needsYou: { ask: 'escalation', need: 'secret' },
    },
    title: `Shared key for ${r.name}${r.projectName ? ` · ${r.projectName}` : ''}`,
    detail: `${r.requestedBy}: ${r.purpose}`.slice(0, 240),
    ttlMs: 0,
    actions: [
      { label: `Allow for ${project}`.slice(0, 60), action: `${SECRET_ALLOW_ACTION}${r.id}`, accent: true },
      { label: 'Details…', action: `${SECRET_ENTER_ACTION}${r.id}` },
      { label: 'Decline', action: `${SECRET_DECLINE_ACTION}${r.id}` },
    ],
    source: { domainId: r.projectId },
  })
  if (key) { cards.set(r.id, key); surfaced.add(r.id); raises.set(r.id, raise) }
  return { surfaced: !!key }
}

/**
 * 661: an agent asks to use a STORED secret in one more way (write it to .env, set it on Railway, run commands). The
 * value stays; nothing is typed. The same contract as the allow card (433, 439): ENTER opens main's dialog from every
 * surface, Allow and Decline answer from the card, and only the app's top frame can answer (`answerAllow`).
 */
function raiseGrantCard(r: SecretRequest, raise: number): { surfaced: boolean } {
  const adds = (r.adds ?? []).map((d) => destinationLine(d, r)).join(' · ')
  const key = pushToast({
    severity: 'warn',
    agentNotice: {
      kind: 'question', incidentId: secretIncident(r.id, raise), paneId: r.requesterPaneId ?? undefined, sessionId: r.requesterSessionId ?? undefined,
      humanRequest: { basis: 'explicit-escalation', reason: `${r.requestedBy} asks to use the stored secret ${r.name} in one more way`, context: `${r.purpose}\n${adds}` },
      sourceEvent: 'secrets-request',
      needsYou: { ask: 'escalation', need: 'secret' },
    },
    title: `${SECRET_GRANT_TITLE} ${r.name}${r.projectName ? ` · ${r.projectName}` : ''}`,
    detail: `${r.requestedBy}: ${r.purpose}`.slice(0, 240),
    ttlMs: 0,
    actions: [
      { label: 'Allow', action: `${SECRET_ALLOW_ACTION}${r.id}`, accent: true },
      { label: 'Details…', action: `${SECRET_ENTER_ACTION}${r.id}` },
      { label: 'Decline', action: `${SECRET_DECLINE_ACTION}${r.id}` },
    ],
    source: { domainId: r.projectId },
  })
  if (key) { cards.set(r.id, key); surfaced.add(r.id); raises.set(r.id, raise) }
  return { surfaced: !!key }
}

function retireCard(requestId: string): void {
  const key = cards.get(requestId)
  cards.delete(requestId)
  surfaced.delete(requestId)
  raises.delete(requestId)
  if (key) resolveAttentionNotice(key)
}

/** 443 r1 (PM rule 3): at start, every pending, unexpired request gets its card again (nothing else would show it until
 *  an agent asked again). Returns how many were raised. */
export async function reraisePendingSecretCards(): Promise<number> {
  let n = 0
  for (const r of await secretsStore().pendingRequests()) if (raiseSecretCard(r).surfaced) n++
  if (n) logger.info(`start-up: ${n} pending secret request card${n === 1 ? '' : 's'} raised again`)
  return n
}

/** 443 r1 (PM rule 5): a project's stored secrets for the founder's list. Names and metadata, never a value. r2 (ruling
 *  3): the shared keys shared with the project are listed with how widely they are shared (`store.founderList`). */
export async function founderSecretList(projectId: unknown): Promise<{ secrets: FounderSecretRow[] } | { error: string }> {
  if (typeof projectId !== 'string' || !projectId) return { error: 'Bad request.' }
  try { return { secrets: await secretsStore().founderList(projectId) } } catch (err) { return { error: err instanceof Error ? err.message : 'Could not read the secrets.' } }
}

/** 443 r1 (PM rule 5): "Replace value…": the founder rotates a stored secret himself, then the same masked dialog (no
 *  card); the old value works until he saves. r2: a project key is always HIS rotation, and an agent's rotation already
 *  open for it is superseded (ruling 2; its asker is told); a shared key's row uses the founder's shared rotation, 439's
 *  `orgRotate` (ruling 3). No agent authority is added: this is top-frame IPC only. */
export async function replaceSecretByFounder(projectId: unknown, name: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  if (typeof projectId !== 'string' || typeof name !== 'string' || !projectId || !name) return { ok: false, error: 'Bad request.' }
  let projectName = ''
  try { projectName = getDb().select().from(domains).where(eq(domains.id, projectId)).get()?.name ?? '' } catch { /* named by its key */ }
  try {
    const row = (await secretsStore().founderList(projectId)).find((s) => s.name === name)
    if (!row) return { ok: false, error: `No secret named ${name} in this project.` }
    const r: { ok: true; request: SecretRequest; superseded?: SecretRequest } | { ok: false; error: string } = row.org
      ? await secretsStore().orgRotate(name, ORG_NAME)
      : await secretsStore().founderRotate(projectId, name, projectName)
    if (!r.ok) return { ok: false, error: r.error }
    const superseded = r.superseded
    logger.info(`replace ${name} project=${projectId} by=founder request=${r.request.id}${row.org ? ' (shared key)' : ''}${superseded ? ` (superseded ${superseded.requestedBy}'s request)` : ''}`)
    if (superseded) tellAsker(superseded, `The human is replacing ${name}'s value themselves; your rotation request for it is now theirs. The old value works until they save.`)
    openPrompt(promptMeta(r.request))
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not start the replacement.' }
  }
}

/** Tell the asking agent, through its own hooks only, that the name is ready. Names only. */
function tellAsker(r: SecretRequest, text: string): void {
  if (!r.requesterSessionId || !ptyManager.getSession?.(r.requesterSessionId)) return
  try {
    const handle = ptyManager.queueInput(r.requesterSessionId, `[secrets] ${text}`, { source: SECRETS_INBOX_SOURCE, hookOnly: true })
    void handle.delivery.catch(() => undefined)
  } catch (err) {
    logger.warn(`could not tell the asker about ${r.name}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function openPrompt(meta: SecretPromptMeta): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
  surfaced.add(meta.requestId)
  win.webContents.send(IPC.SECRETS_PROMPT, meta)
}

/**
 * Only the top frame of the app's own window may answer for the human (never a component iframe, a <webview> or a
 * view's webContents, nor any other webContents). 439 s1 r2: the window's OWN webContents, not merely one it hosts, and
 * the same check for every secrets IPC and every secrets toast action.
 */
function fromMainTopFrame(e: unknown): boolean {
  try {
    const ev = e as IpcMainInvokeEvent
    const win = BrowserWindow.fromWebContents(ev.sender)
    return !!win && win.webContents === ev.sender && !!ev.senderFrame && ev.senderFrame === ev.sender.mainFrame
  } catch { return false }
}

export async function submitSecret(requestId: unknown, value: unknown): Promise<SecretSubmitResult> {
  if (typeof requestId !== 'string' || typeof value !== 'string') return { ok: false, error: 'Bad request.' }
  const r = await secretsStore().submit(requestId, value)
  if (!r.ok) return r
  addSecretForRedaction(r.request.name, value)
  retireCard(requestId)
  logger.info(`set ${r.request.name} project=${r.request.projectId} request=${requestId} ${r.rotated ? '(rotated)' : ''}`)
  tellAsker(r.request, `${r.request.name} is ${r.rotated ? 'rotated' : 'set'}. Use it by name: workspace.secrets.exec({name: '${r.request.name}', command}). You will never see its value.`)
  return { ok: true, name: r.request.name }
}

/**
 * 587: the human's Save on a file secret. The renderer sends a PATH (chosen, dropped, or the agent's proposal they
 * confirmed); main reads the file NOW and never before, bounded to 1 MB, and the store encrypts it at once. The renderer
 * never holds the content, and nothing here logs it or the fields.
 */
export async function submitSecretFile(requestId: unknown, path: unknown, fields: unknown): Promise<SecretSubmitResult> {
  if (typeof requestId !== 'string' || typeof path !== 'string' || !path) return { ok: false, error: 'Bad request.' }
  const f = (fields ?? {}) as Record<string, unknown>
  const given = {
    ...(typeof f.KEY_ID === 'string' ? { KEY_ID: f.KEY_ID.slice(0, 64) } : {}),
    ...(typeof f.ISSUER_ID === 'string' ? { ISSUER_ID: f.ISSUER_ID.slice(0, 64) } : {}),
  }
  const pending = await secretsStore().getRequest(requestId)
  if (!pending || pending.status !== 'pending') return { ok: false, error: pending ? `This request is ${pending.status}.` : 'Unknown request.' }
  if (!pending.type) return { ok: false, error: 'This secret is a typed value, not a file.' }
  const read = await readSecretFile(path, pending.type, given)
  if (!read.ok) return read
  const r = await secretsStore().submitFile(requestId, read.file)
  read.file.bytes.fill(0)
  if (!r.ok) return r
  retireCard(requestId)
  logger.info(`set ${r.request.name} project=${r.request.projectId} request=${requestId} (${pending.type}, ${read.file.fileName}, ${read.file.bytes.length} bytes)${r.rotated ? ' (rotated)' : ''}`)
  tellAsker(r.request, fileSetMessage(r.request.name, pending.type, r.rotated))
  return { ok: true, name: r.request.name }
}

/** 587: what the agent's proposed path matches, for the dialog's list (names, sizes, dates; nothing is opened). Only for
 *  a pending file request main has put in front of the human this session. */
async function secretFileCandidates(requestId: unknown): Promise<{ ok: true; candidates: SecretFileCandidate[] } | { ok: false; error: string }> {
  if (typeof requestId !== 'string' || !surfaced.has(requestId)) return { ok: false, error: 'Unknown request.' }
  const r = await secretsStore().getRequest(requestId)
  if (!r || r.status !== 'pending' || !r.type) return { ok: false, error: 'Unknown request.' }
  return { ok: true, candidates: r.proposedPath ? await fileCandidates(r.proposedPath) : [] }
}

export async function declineSecret(requestId: unknown): Promise<{ ok: boolean }> {
  if (typeof requestId !== 'string') return { ok: false }
  const r = await secretsStore().decline(requestId)
  retireCard(requestId)
  if (r) tellAsker(r, r.kind === 'allow'
    ? `The human declined the shared key ${r.name} for this project. Do not ask again for it unless they say so.`
    : r.kind === 'grant'
    ? `The human declined to allow ${r.name} for ${(r.adds ?? []).join(', ')}. It still works as before. Do not ask again unless they say so.`
    : `The human declined to give ${r.name}. Do not ask again for it unless they say so.`)
  return { ok: !!r }
}

/**
 * 439: the human's Allow. 439 s1 r2 (the agent's review #1, PM ruling): the ONE entry for every Allow (the card's button,
 * which arrives as a TOAST_ACTION, and the dialog's IPC). Before anything changes it checks that the sender is the top
 * frame of the app's own window and that the request is one main surfaced and still holds open (a live card); a toast
 * action must also name its toast. `shareAll`: the dialog's "Share with all projects".
 */
async function answerAllow(e: unknown, requestId: unknown, opts: { shareAll?: unknown; toastId?: unknown } = {}): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!fromMainTopFrame(e)) return { ok: false, error: 'Not allowed from this frame.' }
  if ('toastId' in opts && (typeof opts.toastId !== 'string' || !opts.toastId)) return { ok: false, error: 'Bad request.' }
  if (typeof requestId !== 'string' || !surfaced.has(requestId)) return { ok: false, error: 'Unknown request.' }
  const shareAll = opts.shareAll
  // 661: the same one entry answers a `grant` ask (a stored secret gains destinations; no value, nothing shared).
  const asked = await secretsStore().getRequest(requestId)
  if (asked?.kind === 'grant') {
    const g = await secretsStore().grantAllow(requestId)
    if (!g.ok) { const still = await secretsStore().getRequest(requestId); if (still?.status !== 'pending') retireCard(requestId); return g }
    retireCard(requestId)
    const adds = g.request.adds ?? []
    logger.info(`allowed ${g.request.name} for ${adds.join(',')} project=${g.request.projectId} request=${requestId}`)
    tellAsker(g.request, `The human allowed ${g.request.name} for ${adds.join(', ')}. Use it by name${adds.includes('env-file') ? ` (workspace.secrets.writeEnv({name: '${g.request.name}'}))` : ''}. You will never see its value.`)
    return { ok: true }
  }
  const r = await secretsStore().orgAllow(requestId, { shareAll: shareAll === true })
  if (!r.ok) { const still = await secretsStore().getRequest(requestId); if (still?.status !== 'pending') retireCard(requestId); return r }
  retireCard(requestId)
  logger.info(`allowed shared ${r.request.name} project=${r.request.projectId} request=${requestId}${shareAll === true ? ' (shared with all)' : ''}`)
  tellAsker(r.request, `The shared key ${r.request.name} is allowed for this project. Use it by name: workspace.secrets.exec({name: '${r.request.name}', command}). You will never see its value.`)
  return { ok: true }
}

/** 439 s2: a project's display name (Keys-tab and toast wording), or its id when it is gone. */
function projectNameOf(id: string): string {
  try { return getDb().select().from(domains).where(eq(domains.id, id)).get()?.name || id } catch { return id }
}

/** 439 s2: tell a lead's session something (its own hooks only). Names only. */
function tellSession(sessionId: string | null | undefined, text: string): void {
  if (!sessionId || !ptyManager.getSession?.(sessionId)) return
  try {
    const handle = ptyManager.queueInput(sessionId, `[secrets] ${text}`, { source: SECRETS_INBOX_SOURCE, hookOnly: true })
    void handle.delivery.catch(() => undefined)
  } catch { /* the pane is gone: nothing to tell */ }
}

/** 439 s2: share id → the attention key of its "shared" toast, so an Undo from the Keys tab retires it too. */
const shareToasts = new Map<string, string>()

/**
 * 439 s2: a lead shared a key. The human hears it at once, as information (no card, nothing waits on them): "the agent
 * shared ELEVENLABS_API_KEY with BirdBite", with Undo.
 */
function sharedNotice(record: OrgShareRecord, names: Record<string, string>): void {
  const label = (p: string) => names[p] || projectNameOf(p)
  const key = pushToast({
    severity: 'info',
    title: `${record.agent} shared ${record.name} with ${record.toProjects.map(label).join(', ')}`.slice(0, 160),
    detail: `From ${label(record.projectId)}. Agents there can use it by name now, without asking you; every use is logged per project. Undo stops it, also on the Keys tab.`,
    ttlMs: 20_000,
    actions: [{ label: 'Undo', action: `${SECRET_UNDO_SHARE_ACTION}${record.id}` }],
    source: { domainId: record.projectId },
  })
  if (key) shareToasts.set(record.id, key)
}

/** 439 s2: the human's Undo of a lead's share: the toast's button or the Keys tab's row, top frame only. */
async function undoShare(e: unknown, id: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!fromMainTopFrame(e)) return { ok: false, error: 'Not allowed from this frame.' }
  if (typeof id !== 'string' || !id || id.length > 64) return { ok: false, error: 'Bad request.' }
  const r = await secretsStore().orgUndoShare(id)
  const key = shareToasts.get(id)
  shareToasts.delete(id)
  if (key) resolveAttentionNotice(key)
  if (!r.ok) return r
  const where = r.removed.map(projectNameOf).join(', ')
  logger.info(`undid share ${id} ${r.record.name} removed=${r.removed.join(',')}`)
  tellSession(r.record.sessionId, `The human undid your share of ${r.record.name}${where ? ` with ${where}` : ''}. Do not share it again unless they say so.`)
  return { ok: true }
}

/** 439: an Org page share choice from the renderer: all projects, or a list of project ids. */
function shareOf(raw: unknown): OrgShare | null {
  if (raw === 'all') return 'all'
  const projects = (raw as { projects?: unknown } | null)?.projects
  return Array.isArray(projects) && projects.length <= 500 && projects.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 200) ? { projects: [...new Set(projects as string[])] } : null
}

/** 439: the founder's Org page, renderer IPC only (top frame). No HTTP route can share, promote, allow, rotate or revoke
 *  a shared key, so an agent holding the API key cannot approve its own ask. */
function startOrgKeys(): void {
  const orgName = ORG_NAME
  const guard = <A extends unknown[], R, F>(fn: (...a: A) => Promise<R>, refused: F) => async (e: IpcMainInvokeEvent, ...a: A): Promise<R | F> => {
    if (!fromMainTopFrame(e)) return refused
    try { return await fn(...a) } catch (err) {
      logger.error(`org keys: ${err instanceof Error ? err.message : 'unknown error'}`)
      return refused
    }
  }
  const no = { ok: false as const, error: 'Not allowed.' }
  ipcMain.handle(IPC.SECRETS_ALLOW, (e, p: { requestId?: unknown; shareAll?: unknown } | undefined) => answerAllow(e, p?.requestId, { shareAll: p?.shareAll }).catch(() => no))
  ipcMain.handle(IPC.ORG_KEYS, guard(async () => ({ ok: true as const, orgName, ...await secretsStore().orgSnapshot() }), no))
  ipcMain.handle(IPC.ORG_USAGE, guard(async (p: { name?: unknown }) => validSecretName(p?.name) ? { ok: true as const, lines: await secretsStore().orgUsage(p.name) } : no, no))
  ipcMain.handle(IPC.ORG_PROMOTE, guard(async (p: { projectId?: unknown; name?: unknown; share?: unknown }) => {
    const share = shareOf(p?.share)
    if (typeof p?.projectId !== 'string' || !validSecretName(p?.name) || !share) return no
    const r = await secretsStore().orgPromote(p.projectId, p.name, share)
    if (r.ok) logger.info(`shared ${p.name} from project=${p.projectId}`)
    return r
  }, no))
  ipcMain.handle(IPC.ORG_SHARE, guard(async (p: { name?: unknown; share?: unknown }) => {
    const share = shareOf(p?.share)
    if (!validSecretName(p?.name) || !share) return no
    const r = await secretsStore().orgSetShare(p.name, share)
    if (r.ok) for (const id of r.closedRequests) retireCard(id)
    return r.ok ? { ok: true as const } : r
  }, no))
  // 439 s2: the Keys tab's Undo on a lead's share, and its "Founder only" switch (agents cannot share such a key).
  ipcMain.handle(IPC.ORG_UNDO_SHARE, (e, p: { id?: unknown } | undefined) => undoShare(e, p?.id).catch(() => no))
  ipcMain.handle(IPC.ORG_FOUNDER_ONLY, guard(async (p: { projectId?: unknown; name?: unknown; on?: unknown }) => {
    if (typeof p?.projectId !== 'string' || !p.projectId || !validSecretName(p?.name) || typeof p?.on !== 'boolean') return no
    return secretsStore().setFounderOnly(p.projectId, p.name, p.on)
  }, no))
  ipcMain.handle(IPC.ORG_ROTATE, guard(async (p: { name?: unknown }) => {
    if (!validSecretName(p?.name)) return no
    const r = await secretsStore().orgRotate(p.name, orgName)
    if (!r.ok) return r
    openPrompt(promptMeta(r.request))
    return { ok: true as const }
  }, no))
  ipcMain.handle(IPC.ORG_REVOKE, guard(async (p: { name?: unknown }) => {
    if (!validSecretName(p?.name)) return no
    const r = await secretsStore().revoke(ORG_PROJECT, p.name, { paneId: null, agent: 'human' })
    for (const id of r.closedRequests) retireCard(id)
    void recheckUnlock()
    if (r.revoked) logger.info(`revoked shared ${p.name}`)
    return r.revoked || r.queued ? { ok: true as const, queued: r.queued } : { ok: false as const, error: `No shared key named ${p.name}.` }
  }, no))
}

let unlocking = false
/** The store file's plain metadata (no keychain): does it hold secrets, and which panes used one? Unreadable or
 *  unparsable counts as "holds secrets": the unlock then decides, and a failure stays locked (fail closed). */
function storeOnDisk(): { holdsSecrets: boolean; usedPanes: string[] } {
  const path = join(app.getPath('userData'), 'secrets', 'store.json')
  if (!existsSync(path)) return { holdsSecrets: false, usedPanes: [] }
  try {
    // 439 s1 r2 (the agent's review #2): a shared key is a stored value like a project key. A store that holds only shared
    // keys (every project key promoted) must hold the same barrier, or its used panes' journals flow unredacted.
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { secrets?: unknown; orgSecrets?: unknown }
    const count = (list: unknown) => (Array.isArray(list) ? list.length : 0)
    return { holdsSecrets: count(raw.secrets) + count(raw.orgSecrets) > 0, usedPanes: usedPanesOf(raw) }
  } catch { return { holdsSecrets: true, usedPanes: [] } }
}

/** The unlock: SUCCESS only when every stored value is known to the redactor (r3, F4). Then (r5, F4.2) forget the
 *  used-pane marks whose scrollback journal no longer exists, the only way a mark is ever removed. */
async function unlockStore(): Promise<void> {
  await secretsStore().ready()
  const problem = await secretsStore().unlockProblem()
  if (problem) throw new Error(problem)
  const journals = join(app.getPath('userData'), 'scrollback')
  void secretsStore().pruneUsedPanes((paneId) => existsSync(join(journals, `${paneId.replace(/[^a-zA-Z0-9_-]/g, '')}.log`)) /* scrollback-journal pathFor */).catch(() => undefined)
}

function noticeLocked(reason: string): void {
  logger.error(`secret store locked: ${reason}`)
  pushToast({
    severity: 'error',
    title: 'Secret store locked: secrets are off',
    detail: `${reason}. Until it unlocks, agents cannot request or use secrets, and the saved history of panes that used one is held back.`.slice(0, 480),
    ttlMs: 0,
  })
}

/**
 * Boot, FIRST thing after app ready (r2-r4, F4): when the store holds secrets it must unlock SUCCESSFULLY (every
 * stored value decrypted and known to the redactor). Until it has, the secrets feature is off (routes.ts, store.ts)
 * and the journals of panes that used a secret before are held back (scrollback-journal.ts); nothing else changes.
 * A failed unlock stays locked for the session (until the undecryptable secrets are revoked) and tells the human.
 * Never awaited: a keychain prompt must not hold up the app's start.
 */
export function beginSecretsRedaction(): void {
  if (unlocking) return
  unlocking = true
  const disk = storeOnDisk()
  if (!disk.holdsSecrets) return
  setSecretUsingPanes(disk.usedPanes)
  const ready = unlockStore()
  setRedactionPending(ready)
  ready.catch((err) => noticeLocked(err instanceof Error ? err.message : 'unknown error'))
}

/** After a revoke: if nothing undecryptable is left, the redactor knows every value again. */
async function recheckUnlock(): Promise<void> {
  if (!redactionBlocked()) return
  try {
    const problem = await secretsStore().unlockProblem()
    if (problem) markRedactionFailed()
    else { markRedactionReady(); logger.info('secret store unlocked: redaction knows every stored secret again') }
  } catch { markRedactionFailed() }
}

/** 587: this instance's private root for file-secret copies, prepared (0700, owned, a crash's leftovers swept once). */
function secretFilesRoot(): string {
  return prepareSecretFilesRoot(secretFilesRootFor(app.getPath('userData')), (line) => logger.info(line))
}

let started = false
/** Register the card's buttons and the dialog's IPC, expire stale requests (values are loaded by beginSecretsRedaction). */
export function startSecrets(): void {
  if (started) return
  started = true
  // 587: the private root for file-secret copies; its first preparation sweeps copies a crash left behind.
  try { secretFilesRoot() } catch (err) { logger.warn(`secret files root: ${err instanceof Error ? err.message : 'unavailable'}`) }
  secretExecRuns()
  // 439 s1 r2: every secrets toast action is sender-checked (it gets the TOAST_ACTION event): only the app's own top
  // frame opens the dialog, declines or allows; anything else is ignored.
  registerSenderCheckedToastActionPrefix(SECRET_ENTER_ACTION, async (action, _toastId, e) => {
    if (!fromMainTopFrame(e)) return
    const id = action.slice(SECRET_ENTER_ACTION.length)
    const r = await secretsStore().getRequest(id)
    if (r?.status === 'pending') openPrompt(promptMeta(r))
    else retireCard(id)
  })
  registerSenderCheckedToastActionPrefix(SECRET_DECLINE_ACTION, async (action, _toastId, e) => {
    if (fromMainTopFrame(e)) await declineSecret(action.slice(SECRET_DECLINE_ACTION.length))
  })
  registerSenderCheckedToastActionPrefix(SECRET_ALLOW_ACTION, async (action, toastId, e) => { await answerAllow(e, action.slice(SECRET_ALLOW_ACTION.length), { toastId }) })
  // 439 s2: Undo on the toast that tells the human a lead shared a key. The same sender check (undoShare).
  registerSenderCheckedToastActionPrefix(SECRET_UNDO_SHARE_ACTION, async (action, _toastId, e) => { await undoShare(e, action.slice(SECRET_UNDO_SHARE_ACTION.length)) })
  startOrgKeys()
  // The value arrives here and nowhere else. The handler never logs its argument.
  ipcMain.handle(IPC.SECRETS_SUBMIT, async (e, params: { requestId?: unknown; value?: unknown }) => {
    if (!fromMainTopFrame(e)) return { ok: false, error: 'Not allowed from this frame.' }
    try { return await submitSecret(params?.requestId, params?.value) } catch (err) {
      logger.error(`submit failed: ${err instanceof Error ? err.message : 'unknown error'}`)
      return { ok: false, error: 'Could not store the secret. Nothing was saved.' }
    }
  })
  // 587: a file secret's Save (a path; main reads the file now) and the dialog's list of what the proposal matches.
  ipcMain.handle(IPC.SECRETS_SUBMIT_FILE, async (e, params: { requestId?: unknown; path?: unknown; fields?: unknown }) => {
    if (!fromMainTopFrame(e)) return { ok: false, error: 'Not allowed from this frame.' }
    try { return await submitSecretFile(params?.requestId, params?.path, params?.fields) } catch (err) {
      logger.error(`submit file failed: ${err instanceof Error ? err.message : 'unknown error'}`)
      return { ok: false, error: 'Could not store the file. Nothing was saved.' }
    }
  })
  ipcMain.handle(IPC.SECRETS_FILE_CANDIDATES, async (e, params: { requestId?: unknown }) => {
    if (!fromMainTopFrame(e)) return { ok: false, error: 'Not allowed from this frame.' }
    try { return await secretFileCandidates(params?.requestId) } catch { return { ok: false, error: 'Could not list the files.' } }
  })
  ipcMain.handle(IPC.SECRETS_DECLINE, async (e, params: { requestId?: unknown }) => {
    if (!fromMainTopFrame(e)) return { ok: false }
    return declineSecret(params?.requestId)
  })
  // 443 r1: the founder's list and his own "Replace value…" (top frame only; neither carries a value).
  ipcMain.handle(IPC.SECRETS_LIST_FOUNDER, async (e, params: { projectId?: unknown }) => {
    if (!fromMainTopFrame(e)) return { error: 'Not allowed from this frame.' }
    return founderSecretList(params?.projectId)
  })
  ipcMain.handle(IPC.SECRETS_REPLACE, async (e, params: { projectId?: unknown; name?: unknown }) => {
    if (!fromMainTopFrame(e)) return { ok: false, error: 'Not allowed from this frame.' }
    return replaceSecretByFounder(params?.projectId, params?.name)
  })
  beginSecretsRedaction()
  void secretsStore().sweepExpired().then((rs) => { for (const r of rs) retireCard(r.id) }).then(() => reraisePendingSecretCards()).catch(() => undefined)
  const sweep = setInterval(() => {
    void secretsStore().sweepExpired().then((rs) => { for (const r of rs) { retireCard(r.id); tellAsker(r, `Your request for ${r.name} expired unanswered.`) } }).catch(() => undefined)
  }, 10 * 60_000)
  sweep.unref?.()
}

/** The routes' host, given api-server's own caller and project resolution. */
export function secretsApiHost(base: {
  caller(req: Request): { paneId: string | null; sessionId: string | null; projectId: string | null }
  project(req: Request, explicit?: string | null): ProjectResolution
}): SecretsApiHost {
  const projectInfo = (id: string) => {
    const row = getDb().select().from(domains).where(eq(domains.id, id)).get()
    return { projectId: id, projectName: row?.name ?? '', projectPath: row?.projectPath ?? null }
  }
  return {
    store: secretsStore(),
    execRuns: secretExecRuns(),
    caller: (req): SecretsCaller => {
      const c = base.caller(req)
      let agent = c.paneId ?? 'api'
      try {
        const leaf = c.paneId ? tabStore.findPaneById(c.paneId)?.leaf as { agentIdentity?: { name?: string }; displayName?: string; title?: string } | undefined : undefined
        agent = leaf?.agentIdentity?.name || leaf?.displayName || leaf?.title || agent
      } catch { /* name only */ }
      return { ...c, agent }
    },
    project: (req, explicit) => {
      const r = base.project(req, explicit)
      return r.ok ? { ok: true, ...projectInfo(r.projectId) } : { ok: false, error: r.error }
    },
    raiseCard: raiseSecretCard,
    retireCard,
    // 439 s2: who may share (Workspace's own lead record), a worker's lead by name, share targets, and the toast.
    isLead: (paneId) => { try { return isLeadPane(paneId) } catch { return false } },
    leadNameOf: (paneId) => {
      try {
        const lead = leadOfPane(paneId)
        const leaf = lead ? tabStore.findPaneById(lead.paneId)?.leaf as { agentIdentity?: { name?: string }; displayName?: string; title?: string } | undefined : undefined
        return leaf?.agentIdentity?.name || leaf?.displayName || leaf?.title || null
      } catch { return null }
    },
    findProject: (idOrName) => {
      const rows = getDb().select().from(domains).all()
      const byId = rows.find((r) => r.id === idOrName)
      const byName = rows.filter((r) => (r.name ?? '').trim().toLowerCase() === idOrName.toLowerCase())
      const row = byId ?? (byName.length === 1 ? byName[0] : undefined)
      return row ? { projectId: row.id, projectName: row.name ?? '' } : null
    },
    sharedNotice,
    afterRevoke: () => { void recheckUnlock() },
    childEnv: () => baseEnvForExec(getLaunchEnv()),
    log: (line) => logger.info(line),
    filesRoot: secretFilesRoot,
  }
}
