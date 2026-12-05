import { promises as fsp } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { SecretExecRuns, execFingerprint, validExecRunId } from './exec-runs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { Express, Request, RequestHandler, Response } from 'express'
import { AGENT_SHARE_MAX_PROJECTS, parseDestinations, parseSecretType, validSecretName, type SecretDestination, type SecretRailwayTarget, type SecretScope } from '../../../shared/secrets'
import { LOCKED_ERROR, requestView, type OrgShareRecord, type SecretRequest, type SecretStore, type UseCheck } from './store'
import { EXEC_DEFAULT_TIMEOUT_MS, EXEC_MAX_TIMEOUT_MS, obviousPrint, runWithSecrets } from './exec'
import { fileSecretFieldEnv, obviousFilePrint } from './secret-files'
import { ENV_FILE_NAME_RE, writeEnvKey } from './env-file'
import { RAILWAY_TARGET_RE, railwaySetVariable } from './railway-set'
import { FEATURES } from '../../../shared/feature-flags'

/** G1 A10: the public build has no Railway integration (README): a Railway destination is refused at the request and
 *  at the use, so an older grant cannot reach the Railway CLI either. The founder's build keeps it. */
const RAILWAY_REFUSED = 'Railway is not part of this build: a secret can go to commands (exec) or an env file'

/**
 * HTTP behind `workspace.secrets.*` (306). Agents act on NAMES; no route takes or returns a value. The value
 * arrives only over IPC from the human's masked dialog (host.ts). Every response also passes the API-wide
 * redaction (api-server's `res.send` wrapper), so output an agent's command prints is redacted twice over.
 *
 *   POST /api/secrets/requests       {name, purpose, projectId?, scope?, destinations?, envFile?, railway?}
 *   GET  /api/secrets/requests/:id   the request's status
 *   GET  /api/secrets                names, last 4, created, last used, consumers, open requests
 *   POST /api/secrets/exec           {names|name, command, cwd?, timeoutSec?}
 *   POST /api/secrets/share          {name, toProjects}  (439 s2: a lead of the key's project only)
 *   POST /api/secrets/env-file       {name, key?}
 *   POST /api/secrets/railway        {name, key?, skipDeploys?}
 *   POST /api/secrets/revoke         {name}
 *   POST /api/secrets/rotate         {name}
 */

export interface SecretsCaller {
  paneId: string | null
  sessionId: string | null
  /** The agent's display name ("Nora"), else its pane id; audited as the consumer. */
  agent: string
  projectId: string | null
}

export interface SecretsProject {
  projectId: string
  projectName: string
  projectPath: string | null
}

export interface SecretsApiHost {
  store: SecretStore
  caller(req: Request): SecretsCaller
  project(req: Request, explicit?: string | null): ({ ok: true } & SecretsProject) | { ok: false; error: string }
  /** Raise (or re-raise) the human's card for a pending request. `surfaced` false: notifications are muted. */
  raiseCard(request: SecretRequest, opts: { again: boolean }): { surfaced: boolean }
  /** Retire the human's card for a request that closed without them (a revoke closed a pending rotation). */
  retireCard?(requestId: string): void
  /** After a revoke: the store may be fully decryptable again (r3, F4). */
  afterRevoke?(): void
  /** 439 s2: is this pane a lead, by Workspace's own record (lead-ownership.ts)? Absent: nobody may share. */
  isLead?(paneId: string): boolean
  /** 439 s2: the name of the pane's lead, for a worker's refusal. */
  leadNameOf?(paneId: string): string | null
  /** 439 s2: a project by id, or by its exact name (case-insensitive), as a share target. */
  findProject?(idOrName: string): { projectId: string; projectName: string } | null
  /** 439 s2: tell the human a lead shared a key (an informational toast with Undo). */
  sharedNotice?(record: OrgShareRecord, projectNames: Record<string, string>): void
  /** The base env of an exec/railway child: login env with HORMESIS_* removed. */
  childEnv(): Record<string, string>
  log(line: string): void
  /** 587: this instance's private root for file-secret copies (prepared: 0700, a crash's leftovers swept). */
  filesRoot?(): string
  run?: typeof runWithSecrets
  execRuns?: SecretExecRuns
  writeEnv?: typeof writeEnvKey
  railway?: typeof railwaySetVariable
}

const MAX_COMMAND = 8_000
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

function namesOf(body: Record<string, unknown>): string[] | null {
  const raw = body.names ?? (body.name !== undefined ? [body.name] : undefined)
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) return null
  return raw.every(validSecretName) ? [...new Set(raw as string[])] : null
}

export function installSecretsApi(app: Express, auth: RequestHandler, h: SecretsApiHost): void {
  const run = h.run ?? runWithSecrets
  const execRuns = h.execRuns ?? new SecretExecRuns(undefined, h.log)
  const writeEnv = h.writeEnv ?? writeEnvKey
  const railway = h.railway ?? railwaySetVariable

  // r2 (F4): no secrets route answers until the store is loaded, which is also when the redactor has learned every
  // stored value. A store that cannot load (unreadable, corrupt) refuses every route: fail closed.
  // r4 (F4, PM ruling): while the store is LOCKED (a stored value cannot be decrypted) the feature is OFF: only the
  // list, a request's status and revoke (queued, never destructive) answer; nothing can be requested, set or used,
  // so no value can be injected this session.
  app.use('/api/secrets', async (req, res, next) => {
    let problem: string | null
    try { await h.store.ready(); problem = await h.store.unlockProblem() } catch {
      h.log('store not ready: refusing secrets routes')
      return void res.status(503).json({ error: 'the secret store could not be opened; no secret can be used until it is fixed' })
    }
    const allowed = req.method === 'GET' || (req.method === 'POST' && req.path === '/revoke')
    if (problem && !allowed) return void res.status(503).json({ error: LOCKED_ERROR(problem), locked: true })
    next()
  })

  /** EVERY route (439 s1 r2, a security fix to 306 too): the caller must be an agent pane identified by its pane token
   *  (host: secrets/caller.ts), acting in ITS OWN project. No header, cwd or body field can name another project. */
  const agentInProject = (req: Request, explicit: unknown): { ok: true; caller: SecretsCaller; project: SecretsProject } | { ok: false; status: number; error: string } => {
    const caller = h.caller(req)
    if (!caller.paneId) return { ok: false, status: 403, error: 'secrets are used from an agent pane only (no calling pane was identified: the pane token is missing or unknown)' }
    if (!caller.projectId) return { ok: false, status: 403, error: 'the calling pane belongs to no project' }
    if (typeof explicit === 'string' && explicit && explicit !== caller.projectId) return { ok: false, status: 403, error: "secrets are per project: you can only use your own project's" }
    const p = h.project(req, caller.projectId)
    if (!p.ok) return { ok: false, status: 400, error: p.error }
    return { ok: true, caller, project: p }
  }

  /**
   * 439: a refused use. When it names a shared key this project has never been answered on, its first use asks the
   * human (the allow card, once per open ask) and the agent hears that, never the key's value or who else holds it.
   */
  const refuseUse = async (res: Response, use: Extract<UseCheck, { ok: false }>, ctx: { caller: SecretsCaller; project: SecretsProject }, destination: SecretDestination): Promise<void> => {
    if (use.ask) {
      const a = await h.store.askOrg({
        projectId: ctx.project.projectId, projectName: ctx.project.projectName, name: use.ask, purpose: `first use (${destination}) by ${ctx.caller.agent}`, scope: 'project',
        destinations: destination === 'exec' ? ['exec'] : ['exec', destination], ...(destination === 'env-file' ? { envFile: '.env' } : {}),
        requesterPaneId: ctx.caller.paneId, requesterSessionId: ctx.caller.sessionId, requestedBy: ctx.caller.agent,
      })
      if (a?.ok) {
        const { surfaced } = h.raiseCard(a.request, { again: a.existing })
        h.log(`org ask ${a.request.id} ${use.ask} project=${ctx.project.projectId} by=${ctx.caller.agent} existing=${a.existing} surfaced=${surfaced}`)
        return void res.status(409).json({ error: `${use.ask} is a shared key; the human has been asked to allow it for this project. You get a message when they decide; then run this again.`, ...requestView(a.request), surfaced })
      }
      if (a) return void res.status(a.status).json({ error: a.error })
    }
    res.status(use.status).json({ error: use.error, ...(use.locked ? { locked: true } : {}) })
  }

  app.post('/api/secrets/requests', auth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (!validSecretName(body.name)) return void res.status(400).json({ error: 'name must look like an env var: A-Z, 0-9 and _, starting with a letter or _ (max 64)' })
    const purpose = str(body.purpose, 500)
    if (!purpose) return void res.status(400).json({ error: 'purpose required: one line the human reads on the card (what it is for)' })
    const scope: SecretScope | null = body.scope === undefined ? 'project' : body.scope === 'project' || body.scope === 'requester' ? body.scope : null
    if (!scope) return void res.status(400).json({ error: "scope must be 'project' or 'requester'" })
    const destinations = parseDestinations(body.destinations)
    if (!destinations) return void res.status(400).json({ error: "destinations must be a list of 'exec', 'env-file', 'railway'" })
    // 587: a secret that is a file: the human chooses it in the dialog; the agent may propose where it is.
    const type = parseSecretType(body.type)
    if (!type) return void res.status(400).json({ error: "type must be 'text' (default), 'file' or 'app-store-connect'" })
    if (type !== 'text' && destinations.some((d) => d !== 'exec')) return void res.status(400).json({ error: 'a file secret goes only to commands (exec): each command gets a private temporary copy at $NAME' })
    let proposedPath: string | undefined
    if (body.path !== undefined) {
      if (type === 'text') return void res.status(400).json({ error: "path is for a file secret: pass type 'file' or 'app-store-connect'" })
      if (typeof body.path !== 'string' || !body.path.trim() || body.path.length > 1024 || body.path.includes('\0')) return void res.status(400).json({ error: 'path must be the file (or a * glob in its last segment), at most 1024 characters' })
      proposedPath = body.path.trim()
    }
    let envFile: string | undefined
    if (destinations.includes('env-file')) {
      envFile = body.envFile === undefined ? '.env' : typeof body.envFile === 'string' ? body.envFile : ''
      const parts = envFile.replace(/\\/g, '/').split('/')
      if (!envFile || isAbsolute(envFile) || parts.includes('..') || !ENV_FILE_NAME_RE.test(parts.at(-1) ?? '')) return void res.status(400).json({ error: 'envFile must be a project-relative path to a file named .env or .env.<suffix>' })
    }
    if (destinations.includes('railway') && !FEATURES.founderTools) return void res.status(400).json({ error: RAILWAY_REFUSED })
    let target: SecretRailwayTarget | undefined
    if (destinations.includes('railway')) {
      const r = (body.railway ?? {}) as Record<string, unknown>
      for (const k of ['service', 'environment'] as const) if (r[k] !== undefined && (typeof r[k] !== 'string' || !RAILWAY_TARGET_RE.test(r[k] as string))) return void res.status(400).json({ error: `railway.${k} must be a Railway ${k} name` })
      target = { ...(r.service ? { service: r.service as string } : {}), ...(r.environment ? { environment: r.environment as string } : {}) }
    }
    const ctx = agentInProject(req as Request, body.projectId)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const { caller, project: p } = ctx
    const name = body.name as string
    const input = {
      projectId: p.projectId, projectName: p.projectName, name, purpose, scope, destinations, envFile, railway: target,
      requesterPaneId: caller.paneId, requesterSessionId: caller.sessionId, requestedBy: caller.agent,
      ...(type !== 'text' ? { type } : {}), ...(proposedPath ? { proposedPath } : {}),
    }
    // 661: already stored. Asking for a destination it lacks opens the human's click card (Allow / Decline, no value);
    // nothing new asked is still 409. Before 661 this was always 409, a dead end for a secret granted only `exec`.
    const grant = await h.store.askGrant(input)
    if (grant && !grant.ok) return void res.status(grant.status).json({ error: grant.error })
    if (grant) {
      const { surfaced } = h.raiseCard(grant.request, { again: grant.existing })
      h.log(`grant ask ${grant.request.id} ${name} +${(grant.request.adds ?? []).join(',')} project=${p.projectId} by=${caller.agent} existing=${grant.existing} surfaced=${surfaced}`)
      return void res.json({
        ...requestView(grant.request), existing: grant.existing, surfaced, grant: true,
        note: surfaced
          ? `${name} is already stored. The human has been asked to allow it for ${(grant.request.adds ?? []).join(', ')} with one click; no value is typed and you cannot allow it yourself. You get a message when they decide; then use it by name.`
          : 'The card could not be shown (notifications are muted). The request stays open for 24 h.',
      })
    }
    // 439: a shared key of that name: the human allows it for this project (no value is asked for).
    const org = await h.store.askOrg(input)
    if (org && !org.ok) return void res.status(org.status).json({ error: org.error })
    if (org) {
      const { surfaced } = h.raiseCard(org.request, { again: org.existing })
      h.log(`org ask ${org.request.id} ${name} project=${p.projectId} by=${caller.agent} existing=${org.existing} surfaced=${surfaced}`)
      return void res.json({
        ...requestView(org.request), existing: org.existing, surfaced, org: true,
        note: surfaced
          ? `${name} is a shared key of the organisation. The human allows it for this project; you get a message when they decide, then use it by name (workspace.secrets.exec). You never see its value.`
          : 'The card could not be shown (notifications are muted). The request stays open for 24 h.',
      })
    }
    const { request, existing, tookOver } = await h.store.request(input)
    const { surfaced } = h.raiseCard(request, { again: existing })
    h.log(`request ${request.id} ${name} project=${p.projectId} by=${caller.agent} existing=${existing}${tookOver ? ` (asker taken over from ${tookOver})` : ''} surfaced=${surfaced}`)
    res.json({
      ...requestView(request), existing, surfaced,
      note: surfaced
        ? 'The human enters the value in a masked dialog; it never passes through you. You get a message when it is set; then use it by name (workspace.secrets.exec).'
        : 'The card could not be shown (notifications are muted). The request stays open for 24 h.',
      ...(request.type ? { file: 'The human chooses the file in the dialog (your path is only a suggestion). In a command $NAME is the path of a private temporary copy, deleted when it ends; you never see the content.' } : {}),
    })
  })

  app.get('/api/secrets/requests/:id', auth, async (req, res) => {
    const ctx = agentInProject(req as Request, undefined)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const r = await h.store.getRequest(String(req.params.id))
    if (!r || r.projectId !== ctx.project.projectId) return void res.status(404).json({ error: 'unknown request' })
    res.json(requestView(r))
  })

  app.get('/api/secrets', auth, async (req, res) => {
    const ctx = agentInProject(req as Request, typeof req.query.projectId === 'string' ? req.query.projectId : undefined)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    res.json({ projectId: ctx.project.projectId, ...await h.store.list(ctx.project.projectId) })
  })

  app.get('/api/secrets/exec/:runId', auth, (req, res) => {
    const ctx = agentInProject(req as Request, undefined)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const r = execRuns.get(String(req.params.runId), ctx.project.projectId, ctx.caller.paneId!)
    if (!r) return void res.status(404).json({ error: 'run not found for this pane and project' })
    res.json(r)
  })

  app.post('/api/secrets/exec', auth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (body.detach) return void res.status(400).json({ error: 'detach is refused for secret-bearing commands' })
    const runId = body.runId ?? randomUUID()
    if (!validExecRunId(runId)) return void res.status(400).json({ error: 'runId must contain 16–100 letters, digits, underscores or hyphens' })
    const names = namesOf(body)
    if (!names) return void res.status(400).json({ error: 'name (or names, up to 10) required: the secret names to inject' })
    const command = typeof body.command === 'string' ? body.command : ''
    if (!command.trim() || command.length > MAX_COMMAND) return void res.status(400).json({ error: `command required (max ${MAX_COMMAND} characters)` })
    const ctx = agentInProject(req as Request, body.projectId)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const { caller, project } = ctx
    if (!project.projectPath) return void res.status(400).json({ error: 'the project has no folder to run in' })
    let cwd: string
    try {
      const root = await fsp.realpath(project.projectPath)
      cwd = await fsp.realpath(resolve(root, typeof body.cwd === 'string' && body.cwd ? body.cwd : '.'))
      const rel = relative(root, cwd)
      if (rel.startsWith('..') || isAbsolute(rel)) return void res.status(403).json({ error: 'cwd must be inside the project' })
    } catch { return void res.status(400).json({ error: 'cwd does not exist' }) }
    const printing = obviousPrint(command, names)
    if (printing) {
      await h.store.deny(project.projectId, names, caller, `exec refused (${printing}): ${command.slice(0, 300)}`)
      return void res.status(400).json({ error: `refused: ${printing}. Use the secret in the command that needs it; its output comes back redacted.` })
    }
    const sec = Number(body.timeoutSec)
    const timeoutMs = Number.isFinite(sec) && sec > 0 ? Math.min(sec * 1000, EXEC_MAX_TIMEOUT_MS) : EXEC_DEFAULT_TIMEOUT_MS
    const fingerprint = execFingerprint(command, cwd, names, timeoutMs)
    try {
      const previous = execRuns.existing(runId, project.projectId, caller.paneId!, fingerprint)
      if (previous) return void res.json(previous)
    } catch { return void res.status(409).json({ error: 'runId already used for another request' }) }
    const use = await h.store.checkUse(project.projectId, names, 'exec', caller)
    if (!use.ok) return refuseUse(res, use, ctx, 'exec')
    // 587: a file secret is $NAME = the path of a private copy; an App Store Connect key adds $NAME_KEY_ID and
    // $NAME_ISSUER_ID. A field that would shadow another requested secret, or a command that just prints the file (or
    // a field), is refused before anything runs.
    const fileNames = Object.keys(use.files)
    const fieldEnv: Record<string, string> = {}
    for (const n of fileNames) Object.assign(fieldEnv, fileSecretFieldEnv(n, use.files[n].fields))
    const shadow = Object.keys(fieldEnv).find((k) => names.includes(k))
    if (shadow) {
      await h.store.deny(project.projectId, names, caller, `exec refused: ${shadow} is both a secret and a field of a file secret`, use.auth)
      return void res.status(400).json({ error: `refused: ${shadow} is both a stored secret and a field of a file secret; use them in separate commands` })
    }
    const filePrint = obviousFilePrint(command, fileNames) ?? obviousPrint(command, Object.keys(fieldEnv))
    if (filePrint) {
      await h.store.deny(project.projectId, names, caller, `exec refused (${filePrint}): ${command.slice(0, 300)}`, use.auth)
      return void res.status(400).json({ error: `refused: ${filePrint}. Give the path to the tool that reads it (e.g. --key-file "$NAME"); its output comes back redacted.` })
    }
    const copies = fileNames.length === 1 ? 'temporary file' : 'temporary files'
    try {
      // Inside the try: a root that cannot be made private refuses the run and settles its captures (catch below).
      const files = fileNames.length
        ? { files: Object.fromEntries(fileNames.map((n) => [n, { fileName: use.files[n].fileName, bytes: use.files[n].bytes }])), ...(h.filesRoot ? { filesRoot: h.filesRoot() } : {}) }
        : {}
      // checkUse awaits disk: another copy of this request may have started meanwhile.
      const previous = execRuns.existing(runId, project.projectId, caller.paneId!, fingerprint)
      if (previous) {
        await h.store.deny(project.projectId, names, caller, 'duplicate exec request; original run retained', use.auth)
        return void res.json(previous)
      }
      execRuns.start(runId, project.projectId, caller.paneId!, fingerprint,
        { command, cwd, env: h.childEnv(), secrets: { ...use.values, ...fieldEnv }, ...files, timeoutMs },
        result => {
          if (result.secretFiles === 'remove-failed') h.log(`exec run=${runId}: the ${copies} of ${fileNames.join(',')} could NOT be removed; the next start sweeps them`)
          const fileNote = result.secretFiles ? `; ${copies} ${result.secretFiles === 'removed' ? 'removed' : 'NOT removed (swept at next start)'}` : ''
          return h.store.noteUse(project.projectId, names, caller, `exec run=${runId} exit=${result.exitCode ?? result.signal ?? '?'} ${result.durationMs}ms${fileNote}`, use.auth)
        }, run)
    } catch {
      await h.store.deny(project.projectId, names, caller, 'exec not started', use.auth)
      return void res.status(503).json({ error: 'exec could not be tracked; no command started', runId })
    }
    // A short response avoids an HTTP/proxy timeout owning the command's lifetime.
    await execRuns.wait(runId, 1000)
    const status = execRuns.get(runId, project.projectId, caller.paneId!)!
    // Put identity/status before potentially large output; retain the old flat
    // output fields for short-command callers without duplicating their bytes.
    const { result, ...view } = status
    res.json({ ...view, ...result })
  })

  app.post('/api/secrets/env-file', auth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (!validSecretName(body.name)) return void res.status(400).json({ error: 'name required' })
    const key = body.key === undefined ? body.name : body.key
    if (!validSecretName(key)) return void res.status(400).json({ error: 'key must look like an env var' })
    const ctx = agentInProject(req as Request, body.projectId)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const { caller, project } = ctx
    if (!project.projectPath) return void res.status(400).json({ error: 'the project has no folder' })
    const use = await h.store.checkUse(project.projectId, [body.name], 'env-file', caller)
    if (!use.ok) return refuseUse(res, use, ctx, 'env-file')
    const file = use.records[0].envFile ?? '.env'
    let r: Awaited<ReturnType<typeof writeEnv>>
    try { r = await writeEnv({ projectPath: project.projectPath, file, key, value: use.values[body.name] }) } catch (err) {
      await h.store.deny(project.projectId, [body.name], caller, 'env-file write failed', use.auth)
      throw err
    }
    if (!r.ok) {
      await h.store.deny(project.projectId, [body.name], caller, `env-file refused: ${r.error}`, use.auth)
      return void res.status(r.status).json({ error: r.error })
    }
    await h.store.noteUse(project.projectId, [body.name], caller, `env-file ${r.action} ${r.key} in ${r.file}`, use.auth)
    res.json(r)
  })

  app.post('/api/secrets/railway', auth, async (req, res) => {
    if (!FEATURES.founderTools) return void res.status(403).json({ error: RAILWAY_REFUSED })
    const body = (req.body ?? {}) as Record<string, unknown>
    if (!validSecretName(body.name)) return void res.status(400).json({ error: 'name required' })
    const key = body.key === undefined ? body.name : body.key
    if (!validSecretName(key)) return void res.status(400).json({ error: 'key must look like an env var' })
    const ctx = agentInProject(req as Request, body.projectId)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const { caller, project } = ctx
    if (!project.projectPath) return void res.status(400).json({ error: 'the project has no folder (the Railway CLI runs in the linked project folder)' })
    const use = await h.store.checkUse(project.projectId, [body.name], 'railway', caller)
    if (!use.ok) return refuseUse(res, use, ctx, 'railway')
    const target = use.records[0].railway ?? {}
    let r: Awaited<ReturnType<typeof railway>>
    try { r = await railway({ key, value: use.values[body.name], cwd: project.projectPath, env: h.childEnv(), service: target.service, environment: target.environment, skipDeploys: body.skipDeploys === true }) } catch (err) {
      await h.store.deny(project.projectId, [body.name], caller, 'railway failed to run', use.auth)
      throw err
    }
    await h.store.noteUse(project.projectId, [body.name], caller, `railway ${key}${target.service ? ` service=${target.service}` : ''}${target.environment ? ` env=${target.environment}` : ''} exit=${r.exitCode ?? '-'}`, use.auth)
    res.status(r.ok ? 200 : 502).json(r)
  })

  app.post('/api/secrets/revoke', auth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (!validSecretName(body.name)) return void res.status(400).json({ error: 'name required' })
    const ctx = agentInProject(req as Request, body.projectId)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const { revoked, queued, closedRequests } = await h.store.revoke(ctx.project.projectId, body.name, ctx.caller)
    if (queued) return void res.status(202).json({ ok: true, name: body.name, revoked: false, queued: true, note: 'the secret store is locked; this revoke is queued and is applied once every remaining secret can be decrypted' })
    if (!revoked) return void res.status(404).json({ error: `no secret named ${body.name} in this project` })
    for (const id of closedRequests) h.retireCard?.(id)
    h.afterRevoke?.()
    h.log(`revoke ${body.name} project=${ctx.project.projectId} by=${ctx.caller.agent}`)
    res.json({ ok: true, name: body.name, revoked: true })
  })

  app.post('/api/secrets/rotate', auth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (!validSecretName(body.name)) return void res.status(400).json({ error: 'name required' })
    const ctx = agentInProject(req as Request, body.projectId)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const r = await h.store.rotate(ctx.project.projectId, body.name, { paneId: ctx.caller.paneId, sessionId: ctx.caller.sessionId, agent: ctx.caller.agent, projectName: ctx.project.projectName })
    if (!r.ok) return void res.status(r.status).json({ error: r.error })
    const { surfaced } = h.raiseCard(r.request, { again: r.existing })
    res.json({ ...requestView(r.request), existing: r.existing, surfaced, note: 'The human enters the new value in a masked dialog; the old one works until then.' })
  })

  /**
   * 439 s2 (the founder's go, 18 Oct): a LEAD shares its project's key with other projects, by name; no value is ever
   * seen. The caller is the pane its token names (agentInProject), its project owns the key, and Workspace's own record
   * says it is a lead (host `isLead`; absent means no one can). A worker is refused and told to ask its lead. It takes
   * effect at once, with no card: the human gets an informational toast and a Keys-tab history row with Undo.
   */
  app.post('/api/secrets/share', auth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (!validSecretName(body.name)) return void res.status(400).json({ error: 'name required' })
    const raw = body.toProjects
    if (!Array.isArray(raw) || !raw.length || raw.length > AGENT_SHARE_MAX_PROJECTS || !raw.every((p) => typeof p === 'string' && !!p.trim() && p.length <= 200)) {
      return void res.status(400).json({ error: `toProjects: 1 to ${AGENT_SHARE_MAX_PROJECTS} project names (or ids)` })
    }
    const ctx = agentInProject(req as Request, body.projectId)
    if (!ctx.ok) return void res.status(ctx.status).json({ error: ctx.error })
    const name = body.name
    const caller = { paneId: ctx.caller.paneId, agent: ctx.caller.agent }
    if (!ctx.caller.paneId || !h.isLead?.(ctx.caller.paneId)) {
      const lead = ctx.caller.paneId ? h.leadNameOf?.(ctx.caller.paneId) : null
      await h.store.deny(ctx.project.projectId, [name], caller, 'share: refused, the caller is not a lead')
      return void res.status(403).json({ error: `only a lead can share a key with other projects: ask your lead${lead ? ` (${lead})` : ''} to share ${name}` })
    }
    const names: Record<string, string> = { [ctx.project.projectId]: ctx.project.projectName }
    const ids: string[] = []
    const unknown: string[] = []
    for (const p of raw as string[]) {
      const found = h.findProject?.(p.trim())
      if (found) { ids.push(found.projectId); names[found.projectId] = found.projectName } else unknown.push(p.trim())
    }
    if (unknown.length) return void res.status(400).json({ error: `no project named ${unknown.join(', ')}` })
    const r = await h.store.agentShare({ projectId: ctx.project.projectId, name, toProjects: ids, agent: ctx.caller.agent, paneId: ctx.caller.paneId, sessionId: ctx.caller.sessionId, projectNames: names })
    if (!r.ok) {
      if (r.status !== 503) await h.store.deny(ctx.project.projectId, [name], caller, `share: ${r.error}`)
      return void res.status(r.status).json({ error: r.error })
    }
    h.sharedNotice?.(r.record, names)
    h.log(`share ${r.record.id} ${name} project=${ctx.project.projectId} by=${ctx.caller.agent} to=${r.record.toProjects.join(',')}${r.record.promoted ? ' (made shared)' : ''}`)
    res.json({
      ok: true, name, sharedWith: r.record.toProjects.map((p) => names[p] ?? p),
      note: 'Shared at once: agents in those projects can use it by name now, with no card. The human was told and can undo it; every use is logged per project.',
    })
  })
}
