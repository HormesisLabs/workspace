#!/usr/bin/env node
/**
 * HormesisWorkspace MCP server.
 *
 * Spawned by Claude Code (per ~/.claude.json mcpServers registration) and
 * gives the agent project-aware control of the workspace. All state lives
 * in the Electron app — this server is a thin protocol bridge that proxies
 * tool calls to the app's local HTTP API on 127.0.0.1:7020.
 *
 * Why HTTP (and not direct SQLite): the workspace uses better-sqlite3, a
 * native module compiled against Electron's Node version. Plain Node (which
 * Claude Code uses to run this MCP server) has a different ABI, so direct
 * binding doesn't work cross-process. HTTP keeps the MCP server zero-deps
 * native-wise and leaves the Electron main process as the single source of
 * truth — every mutation triggers a renderer refresh.
 *
 * Subscription-only: invoked by Claude Code, which auths via the user's CLI
 * session. No API key handling here.
 *
 * Project awareness: every project-scoped tool can take an explicit
 * `projectId`, or default to "current" — resolved from this process's cwd
 * (which Claude inherits from the terminal it was spawned in).
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { submitSecretExec, secretExecStatus } from './secrets-exec'
import { execFileSync } from 'child_process'
import { readFileSync } from 'fs'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { SERVER_INSTRUCTIONS } from './instructions'
import { supervisorWait } from './supervisor-wait'
import { resolveApiRoute } from './route'
import { effectiveFeatures, featureOfTool, toolsOfDisabledFeatures } from './tool-features'
import { spawnArgs } from './spawn-args'
import { archiveArgs } from './archive-args'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'


/** The primary's key file, the last resort after the pane route and the
 *  installed HORMESIS_API_KEY (route.ts). Read from the workspace's
 *  userData/api-key file directly.
 *  Falls back to '' so reads still work for users who haven't run the
 *  install yet — they'll just hit 401 on write calls and get a clear
 *  error pointing them at the settings panel.
 */
function loadDefaultApiKey(): string {
  try {
    // Replicate Electron's app.getPath('userData') for hormesis-workspace.
    // macOS: ~/Library/Application Support/hormesis-workspace
    // Linux: ~/.config/hormesis-workspace
    // Windows: %APPDATA%/hormesis-workspace
    // (process.platform string drives the choice; not a perfect mirror of
    //  Electron's path logic but accurate for default user setups.)
    const { homedir, platform } = require('os')
    const { join } = require('path')
    const { readFileSync, existsSync } = require('fs')
    let dir: string
    if (platform() === 'darwin') {
      dir = join(homedir(), 'Library', 'Application Support', 'hormesis-workspace')
    } else if (platform() === 'win32') {
      dir = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'hormesis-workspace')
    } else {
      dir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'hormesis-workspace')
    }
    const keyPath = join(dir, 'api-key')
    if (existsSync(keyPath)) return readFileSync(keyPath, 'utf8').trim()
  } catch {
    /* fall through to '' */
  }
  return ''
}

function readKeyFile(path: string): string | null {
  try {
    const { readFileSync } = require('fs')
    return String(readFileSync(path, 'utf8')).trim() || null
  } catch {
    return null
  }
}

// The pane route wins over the installed entry (route.ts).
// SEC-H2: a destination off this machine is refused before any key is read (API_REFUSED), and nothing is sent.
const { base: API_BASE, key: API_KEY, refused: API_REFUSED } = resolveApiRoute(process.env, readKeyFile, loadDefaultApiKey)

/** This process's ancestor pids, nearest first. Codex starts MCP servers with a
 *  scrubbed environment, so HORMESIS_PANE_ID is often missing; the workspace
 *  matches these against its PTY processes to know which pane is calling. */
const ANCESTOR_PIDS: string = (() => {
  if (process.env.HORMESIS_PANE_ID) return ''
  const out: number[] = []
  let pid = process.ppid
  try {
    for (let i = 0; i < 24 && pid > 1; i++) {
      out.push(pid)
      pid = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000 }).trim())
    }
  } catch {
    /* partial chain is still useful */
  }
  return out.join(',')
})()

/** 439 s1 r3/r4: the pane's proof of identity for secrets. Main keeps the token out of every process environment: only
 *  the agent CLI's own env (its launch line, inherited here) names the 0600 file that holds it (HORMESIS_PANE_TOKEN_FILE);
 *  the pane's shell has none. Read per call, so a token retired with its PTY (the file is removed) is simply absent:
 *  secrets then refuse the call as coming from no pane. */
function paneTokenHeader(): Record<string, string> {
  const file = process.env.HORMESIS_PANE_TOKEN_FILE
  if (!file) return {}
  try {
    const token = readFileSync(file, 'utf8').trim()
    return token ? { 'x-hormesis-pane-token': token } : {}
  } catch {
    return {}
  }
}

async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  if (API_REFUSED) throw new Error(API_REFUSED)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    // Stamp the caller cwd on every request so server-side endpoints can
    // resolve "the project this agent is in" without the agent having to
    // call workspace.getCurrentProject first. /api/preview uses it to
    // pick the right project when projectId is omitted — without this,
    // an agent in project Acme calling openPreview lands the pane in global
    // tabs because the HTTP request has no other context. process.cwd()
    // is the MCP server's cwd, which is the spawning claude pane's cwd
    // (claude inherits it, MCP child inherits from claude).
    'x-hormesis-source-cwd': process.cwd(),
    // The spawning pane's PTY session id (set as HORMESIS_PANE_ID in the pane
    // env, inherited PTY→shell→claude→here). Lets the server open agent-driven
    // views in the AGENT'S tab rather than the user's active tab. Absent when
    // the MCP server runs outside a workspace pane — endpoints fall back to cwd.
    ...(process.env.HORMESIS_PANE_ID
      ? { 'x-hormesis-source-pane': process.env.HORMESIS_PANE_ID }
      : ANCESTOR_PIDS ? { 'x-hormesis-source-pids': ANCESTOR_PIDS } : {}),
    // 439 s1 r2/r3: the pane's proof of identity (minted per PTY in main, read from its file). Secrets calls are
    // attributed by this alone; the pane header above is a hint for views, never an authority.
    ...paneTokenHeader(),
    ...(init?.headers as Record<string, string> | undefined ?? {}),
  }
  if (API_KEY) headers['authorization'] = `Bearer ${API_KEY}`
  // SEC-H2: never follow a redirect: it would carry the key, the pane proof, the cwd and the payload elsewhere.
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers, redirect: 'manual' })
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    throw new Error(`Workspace API answered ${path} with a redirect (HTTP ${res.status}); refused: a request carrying the key never follows one.`)
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status} ${res.statusText}: ${text || path}`)
  }
  return (await res.json()) as T
}

interface ProjectResponse {
  project: { id: string; name: string; projectPath: string | null; taskCounts: { todo: number; in_progress: number; done: number; total: number } } | null
}

async function resolveProjectId(explicitId?: string): Promise<string | null> {
  if (explicitId) return explicitId
  const r = await api<ProjectResponse>(`/api/projects/current?cwd=${encodeURIComponent(process.cwd())}`)
  return r.project?.id ?? null
}

// ── Tool definitions ────────────────────────────────────────────────────

/** 359: a judge card's pick option bound to its own picture. */
const PICK_OPTION_SCHEMA = {
  type: 'object',
  properties: {
    label: { type: 'string', description: 'What the option IS, short ("Two columns"), never "Option A".' },
    artifact: { description: 'Its picture: the index (from 0) of an image in artifacts, or an inline {kind:"image", path}; null = no picture on purpose.', anyOf: [{ type: 'integer', minimum: 0 }, { type: 'object', properties: { kind: { type: 'string', enum: ['image'] }, path: { type: 'string' }, label: { type: 'string' } }, required: ['path'] }, { type: 'null' }] },
    note: { type: 'string', description: 'One short line under its picture (≤200 chars).' },
    recommended: { type: 'boolean', description: 'Your recommendation (at most one option); ↵ takes it.' },
  },
  required: ['label'],
}

const tools = [
  {
    name: 'workspace.getCurrentProject',
    description:
      'Identify which workspace project the agent is operating in, based on its cwd. Returns project id, name, path, and task counts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.listProjects',
    description: 'List every active workspace project (id, name, path).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.findProject',
    description: 'Find a workspace project by name (case-insensitive substring).',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Search term' } },
      required: ['query'],
    },
  },
  {
    name: 'workspace.tasks.list',
    description:
      'List tasks for a project. If projectId is omitted, defaults to the project whose path matches this process\'s cwd.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional — domain id; defaults to current project' },
        column: { type: 'string', description: 'Optional filter: todo | in_progress | done' },
        executor: { type: 'string', enum: ['human', 'agent', 'either'], description: 'Optional lane filter.' },
      },
    },
  },
  {
    name: 'workspace.tasks.add',
    description: 'Create a new task in a project. Defaults to "todo" column. Set executor to put it in the human or coding lane.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        column: { type: 'string', description: 'todo | in_progress | done — default todo' },
        priority: { type: 'number', description: 'Optional (higher = more urgent)' },
        description: { type: 'string', description: 'Optional longer body' },
        executor: {
          type: 'string',
          enum: ['human', 'agent', 'either'],
          description: "Execution lane. 'human' = only a person can do it (product-owner work); 'agent' = codeable; 'either' (default). To flag a human blocker, prefer workspace.tasks.escalate (it also pings the user).",
        },
        projectId: {
          type: 'string',
          description:
            "Optional. Defaults to the project of the pane you are running in — you do NOT need to look it up. Only pass this to file into a DIFFERENT project.",
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'workspace.tasks.escalate',
    description:
      "Hand something to the HUMAN. Raises a sticky Needs-you item: a row in Home › Needs you plus a notification that stays in the bell until they open, answer or clear it — it closes when they act on it (clicks it, or types in your pane), never on its own. Returns `id`, the item they see (pass the same `incidentId` on a retry to keep ONE item). From a WORKER pane with an owner (the lead that briefed or spawned it), it goes to that owner FIRST: the result says `surfaced: 'owner'` and `heldBy`; `surfaced: 'suppressed'` (with `rule` and `note`) means it did NOT reach the human, e.g. no `need` was declared: fix what the note says and escalate again; `'board'`, `'digest'` or `'muted'` means the human's attention policy put it there; the owner answers into your pane or hands it to the human, and it reaches them anyway if the owner has not answered in time (`note` says how long). Asks only the human can act on go straight to them with no owner hold: secrets or credentials, payments or money, legal or account matters, real-world actions, sign-off on publishing, and customer or brand calls (the title and description are both read). `task` is the human-lane task id only while the tasks feature is on; otherwise null (no task row is created). Call this when you're blocked on something genuinely impossible for an agent: a product/business DECISION, a SECRET or credential you can't access, a real-world or relational action (record a demo, call a customer, sign a contract, click a button only they can), or sign-off/approval. Do NOT use it for work that's merely hard or long — that's a normal task. Be specific in the title so the human knows exactly what's needed.",
    inputSchema: {
      type: 'object',
      properties: {
        thread: { type: 'string', description: 'Project Pulse, when your build lists workspace.threads.update: the thread this belongs to (a slug from that tool). The ask shows on that thread, which reads Waiting on you until it is answered.' },
        title: { type: 'string', description: 'The specific action the human must take.' },
        description: { type: 'string', description: 'Optional context: why it’s blocked on them, links, options.' },
        projectId: { type: 'string', description: 'Optional — defaults to the project matching the caller cwd.' },
        incidentId: { type: 'string', description: 'Optional. Your own id for this ask; the same id on a retry updates the one item instead of raising another.' },
        supersedes: { type: 'array', items: { type: 'string' }, description: 'Optional. Ids (`id` / `incidentId`) of EARLIER open asks this one replaces, e.g. the item a scheduled report carried over from its last run. Each closes with a journal line, only if it was raised by you or by the same graph node in an earlier run; the result lists `superseded` with the outcome per id. An earlier ask you do not name stays open: a new ask never closes an old one by itself.' },
        need: { type: 'string', enum: ['decision', 'secret', 'payment', 'legal', 'real-world', 'publish', 'review'], description: "What only the human can give: a product/business DECISION, a SECRET or credential, a PAYMENT, a LEGAL or account matter, a REAL-WORLD action, sign-off to PUBLISH, or a REVIEW of something you made. Declare it: an escalate with a need is an ask in their Needs you; one without a need becomes an ask only if its title or description asks them something, otherwise it is a quiet status line. Status, progress, delivery problems and 'X is late' are never asks: don't escalate them." },
      },
      required: ['title'],
    },
  },
  {
    name: 'workspace.viewers.list',
    description: 'The viewer catalog for this project: built-ins (document, media, table, live, judge, release-notes, review-verdict, daily-report, queue, status) plus viewers registered per project (.hormesis/viewers/<id>/) or globally. CHECK THIS BEFORE registering a new viewer — reuse one that fits.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string', description: 'Optional — defaults to the calling pane\'s project.' } } },
  },
  {
    name: 'workspace.viewers.register',
    description: 'Register a reusable viewer (plugin): an html or md template with {{field}} placeholders filled from a surface\'s `data`, stored in <project>/.hormesis/viewers/<id>/ (or globally). HTML renders in a sandboxed frame (no network, no Node). Only when no built-in or existing viewer fits.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'kebab-case, e.g. "release-notes-v2".' },
        title: { type: 'string' },
        kind: { type: 'string', enum: ['document', 'live', 'table', 'media', 'interactive'] },
        format: { type: 'string', enum: ['html', 'md'] },
        template: { type: 'string', description: 'The template source. {{a.b}} reads data.a.b.' },
        css: { type: 'string', description: 'Optional stylesheet (html templates).' },
        description: { type: 'string' },
        schema: { type: 'object', description: 'Optional JSON schema for `data` (informational).' },
        scope: { type: 'string', enum: ['project', 'global'], description: 'Default project.' },
        projectId: { type: 'string' },
      },
      required: ['id', 'title', 'kind', 'format', 'template'],
    },
  },
  {
    name: 'workspace.reports.publish',
    description: "Publish a REPORT the human sees at a glance: one headline (a number with its unit, or a short text), a severity, and optionally a one-line note, a small table or a sparkline. Use it for a lead's judgement reports (a release shipped, a weekly summary, a deploy). ROUTINE numbers a script can compute (sales today, signups, a nightly check) belong in a monitor instead (workspace.monitors.validate): Workspace runs it with no agent. ONE stable report per (project, name): every call with the same name UPDATES it. `period` buckets revisions (day | week | month | run | none): the same day updates the day's card in place, the next day starts a new one, and Workspace computes the delta vs the previous bucket and the 7-bucket mean (send absolute values only). Severity: good (a win), info (routine), warn (trending wrong), bad (broken). Whether a card slides in is the HUMAN's rule, not yours: by default only a new bad incident shows an arrival card; good/info/warn stay quietly in Reports and the status-bar highlight. `milestone: true` only ranks a headline higher in the highlight, it never interrupts. Bad news dedupes per `incident` (default: the report name) until a good/info revision resolves it, so re-posting a failure does not re-alert. A report never asks: if you need a decision, file it with workspace.tasks.escalate and pass `decisionPending: true` here so the report doesn't alert twice. Only the agent that first published a report (the same pane, perma agent or graph) may update it. Returns { reportId, revision, bucket, delta: {vsPrev, vsMean7}, arrival: card|reports-only|hidden|held-typing|suppressed-ask|not-eligible, previous }.",
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Stable id, a-z 0-9 . _ - (e.g. "sales.daily", "deploy.prod", "perf.nightly").' },
        title: { type: 'string', description: 'What the card is titled, e.g. "Sales today".' },
        period: { type: 'string', enum: ['day', 'week', 'month', 'run', 'none'], description: 'How revisions bucket. Default none.' },
        periodOf: { type: 'string', description: 'YYYY-MM-DD inside the period this revision is about (a late post for yesterday stays yesterday). Default: now.' },
        runId: { type: 'string', description: 'Required when period is "run".' },
        at: { type: 'string', description: 'ISO time of the measurement. Default now.' },
        severity: { type: 'string', enum: ['good', 'info', 'warn', 'bad'], description: 'Default info.' },
        headline: { type: 'object', description: '{ value: number, unit?: string, better?: "up"|"down" } or { text: string } (≤ 140 chars).', properties: { value: { type: 'number' }, unit: { type: 'string' }, better: { type: 'string', enum: ['up', 'down'] }, text: { type: 'string' } } },
        secondary: { type: 'object', description: 'A second number beside the headline, e.g. { value: 147, unit: "EUR", prefix: "+" } → "+€147".', properties: { value: { type: 'number' }, unit: { type: 'string' }, prefix: { type: 'string' } } },
        line: { type: 'string', description: 'One line of context (≤ 280 chars).' },
        table: { type: 'array', description: 'Up to 8 rows of [label, value].', items: { type: 'array' } },
        series: { type: 'array', description: 'Optional sparkline values, oldest first (≤ 60). Default: the headline history.', items: { type: 'number' } },
        incident: { type: 'string', description: 'bad/warn: the incident this belongs to (dedupes alerts until resolved).' },
        milestone: { type: 'boolean' },
        decisionPending: { type: 'boolean', description: 'You already escalated a decision about this: never show an arrival card for it.' },
        projectId: { type: 'string', description: 'Defaults to your pane\'s project.' },
      },
      required: ['name', 'title', 'headline'],
    },
  },
  {
    name: 'workspace.monitors.validate',
    description: "Preview a MONITOR before it is scheduled. A monitor is a project script Workspace runs on a schedule with NO agent in the loop (use it for routine numbers: sales, signups, a nightly check — not workspace.reports.publish). Files: `.hormesis/monitors/<name>.json` (manifest: script, bundle (project files it uses), external (CLIs/services outside the project), schedule {every:'15m'} | {cron:'0 9 * * *', catchUp:'once'}, tz, timeoutSec ≤ 300, env NAMES (login environment), secrets: ['NAME'] (vault secrets, ≤ 10; see workspace.monitors.submit), period, events [{id, kind:'new', title:'{lei} lei · {product}', detail}], conditions [{id, entity, recheck}], fail {to:'lead', needsYouAfterMin:20, ackLeaseMin:120}, optional onFailure {ownerPaneId, runbook, model?}, resourceLock) + the script next to it. It runs from a snapshot of the approved bundle, not the project folder. onFailure launches one fresh Claude responder per incident/episode after budget and capacity admission; model defaults to claude-sonnet-5-5 and may be overridden with a CLI model name. ownerPaneId must name an active agent in the same project; runbook is required (up to 8000 characters). Shadow never launches responders. Failed or uncertain launches stay claimed and require inspection, never automatic duplicate spawns. Changing onFailure requires a new bundle approval. The script reads {cursor, pendingEntities, scheduledFor, periodOf} on stdin and prints ONE JSON card: {status OK|WARN|FAIL, periodOf, summary, kpis:[{key,label,value,unit,better}], tables:[{title,columns,rows}], series, anomalies:[...], events:[{rule,id,...fields}], conditions:[{rule,entity,state ok|fail|unknown,note}], nextCursor, complete}. Run the script YOURSELF once, then pass its stdout as `sample`: validate executes nothing; it checks the manifest and bundle (files must live in the project repo), lists the next runs, checks the card and simulates the rules. Returns the card, 'Preview from supplied sample · runtime unverified', what the rules would do, and what is not pinned.",
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The manifest file stem.' }, sample: { description: 'The JSON your own run of the script printed (object or string).' }, projectId: { type: 'string' } }, required: ['name', 'sample'] },
  },
  {
    name: 'workspace.monitors.submit',
    description: 'Ask the human to approve a monitor: posts the approval card with every line of the bundle, the authority it runs with (it runs as the user), what is not pinned, the schedule, the rules and your last validated preview for this exact bundle. Once approved Workspace schedules it; the first complete run sets the baseline (no arrivals). Any later change to the manifest, script or a bundle file stops it and asks again. Vault secrets (manifest `secrets`): typed secrets of this project, or shared keys allowed for it; each run gets them in its environment through the same grant check as workspace.secrets.exec, and their values are hidden in the card and the error output. The card names each one, and adding one asks the human again. A secret that is missing, scoped to one agent, or a file fails the run with its name and the fix; nothing runs.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, projectId: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'workspace.monitors.list',
    description: "List a project's monitors (or every project's): validity, schedule, approval (none|pending|approved|rejected|changed), paused, last run, next run, open incidents, what is not pinned, and opted-in responder states (waiting|claimed|started|failed with pane/error when known). Claimed or failed means inspect the existing attempt; Workspace never blindly respawns it. Read-only.",
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' } } },
  },
  {
    name: 'workspace.monitors.runNow',
    description: 'Queue one run of an APPROVED monitor now (e.g. after you fixed what made it fail). It goes through the same queue as scheduled runs: at most 2 monitors at once, never stacked on a running one.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, projectId: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'workspace.monitors.ack',
    description: "Take ownership of a monitor FAIL Workspace sent you as the project's lead: pass the `incident` and `episode` from the message. It means 'I'm on it', not 'fixed': it holds Needs you off for the monitor's ack lease (default 2 h); the incident closes only when the monitor confirms recovery, and if the lease ends unresolved Needs you is raised. Only the lead it was sent to (or the human) can ack.",
    inputSchema: { type: 'object', properties: { incident: { type: 'string' }, episode: { type: 'number' }, name: { type: 'string', description: 'The monitor (optional; read from the incident).' }, projectId: { type: 'string' } }, required: ['incident', 'episode'] },
  },
  {
    name: 'workspace.reports.list',
    description: 'List reports (summaries: the latest buckets and their newest revision) for a project, or every project. Read-only.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' } } },
  },
  {
    name: 'workspace.surfaces.publish',
    description: "Expose something for the human to open from YOUR agent card: a document (md/html file), a screenshot or before/after pair, a table, or a live view bound to `data`. It shows as a view-card icon on your card in Home; the human opens it in a pop-out, pins it, or opens it in a pane. Files must live inside your project folder / cwd / repo (no credential paths); they are snapshotted and never leave the machine. Same `key` again (without a key: the same title or the same file) = a new version that replaces the earlier one (history kept). An HTML page's local images (relative or absolute paths inside your project) are snapshotted with it; the reply's `imageWarnings` names any it could not take. Role contract: integrator → `release-notes` on every delivery; reviewer → `review-verdict`; monitor → `daily-report` + a live `queue`; lead → a live `status`.",
    inputSchema: {
      type: 'object',
      properties: {
        viewer: { type: 'string', description: 'A viewer id from workspace.viewers.list, e.g. "release-notes", "document", "media", "table", "live".' },
        title: { type: 'string' },
        file: { type: 'string', description: 'Absolute path of a .md / .html / image file.' },
        pair: { type: 'object', properties: { before: { type: 'string' }, after: { type: 'string' } }, description: 'Before/after images (media viewer).' },
        data: { description: 'JSON for table ({columns, rows}), live views, or a template viewer; also `data.markdown` / `data.html` for the document viewer.' },
        live: { type: 'boolean', description: 'You will keep it current with workspace.surfaces.update.' },
        primary: { type: 'boolean', description: 'Pin as the card\'s primary ("Show latest …").' },
        key: { type: 'string', description: 'Stable key, e.g. "release-notes" — republishing replaces the earlier version.' },
        supersedes: { type: 'string', description: 'Explicit surfaceId this replaces.' },
        projectId: { type: 'string' },
      },
      required: ['viewer', 'title'],
    },
  },
  {
    name: 'workspace.surfaces.update',
    description: 'Replace a surface\'s data (and/or file) in place — live views, progress, a refreshed report. The previous content stays in its history. Leads: `{ key: "status", note }` (no surfaceId) sets the free note on your generated status board, and `{ key: "status", train: { release?, installable?, nextBuildAt?, gate?: idle|running|green|red, dmg?: idle|building|ready|failed } }` sets the release facts in its header line and train strip (merged over the last ones); its rows come from the lane store and cannot be edited.',
    inputSchema: { type: 'object', properties: { surfaceId: { type: 'string' }, key: { type: 'string', description: 'One of YOUR surfaces by key, instead of surfaceId (e.g. "status").' }, note: { type: 'string', description: 'Status board only: your free-text note (≤ 2 k chars).' }, train: { type: 'object', description: 'Status board only: release facts for the header (release, installable, nextBuildAt, gate, dmg).' }, data: {}, file: { type: 'string' }, pair: { type: 'object' }, title: { type: 'string' }, projectId: { type: 'string', description: 'Must be the surface\'s own project (defaults to the calling pane / cwd).' } }, required: ['surfaceId'] },
  },
  {
    name: 'workspace.surfaces.list',
    description: 'List surfaces: yours (paneId "self", the default), an agent\'s (paneId), a project\'s (projectId "current" or an id) or a run\'s. `all: true` includes superseded versions.',
    inputSchema: { type: 'object', properties: { paneId: { type: 'string' }, projectId: { type: 'string' }, runId: { type: 'string' }, viewer: { type: 'string' }, key: { type: 'string' }, all: { type: 'boolean' } } },
  },
  {
    name: 'workspace.surfaces.open',
    description: 'Open a surface\'s pop-out for the human now (the card icon does the same). size "large" opens it in full view: a centred overlay with only that surface, for presenting a report or proposal. Do not repeatedly steal focus.',
    inputSchema: { type: 'object', properties: { surfaceId: { type: 'string' }, size: { type: 'string', enum: ['default', 'large'], description: '"large" = full view (centred overlay). Default: the usual pop-out.' } }, required: ['surfaceId'] },
  },
  {
    name: 'workspace.judge.request',
    description:
      "Bring a TASTE decision to the human: a judge card with artifacts (screenshots, before/after pairs, videos, files, markdown, local URLs), a question and choices. Tests and code review can't judge taste; only the human can. REQUIRED before deploying any visual or UX change: post the card, then workspace.judge.await it. The card appears in Needs-you with a thumbnail; the decision comes back as a `[judge] card=… decision=…` line through your pane's draft-safe inbox (typed only into an untouched composer; otherwise a Claude agent receives it as hook context at its next tool call, a Codex agent when the human clicks the pane's inbox chip) — verify it with workspace.judge.get, then workspace.judge.ack. Artifacts must live inside your project folder, cwd or repo (never credential paths: .env, keys, ~/.ssh, ~/.claude…); they are snapshotted into the workspace and never leave the machine — no customer PII in view. Same `key` again = v(n+1) that supersedes every earlier version (an old approval no longer passes a gate). Provenance (agent, project, run/node, git branch/HEAD/dirty) is recorded automatically. OPTIONS WITH PICTURES: bind one picture to each option, choices.pick [{label, artifact}]; the label says what the option IS, never Option A; at most 4; mark your recommendation (recommended: true). With 2+ options and 2+ images, unbound options are refused (see choices).",
    inputSchema: {
      type: 'object',
      properties: {
        thread: { type: 'string', description: 'Project Pulse, when your build lists workspace.threads.update: the thread this belongs to (a slug from that tool). The card shows on that thread, which reads Waiting on you until it is answered.' },
        title: { type: 'string', description: 'Short name of the change, e.g. "Export quick menu redesign".' },
        lane: { type: 'string', description: 'Lane id this gate belongs to (optional: inferred when you own or review exactly one open lane). The decision is recorded on the lane and its lead gets the outcome line.' },
        question: { type: 'string', description: 'The one question the human answers, e.g. "Approve the new export menu?" Defaults to the title.' },
        artifacts: {
          type: 'array',
          description: 'What to look at, in order. Each item: {kind:"image", path} | {kind:"pair", before, after, label?} (two images: slider; otherwise side by side, each side a document .md/.markdown/.txt or an image, with beforeLabel?/afterLabel?, and beforeChoice?/afterChoice? naming the choice that takes that side — a side labelled like a pick option links by itself) | {kind:"video", path, poster?, label?} (mp4/mov/m4v/webm, ≤200 MB: plays on the card with sound, never autoplays; poster = an image shown before it plays and as the thumbnail; a pair of two videos plays side by side with one play/pause) | {kind:"file", path} (a video file plays like kind:"video") | {kind:"markdown", path} | {kind:"markdown", text} (inline, ≤16k chars) | {kind:"url", url} (localhost/127.0.0.1/file: only). Absolute paths. Max 12.',
          items: { type: 'object' },
        },
        choices: {
          description: 'REQUIRED (a card exists only when a choice is required; a request without choices is refused — a notice is not a card). Which decisions are offered, e.g. {approve:true, reject:true}. A choice between options: pick:[{label:"Two columns", artifact:0, note?:"…"}, {label:"Dense grid", artifact:1, recommended:true}] — each option is a tile showing ITS picture with the label printed on it and its own pick button; `artifact` is the index (from 0) of an image in `artifacts`, or an inline {kind:"image", path}; artifact:null = this option has no picture on purpose; an image labelled exactly like an option binds by itself; images no option takes show as Context. With 2+ options and 2+ images every option must name its picture, or the card is refused. At most 4 options with pictures; recommended:true (or defaultPick) marks the one ↵ takes. Plain labels still work where there are no pictures to tell apart: pick:["Ship","Hold"] (the decision comes back as pick "Ship"). Also accepted: pick:{options:["A","B"]}, the array form ["approve", {pick:["A","B"]}], and the shorthand ["A","B"]. The object form with pick offers only the picks unless you also set approve:true / reject:true; without pick it offers Approve/Reject unless you set them false. The array forms offer only what they list.',
          anyOf: [
            {
              type: 'object',
              properties: {
                approve: { type: 'boolean' },
                reject: { type: 'boolean' },
                pick: { anyOf: [{ type: 'array', items: { anyOf: [{ type: 'string' }, PICK_OPTION_SCHEMA] } }, { type: 'object', properties: { options: { type: 'array', items: { anyOf: [{ type: 'string' }, PICK_OPTION_SCHEMA] } } }, required: ['options'] }] },
                defaultPick: { type: 'string', description: 'The recommended option (the one ↵ takes); the same as recommended:true on that option.' },
              },
            },
            { type: 'array', items: { anyOf: [{ type: 'string' }, PICK_OPTION_SCHEMA, { type: 'object', properties: { pick: {} }, required: ['pick'] }] } },
          ],
        },
        commentRequired: { type: 'boolean', description: 'Reject needs a comment (default false; a comment box is always offered).' },
        key: { type: 'string', description: 'Stable key for this decision, e.g. "export-menu". Posting again with the same key supersedes the open card and bumps the version.' },
        supersedes: { type: 'string', description: 'Explicit cardId this post replaces (alternative to key).' },
        expiresAt: { type: 'string', description: 'ISO time after which an undecided card expires and you are told.' },
        blocking: { type: 'boolean', description: 'Mark that your work cannot proceed without the answer (shown on the card).' },
        projectId: { type: 'string', description: 'Optional — defaults to the project of the calling pane / cwd.' },
      },
      required: ['title', 'artifacts', 'choices'],
    },
  },
  {
    name: 'workspace.judge.get',
    description: 'Read a judge card: status (approved | rejected | answered | pending | superseded | expired; answered = the human replied in text only, never an approval), decision, comment, version, provenance.',
    inputSchema: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] },
  },
  {
    name: 'workspace.judge.await',
    description: 'Wait for the human to decide a judge card. Returns as soon as the card leaves `pending` (decided, superseded or expired), or after timeoutSec (max 240) with status `pending` — call again to keep waiting. If your MCP client\'s own tool timeout is shorter, use a smaller timeoutSec and loop. Use this as the gate before deploying a visual change: only status `approved` passes; `answered` means the human replied in text only (decision.comment): read it and act on it, it is not an approval.',
    inputSchema: { type: 'object', properties: { cardId: { type: 'string' }, timeoutSec: { type: 'number', description: 'Default 120, max 240.' } }, required: ['cardId'] },
  },
  {
    name: 'workspace.judge.ack',
    description: 'Acknowledge that you received a judge decision (call after reading a `[judge]` line or a judge.await result). Closes the reply loop so the card no longer shows as undelivered.',
    inputSchema: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] },
  },
  {
    name: 'workspace.judge.withdraw',
    description:
      "Retract an open judge card you posted — yours, or one a pane you lead posted; another agent's card is refused (403). It expires now, with your reason in its audit; anyone awaiting it is released. Use it when the decision is no longer needed — the change shipped another way, the question answered itself, or the card should have been a notice (a card only when a choice is required).",
    inputSchema: { type: 'object', properties: { cardId: { type: 'string' }, reason: { type: 'string', description: 'One line: why it is withdrawn.' } }, required: ['cardId'] },
  },
  {
    name: 'workspace.judge.open',
    description: 'Put the pending judge cards in front of the human NOW: brings Workspace forward and opens the decision deck (one card → that card; several → a deck with ←/→, Enter approves). Use it when the human is around and a decision is blocking you; pass cardId to start on your card, and size "large" to open it in full view (a two-document pair side by side, for presenting a decision). Returns how many cards are pending. It does not decide anything — keep awaiting with workspace.judge.await.',
    inputSchema: { type: 'object', properties: { cardId: { type: 'string', description: 'Start the deck on this card.' }, projectId: { type: 'string', description: "Only this project's cards ('current' = the calling pane's project). Default: all pending." }, size: { type: 'string', enum: ['default', 'large'], description: '"large" = full view (centred, wide). Default: the usual card.' } } },
  },
  {
    name: 'workspace.judge.list',
    description: 'List judge cards for a project (default: the calling pane\'s project) — the Decisions history. Filter by state (comma-separated) or key.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, state: { type: 'string', description: 'pending | approved | rejected | picked | answered | superseded | expired, comma-separated. answered = the human replied in text only (decision.choice "answer", the text in decision.comment).' }, key: { type: 'string' } } },
  },
  {
    name: 'workspace.tasks.move',
    description: 'Move a task to a different kanban column (todo | in_progress | done).',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' }, column: { type: 'string' } },
      required: ['taskId', 'column'],
    },
  },
  {
    name: 'workspace.tasks.complete',
    description: 'Mark a task as done.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
  },
  {
    name: 'workspace.tasks.delete',
    description: 'Permanently delete a task.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
  },
  {
    name: 'workspace.tasks.search',
    description: 'Search tasks by title substring. Searches all projects unless projectId is provided.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        projectId: { type: 'string', description: 'Optional — restrict to one project' },
      },
      required: ['query'],
    },
  },
  {
    name: 'workspace.openClaudePane',
    description:
      "Spawn a new agent pane in the workspace UI under a chosen project. By default the pane runs `claude` in the project's cwd; pass `agent:'codex'` for a Codex pane instead. Either way it is an interactive session the user can take over. When the agent you are spawning has a clear ROLE, pass `group` with the matching preset name (Lead/Frontend/Backend/Testing/Infra/Research/Marketing/Design/Docs/Ops) so the sidebar files it under a themed heading — optional, but it keeps a busy project's fleet legible. Defaults to the current project (resolved from the calling agent's cwd). Fleet, only where the fleet feature is on: by DEFAULT the new pane is auto-linked as a worker of YOU (the calling agent becomes its chief), so the user can tile you + your spawned panes side by side via the 'Tile fleet' action — no args needed. Override with `asChief:true` (start a brand-new fleet headed by the new pane, returns `fleetId`) or `chiefPaneId:<paneId>` (link under a different chief). Fleet linking needs the fleet feature flag; when it is off, `asChief`/`chiefPaneId` are REFUSED with an explicit error (nothing is spawned) rather than silently returning a null fleet. LEADS: pass `lead:true` (or `lead:'PROD Lead'` for a custom role label) to spawn a lead — the tab is filed under the Lead group and the identity gets a user-sourced Lead role, which is exactly what Home's Leadership tile keys on; `lead` wins over `group`. To make an EXISTING pane a lead, use workspace.agents.promoteLead. LIVE-AGENT BUDGET: a spawn is foreground demand, so at a full budget Workspace puts the least valuable idle agent to sleep to make room (every hard keep still honoured). If nothing can sleep, the reply says `queued: true` with `queuedReason` ('live-agent budget full (60 of 60): it starts by itself when a slot frees') and the pane reads `state: queued` in agents.list until a slot frees; it then starts by itself, ahead of queued-input wakes. Pass `brief`: it is typed when the agent starts (`briefParked: true`), and you are told how the start went.",
    inputSchema: {
      type: 'object',
      properties: {
        thread: { type: 'string', description: 'Project Pulse, when your build lists workspace.threads.update: the thread this belongs to (a slug from that tool). The new pane joins it as a helper (its output counts as alive).' },
        priority: { type: 'string', enum: ['urgent', 'normal', 'background'], description: "When the live-agent budget is full, the level this pane waits at for a slot. The human's own clicks go first, then urgent, normal (the default), background; oldest first within a level; every 10 minutes waited raises a pane one level, so nothing starves. urgent needs priorityReason and shows who set it and why on the waiting pane. urgent is for an emergency only (a deadline about to pass, the human waiting on it), with priorityReason: it goes ahead of all normal and background work, may put any idle agent to sleep to free a slot, however briefly idle (never one working, owing work or kept awake), and shows your name and reason on the waiting pane. Not kept across a Workspace restart. To raise an agent that already exists: workspace.agents.priority." },
        priorityReason: { type: 'string', description: "Why (required for urgent), one short line shown on the waiting pane with your name, e.g. 'deadline 14:00Z' or 'the human\'s ask'." },
        lead: {
          description:
            "Spawn this pane as a lead: `true` for the 'Lead' role, or a string role label (e.g. 'PROD Lead'). Files the tab under the Lead group and stamps a user-sourced Lead identity, so it shows under Leadership on Home and as `lead:true` in agents.list. Wins over `group`.",
          anyOf: [{ type: 'boolean' }, { type: 'string' }],
        },
        role: {
          type: 'string',
          description: "Identity role label for a non-lead spawn (e.g. 'Reviewer', 'Backend'). Shown as '<Person> — <role>'. Ignored when `lead` is set. Omit for the neutral 'Agent'.",
        },
        isolate: {
          type: 'boolean',
          description: "true: the new agent works in its OWN git worktree on its own branch (`hw/<name>-<id>`), made from the project's current branch in Workspace's folder, never inside the repository; the reply's `isolation` names the tree and branch, and the agent's first brief says so. A project that cannot have one (not a git repository, no commit yet, a detached HEAD, the disk nearly full, git refusing) gets the shared checkout instead, with the reason in `isolation.why` and in the brief: never silently. false: the shared checkout, recorded. Omit for the default. Use it for code work in a git project: the worker commits on its branch and delivers it with workspace.lanes.deliver({ id, branch, report, docs }); a separate reviewer (never the author) reviews that commit, and the integrator or lead merges it with workspace.lanes.merge({ id }).",
        },
        brief: {
          type: 'string',
          description: "Absolute path of the worker's TASK brief file. For an isolated worker it becomes its automatic lane's brief, and a pane queued at the live-agent budget gets it typed when its agent starts, on any tree (`briefParked: true` in the reply; do not send it again). A pane that starts at once does not: send its first brief yourself with queueInput. A short brief may be the text itself.",
        },
        base: { type: 'string', description: "The branch an isolated worker starts from (local, or remote-tracking like origin/main). Its lane's gate and merge target follow it, and its first brief states the commit. Omitted: the default branch at its freshest (origin's tip when the local branch is behind)." },
        initialPrompt: { type: 'string', description: 'Antigravity only: first prompt queued after a fresh pane starts. Uses the same guarded delivery as queueInput; the spawn response confirms queueing, not submission.' },
        agent: {
          type: 'string',
          enum: ['claude', 'codex', 'antigravity'],
          description:
            "Which CLI agent the pane runs. Default 'claude'. 'antigravity' runs agy when enabled (requires installation and personal sign-in). 'codex' spawns a real Codex pane — restored with `codex resume`, detected by the Codex session sweep — not a Claude-labelled pane with codex typed into it. `kind` or `provider` with 'claude' / 'codex' are read as this; any argument this tool does not take is refused and nothing is spawned.",
        },
        projectId: { type: 'string', description: 'Optional — defaults to current project' },
        cwd: { type: 'string', description: "Optional override; usually inferred from the project's path" },
        title: { type: 'string', description: 'Optional tab title. REUSE FIRST: when it (or role, or the lane folder brief points to) names a lane an asleep or idle builder of the project already worked on, the reply carries `reuse: { paneId, resumeSessionId, why }`: resuming that builder keeps its context warm (the new pane still opens; close it if unneeded).' },
        model: { type: 'string', description: 'Claude CLI model name. Omit to use the role default (leads: opus). For Fable, use claude-fable-5-2. Not combined with custom autoCommand.' },
        account: {
          type: 'string',
          description:
            "Claude subscription account (id or label from workspace.accounts.list) the pane runs on. Omit to inherit YOUR pane's account, or the human's default for new agents. Claude panes only; an unknown account is refused, never substituted.",
        },
        asChief: {
          type: 'boolean',
          description:
            'Mint a new fleet with this pane as the chief. The response includes `fleetId`; pass its chief `paneId` as `chiefPaneId` when spawning workers. Needs the fleet feature flag: when it is off the call fails with an explicit error and spawns nothing — use `lead:true` for a lead pane instead.',
        },
        chiefPaneId: {
          type: 'string',
          description:
            "Spawn this pane as a worker in the chief's fleet (the `paneId` returned when the chief was created). The chief is stamped lazily if it had no fleet yet.",
        },
        group: {
          type: 'string',
          description:
            "Optional sidebar group to file the new tab under — set it WHEN THE SPAWNED AGENT HAS A CLEAR ROLE, matching the role to a preset name so the tab wears its themed glyph: 'Lead' (orchestrator), 'Frontend', 'Backend', 'Testing', 'Infra', 'Research', 'Marketing', 'Design', 'Docs', 'Ops'. Case-insensitive ('frontend' lands in 'Frontend'). Custom names also work; omit entirely for an ungrouped tab — grouping is a convention, never a requirement.",
        },
        resumeSessionId: {
          type: 'string',
          description: 'Resume this exact provider session UUID. Reuses the canonical pane (including archived identity and role) in place. Conflicting or ambiguous same-root writers return an error. title/group/role apply only to fresh panes; use no custom autoCommand with this field. With `account` (Claude), the conversation resumes on that account: an existing pane is moved there first by the switchAccount rule (no card for your own agent to an account with more than 10 % of its week left; otherwise a card for the human, and the pane stays asleep until it ran). Without `account`, your own agent whose account is at its limit resumes on the account with the most room; the reply field `account` says which and why.',
        },
        autoCommand: {
          type: 'string',
          description:
            'Optional shell command typed into the new pane on spawn. Default plain `claude`; `claude --resume <id>` attaches a specific conversation. ⚠️ Do NOT pass a long/complex inline brief like `claude "…many sentences with quotes/$/backticks…"` — it is TYPED into the shell and can truncate mid-string, leaving an unclosed quote that hangs zsh at `dquote>` so claude never starts. To brief a fresh agent: either (a) spawn plain `claude` and then send the prompt with `workspace.agents.queueInput({ sessionId, prompt })` (this call returns the sessionId) — no shell quoting, handles any length, and queueInput waits for claude to finish booting before typing (never delivers into the bare shell); or (b) write the prompt to a temp file and use `claude "$(cat /tmp/brief.txt)"`, keeping the file free of `"`, backticks, `$`, and non-ASCII. Keep any inline prompt short and single-quoted.',
        },
      },
    },
  },
  {
    name: 'workspace.usage.report',
    description: 'Counts-only usage report grouped by pane, lane, project, role, model or UTC day. Defaults to the last 24 hours. Tokens, active minutes, list-price estimates (unknown models excluded), confirmed Claude wake receipts plus separate provider-turn proxies, review cycles and sunk cost; includes a daily status line. Shared/lead attribution and missing weekly budgets remain explicitly unknown. Use since at or before lane creation to refresh the lifetime `tokens` on its lane record.',
    inputSchema: { type: 'object', properties: { by: { type: 'string', enum: ['pane', 'lane', 'project', 'role', 'model', 'day'] }, since: { type: 'string', description: 'ISO timestamp or epoch timestamp' } } },
  },
  {
    name: 'workspace.resources.byProject',
    description:
      "Per-project resource ledger (R1a): what each project, and within it each group and agent, has used over a window — `window`: 'today' (since local midnight, default), '7d', or 'since' with `since` (ISO timestamp or epoch ms, e.g. a release time). Per project: live `panes` and `byState` (working/idle/blocked/…), `terminals` (live PTYs, shells included), `tokens.claude` and `tokens.codex` as {freshIn, cacheWrite, cacheRead, out, turns} (Claude deduplicated by message.id; Codex from rollout totals; freshIn = input not read from the cache), `byAccount` (Claude tokens per account profile), `workingHours` (union of agent turns in the window), `groups[].agents[]` with the same per agent, and `unowned` (conversations no open pane owns, attributed by cwd). Read from the providers' transcripts on disk (undocumented formats; see `notes`), so it is an estimate, not a bill. Use it to budget: which project burns the cache, who is idle, where terminals sit. Read-only; a scan is cached 10 s.",
    inputSchema: {
      type: 'object',
      properties: {
        window: { type: 'string', enum: ['today', '7d', 'since'], description: "Window: 'today' (default), '7d' or 'since' (needs `since`)." },
        since: { type: 'string', description: "Start of the window for window='since': ISO timestamp or epoch ms." },
      },
    },
  },
  {
    name: 'workspace.widgets.create',
    description: "Pin a WIDGET on the map: a small live card docked to your agent card (default), your project, or free. `viewer`: metric (big number + delta + sparkline) | chart | table | live | a registered viewer id. Data comes either from you (`workspace.widgets.update({ id, data })`, e.g. `{ value, delta, unit, series }` for metric) or from a SCRIPT SOURCE: write `.hormesis/widgets/<name>.mjs|py|sh` plus the manifest `.hormesis/widgets/<name>.json` = `{ name, title?, script: '<name>.mjs', intervalSec (≥ 30), env: ['STRIPE_API_KEY'] (NAMES only — never values), output: 'metric' | 'chart' | 'table' | 'json', timeoutSec? (≤ 60), maxOutputKB? (≤ 256) }`, then create with `source: '<name>'`. The script prints ONE JSON object on stdout; it runs with no shell, a minimal env (PATH/HOME/LANG/TZ + the listed names from the human's environment), a timeout and an output cap. Its first run — and any change to the script, env names or output — waits for the human's approval card. `thresholds: [{ field: 'value'|'delta', op: '<'|'>', at, label? }]` raise a notice. You can change or remove only your own widgets; the human can hide any.",
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, anchor: { type: 'object', description: '{ kind: "pane", paneId } | { kind: "project", projectId } | { kind: "free" } (default: your pane)' }, viewer: { type: 'string' }, source: { type: 'string', description: 'Manifest name under .hormesis/widgets/' }, data: { type: 'object' }, thresholds: { type: 'array' } }, required: ['title'] },
  },
  {
    name: 'workspace.widgets.update',
    description: 'Update your own widget: `data` (agent-fed widgets only; a script-fed one takes its data from the script), title, anchor, viewer, source, thresholds.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, data: { type: 'object' }, title: { type: 'string' }, anchor: { type: 'object' }, viewer: { type: 'string' }, source: { type: 'string' }, thresholds: { type: 'array' } }, required: ['id'] },
  },
  {
    name: 'workspace.widgets.remove',
    description: 'Remove your own widget from the map.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'workspace.widgets.list',
    description: 'Widgets on the map (a project\'s with projectId; hidden ones with all: true), and with `sources: true` the project\'s script sources: manifest, validity errors, approval (approved | pending | rejected | answered | changed | none; answered = the human replied in text, the script does not run, the text is in approvalComment), last runs (ok, duration, error), stale, next run.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, all: { type: 'boolean' }, sources: { type: 'boolean' } } },
  },
  {
    name: 'workspace.widgets.runSource',
    description: 'Run a script source now to check it (e.g. after editing). Runs only when the human has approved its current version; otherwise this posts (or re-posts) the approval card and says so.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, projectId: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'workspace.attention.route',
    description: "Write an ATTENTION RULE for your own items (docs/PLAN-ATTENTION.md): `{ class, channel, projectId?, laneId?, for? }`. Classes: permission | judge | escalation | question | parked | lane | release | health | failure | routine. Channels: next-sitting (in-app, no interrupt) | digest (rolled into the human's next digest) | board (the boards show it, no notification) | mute. `for`: '2h' | 'today' | 'always' (default). An agent's rule is scoped to its own pane; an agent cannot route anything to `now`, and cannot route permission, judge or escalation items at all (those are the human's). Use it to stop your own progress notices (question, lane, release, health, failure, routine, parked) reaching the human; never to hide another agent's ask.",
    inputSchema: { type: 'object', properties: { class: { type: 'string', enum: ['question', 'parked', 'lane', 'release', 'health', 'failure', 'routine'] }, channel: { type: 'string', enum: ['next-sitting', 'digest', 'board', 'mute'] }, projectId: { type: 'string' }, laneId: { type: 'string' }, for: { type: 'string', description: "'2h' | 'today' | 'always'" } }, required: ['class', 'channel'] },
  },
  {
    name: 'workspace.attention.list',
    description: 'The human\'s attention policy: rules (with hit counts), mode (normal | focus | sitting), off-hours, digest times, this session\'s channel counts, and `learnedNotAsk`: the human\'s "Not a question" rules on YOUR pane (which kind, since when, whether it still acts). Read-only.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.attention.why',
    description: "\"Why would this reach the human?\" — the channel + rule + reason an item of `class` from you (or `paneId`) gets right now, plus `learnedNotAsk`: the human's \"Not a question\" rules on that pane, which keep its turn-end questions off Needs you. Ask before posting something that is not a permission, judge card or escalation.",
    inputSchema: { type: 'object', properties: { class: { type: 'string' }, projectId: { type: 'string' }, paneId: { type: 'string' }, laneId: { type: 'string' } }, required: ['class'] },
  },
  {
    name: 'workspace.questions.list',
    description: "Questions YOUR workers are waiting on YOU to answer. A worker agent that ends a turn on a question no longer interrupts the human: if its pane has an owner (you briefed it — a delivered delegation in the interactions ledger — or you spawned it, or you are its fleet chief or its project's lead), the question becomes yours. Each row carries the question, who asked it, the asking pane, how long it has waited, and the question `id` the other two calls take. Answer within 30 minutes: an unanswered question goes to the human by itself then (with a nudge to you at 15), and at once when its owner is gone with no replacement. Read this whenever you come back to your pane. `transferred` lists asks handed to you because their agent was archived or closed while the human held them: the human no longer sees them, and they never time out. Close one with workspace.questions.answer (your answer, or what you did), or re-raise it with workspace.questions.toHuman.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.questions.answer',
    description: "Answer one of your workers' questions: the text is typed into the ASKING agent's pane (same draft-safe gate as queueInput) and the question closes. The human never sees it — that is the point. Answer as the decision-maker, not as a relay: if you genuinely cannot decide, use workspace.questions.toHuman instead of guessing.",
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Question id from workspace.questions.list.' }, answer: { type: 'string', description: "Your decision, as you would type it to the agent. It is delivered labelled from you, not from the human." } }, required: ['id', 'answer'] },
  },
  {
    name: 'workspace.questions.toHuman',
    description: "Hand a question you own to the human. It hands the question over now instead of after the 30-minute owner window, so use it the moment you know the call is theirs (a business or product decision, a secret you cannot reach, a real-world action, sign-off). `reason` is required and appears on their card: say what you could not decide and what you would recommend, so they answer rather than investigate.",
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Question id from workspace.questions.list.' }, reason: { type: 'string', description: 'Why this one is theirs. Shown to them verbatim.' } }, required: ['id', 'reason'] },
  },
  {
    name: 'workspace.secrets.request',
    description: "Ask the human for a secret (API key, database role, token) WITHOUT it ever passing through you, a chat or a transcript. Never ask for a secret in chat and never paste one: call this. The human sees a card with your name, the purpose and where the value may go, and types the value into a masked dialog; it is stored encrypted (system keychain) per project. You get a message when it is set, and from then on you use it by NAME only (workspace.secrets.exec, .writeEnv, and .railwaySet where your build lists it). You never see the value, and any output that contains it comes back as [secret:NAME]. A secret that is ALREADY stored but was not granted a destination you now need (a use answered 403 'not granted for env-file'): call this again with that destination; the human gets a one-click card (Allow / Decline), no value is typed and the stored value stays; you cannot allow it yourself. Asking for nothing new answers 409 'already stored'. A secret that is a FILE (an App Store Connect .p8, a service-account JSON, a Firebase plist, a signing file): pass type 'file', or 'app-store-connect' for the .p8 with its Key ID and Issuer ID as ONE secret, and optionally `path` where you think it is; never open or read the file yourself. The human chooses or confirms it in the card, and in workspace.secrets.exec $NAME is the path of a private temporary copy (plus $NAME_KEY_ID and $NAME_ISSUER_ID for an App Store Connect key). Its content is hidden from output like a value's; your command can still read the copy, so give it only to the tool that needs it.",
    inputSchema: { type: 'object', properties: {
      name: { type: 'string', description: 'Env-var style name, e.g. OPENAI_API_KEY or DATABASE_URL (A-Z, 0-9, _).' },
      purpose: { type: 'string', description: 'One line the human reads on the card: what it is for and why you need it.' },
      projectId: { type: 'string', description: "Defaults to your pane's project. Secrets are per project." },
      scope: { type: 'string', enum: ['project', 'requester'], description: "'project' (default): any agent in the project may use it. 'requester': only you." },
      destinations: { type: 'array', items: { type: 'string', enum: ['exec', 'env-file', 'railway'] }, description: "Where the value may go. 'exec' (always): env var of one command you run. 'env-file': written into a git-ignored .env file. 'railway', only when your build lists workspace.secrets.railwaySet: set as a Railway variable; other builds refuse it. The human sees and approves exactly these." },
      envFile: { type: 'string', description: "For 'env-file': project-relative path, default .env (must be named .env or .env.<suffix>, and git must ignore it)." },
      railway: { type: 'object', properties: { service: { type: 'string' }, environment: { type: 'string' } }, description: "For 'railway', when your build lists workspace.secrets.railwaySet: the service and environment to set it on (defaults: the linked ones)." },
      type: { type: 'string', enum: ['text', 'file', 'app-store-connect'], description: "'text' (default): a typed value. 'file': a file, at most 1 MB, used by commands only (destinations exec). 'app-store-connect': an App Store Connect API key, the AuthKey_<KEYID>.p8 file plus its Key ID and Issuer ID." },
      path: { type: 'string', description: "For a file: where you think it is, e.g. ~/Downloads/AuthKey_*.p8 (a * or ? glob in the last segment). Only a suggestion: the human confirms it or chooses another file; Workspace reads the file only when they save." },
    }, required: ['name', 'purpose'] },
  },
  {
    name: 'workspace.secrets.list',
    description: "Secrets stored for your project: name, last 4 characters (long values only), created, updated, last used, which agents used it, scope and destinations; plus open requests and their status. Never values.",
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' } } },
  },
  {
    name: 'workspace.secrets.exec',
    description: "Run ONE tracked shell command in your project with secrets injected as environment variables (never in arguments or your environment). Returns runId and running/exited/killed/unknown status after at most a short wait: poll workspace.secrets.execStatus until terminal. A lost connection is not command failure: never retry with a new runId. Workspace kills the process group on quit or owner loss; detach is refused. Refer to secrets as $NAME; output is redacted and capped at 64 KB per stream. Direct secret-print commands are refused. Prefer programs that read environment variables over expanding secrets into arguments. A file secret's $NAME is the path of a private copy (0600, deleted when the command ends): give it to the tool that reads it, e.g. xcodebuild -authenticationKeyPath \"$ASC\" -authenticationKeyID \"$ASC_KEY_ID\" -authenticationKeyIssuerID \"$ASC_ISSUER_ID\", or gcloud --key-file \"$SA\". cat/head/base64 of it are refused and its content is redacted from output: a guard against accidents, not a sandbox (the command itself can read the copy).",
    inputSchema: { type: 'object', properties: {
      name: { type: 'string', description: 'One secret name.' },
      names: { type: 'array', items: { type: 'string' }, description: 'Several names (up to 10), instead of name.' },
      command: { type: 'string', description: 'The command, run with /bin/sh -c in the project folder.' },
      cwd: { type: 'string', description: 'Project-relative working directory (default: the project root).' },
      timeoutSec: { type: 'number', description: 'Default 120, max 600.' },
      runId: { type: 'string', description: 'Optional unique request id (16–100 letters/digits/_/-). Reusing the same id polls the original run; never use a new id to retry an uncertain submission.' },
      detach: { type: 'boolean', description: 'Must be false: detaching a secret-bearing command is refused.' },
    }, required: ['command'] },
  },
  {
    name: 'workspace.secrets.execStatus',
    description: 'Poll a secret command by runId from its original pane and project. States: running, exited (exitCode), killed (reason), unknown-after-restart (PID and cleanup action). Output is redacted and held only until app restart. A lost connection is unknown, never proof of command failure; do not re-submit side effects.',
    inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'] },
  },
  {
    name: 'workspace.secrets.writeEnv',
    description: "Write a stored secret into the project .env file the human approved (only when the secret was granted the 'env-file' destination and git ignores that file). Replaces the key's line or appends it. The value is written bare (KEY=value) when it has no whitespace, #, quote, backtick, $ or backslash; otherwise in single quotes, or in double quotes with backslash, double quote and newline escaped when it holds a single quote or a newline. Returns the file and key, never the value.",
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, key: { type: 'string', description: 'The key in the file (default: the name).' } }, required: ['name'] },
  },
  {
    name: 'workspace.secrets.railwaySet',
    description: "Set a stored secret as a Railway variable through the Railway CLI, value on stdin only (only when granted the 'railway' destination; the service and environment are the ones the human approved). The project folder must be linked with railway link. Output comes back redacted.",
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, key: { type: 'string', description: 'The Railway variable name (default: the name).' }, skipDeploys: { type: 'boolean', description: 'Do not trigger a redeploy.' } }, required: ['name'] },
  },
  {
    name: 'workspace.secrets.rotate',
    description: "Ask the human for a NEW value for a stored secret (same grant). The old value keeps working until they enter the new one.",
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'workspace.secrets.revoke',
    description: "Delete a stored secret from your project. Agents can no longer use it; ask again with workspace.secrets.request if it is needed later.",
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'workspace.secrets.share',
    description: "LEADS only: share one of your project's keys with other projects, by name; nobody sees its value. It takes effect at once (agents there use it by name, with no card), the human is told and can undo it, and every use is logged per project. Workers are refused: ask your lead. Keys the human keeps to themselves (Keys tab), and shared keys another project owns, cannot be shared.",
    inputSchema: { type: 'object', properties: {
      name: { type: 'string', description: 'The key name in your project.' },
      toProjects: { type: 'array', items: { type: 'string' }, description: 'Project names (or ids) to share it with, up to 20.' },
    }, required: ['name', 'toProjects'] },
  },
  {
    name: 'workspace.approvals.list',
    description: "Claude permission prompts YOUR workers are stopped on, waiting for YOU. When a worker you lead (you briefed it, spawned it, or lead its fleet or project) hits a native permission prompt, it comes to you first instead of the human: each row has the approval `id`, the agent, its pane and project, and the EXACT command or tool call, plus when it leaves you. Not answered in time, it goes to the human as a card. A row with `kind: \"codex-unconfirmed\"` is a Codex worker's request that Codex's own auto-reviewer is STILL DECIDING (its pane does not show \"Action Required\"): nobody needs to click yet and there is nothing to allow or deny. The row shows the command, the agent's current state and `blocked` (is it still stopped on that request); settle it with decide `not-blocked` or `to-human`. A Codex pane that shows \"Action Required\" is waiting for a HUMAN click: Workspace sends it straight to the human as a permission with the exact command, and it is never a row here. Workspace's own MCP tools and one plain `ps`/`pgrep` command in a Codex pane are allowed by Workspace's Codex hook once the human trusts that hook in Codex: Workspace only logs them, and they never come here.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.approvals.decide',
    description: "Answer a worker's permission prompt. `allow` runs it now: only for work within what you asked it to do, and never for anything destructive, outbound (sending, publishing, pushing), money/customers/credentials, or settings/permissions — Workspace refuses those from a lead, whatever you say. `deny` stops it; `reason` is required and the worker reads it, so make it actionable. `to-human` hands it to the human now; `reason` is required and shown on their card. Every decision you make is logged for the human with the exact command. For a `codex-unconfirmed` row the decisions are `not-blocked` (you looked: the agent is moving; `reason` optional) and `to-human` (`reason` required); `allow` and `deny` are refused, and `not-blocked` is refused (409) once the pane shows \"Action Required\": the human has it then.",
    inputSchema: { type: 'object', properties: {
      id: { type: 'string', description: 'Approval id from workspace.approvals.list (or the [approval] line in your pane).' },
      decision: { type: 'string', enum: ['allow', 'deny', 'to-human', 'not-blocked'] },
      reason: { type: 'string', description: "Required for deny and to-human. Optional for allow (logged with it)." },
    }, required: ['id', 'decision'] },
  },
  {
    name: 'workspace.approvals.proxy',
    description: 'Recorded leads inspect/revoke proxy rules. An approvals helper (Sonnet by default, or Opus; it settles routine asks for Fable and Codex panes) uses escalate with key/reason for a real decision from the owning lead (batched). Revocation only narrows automatic allowances; this tool cannot enable rules or change native Codex reviewer decisions.',
    inputSchema: { type: 'object', properties: { key: { type: 'string', description: 'Stable decision key (helper escalation only).' }, reason: { type: 'string', description: 'Real design, scope or coordination decision the owner must make; batched. Never a request to run routine work.' },
      owner: { type: 'string', description: 'Escalate only: pane id of the Fable/Codex pane or lead the item was for (same project). Default: the lead you are attached to, else the project lead.' },
      action: { type: 'string', enum: ['status', 'revoke', 'escalate'] },
      rule: { type: 'string', description: 'Rule id from status, required for revoke.' },
    }, required: ['action'] },
  },
  {
    name: 'workspace.lanes.create',
    description:
      "Open a LANE: one unit of delegated work with a fixed cast — an owner pane that builds, a reviewer pane that judges, an optional integrator pane that stages (docs/PLAN-LANES.md). The harness then fires the handoffs itself: the reviewer gets a 60-token notice now and is briefed with the patch/sha/report pointers (plus the gate result where your build runs lane gate commands) when the owner delivers; a FAIL goes back to the owner with the review's required lines; a PASS notifies the integrator; stalls are flagged. `id` like '153/lanes-v1'; `owner`/`reviewer`/`integrator` are paneIds from workspace.agents.list (reviewer ≠ owner; omit `reviewer` and the project's standing reviewer is assigned at the first delivery); a worker whose automatic lane has PASSED gets a new lane per follow-up slice; `base` is the candidate tree the patch is cut against; `brief` is a FILE POINTER (path, optionally #anchor) — never paste the brief; `gate` is a shell command run on a cp -c clone of base with the patch applied, where your build runs lane gate commands (e.g. 'npx tsc --noEmit -p tsconfig.web.json && npx vitest run src/x --maxWorkers=1'); other builds drop it and say so in `note`, so the owner runs the project's checks and puts their output in the REPORT, and the reviewer verifies them; `maxRounds` default 2, then the lane escalates to the human; `visible: true` for a change the human sees — its PASS asks the owner for a judge card (workspace.judge.request({ lane })) instead of notifying the integrator, the human's Approve notifies the integrator, Reject returns the lane to the owner, and no agent can stage it before Approve.",
    inputSchema: {
      type: 'object',
      properties: {
        thread: { type: 'string', description: 'Project Pulse, when your build lists workspace.threads.update: the thread this belongs to (a slug from that tool). The lane nests under that thread; its transitions and stalls show there.' },
        priority: { type: 'string', enum: ['urgent', 'normal', 'background'], description: "The level this lane's owner's and reviewers' wakes and spawns wait at for a live slot while the lane is open (a FAIL or review brief that wakes them ranks like a spawn of this level). urgent needs priorityReason; it shows who set it and why on the waiting pane. Omit: their own levels (normal for a spawn or a message). Set by the lane's lead or integrator. urgent is for an emergency only (a deadline about to pass, the human waiting on it), with priorityReason: it goes ahead of all normal and background work, may put any idle agent to sleep to free a slot, however briefly idle (never one working, owing work or kept awake), and shows your name and reason on the waiting pane." },
        priorityReason: { type: 'string', description: "Why (required for urgent): one short line, e.g. 'deadline 14:00Z' or 'the human\'s ask'." },
        id: { type: 'string', description: "Lane id, e.g. '153/lanes-v1'." },
        title: { type: 'string' },
        owner: { type: 'string', description: 'paneId of the owner.' },
        reviewer: { type: 'string', description: "paneId of the reviewer (a different pane). Omit it and the project's standing reviewer (Codex when available, never the owner) is found or spawned at the FIRST delivery and briefed then." },
        integrator: { type: 'string', description: 'paneId of the integrator (optional).' },
        base: { type: 'string', description: 'Absolute path of the candidate tree.' },
        baseSha: { type: 'string', description: 'Manifest sha of the base, when known.' },
        brief: { type: 'string', description: 'File pointer to the brief (path#anchor).' },
        gate: { type: 'string', description: 'Shell command run on a clone with the patch applied, where your build runs lane gate commands; other builds drop it (the reply says so in `note`). Empty = no gate.' },
        release: { type: 'number' },
        project: { type: 'string', description: 'Project id; default: the owner pane\'s project.' },
        maxRounds: { type: 'number' },
        tier: { type: 'integer', enum: [0, 1, 2, 3], description: 'Review tier: 0 no review, 1 one reviewer, 2 cross-model coverage (one opposite-model reviewer suffices), 3 as T2 plus the human\'s card. Lead states it in the brief. Default from base: docs/plans/analyses/findings directory = 0; code or unclassified base = 1. The bus reuses the standing reviewer; T2 adds a reviewer only when the primary does not cover the author’s opposite model.' },
        visible: { type: 'boolean', description: 'The change is visible on screen: staging needs the human\'s approved judge card.' },
        target: { type: 'string', description: "The branch a BRANCH delivery merges into: a local branch ('main') or a remote-tracking one ('origin/main': checked, never merged into, since Workspace never pushes). Omit: the owner's worktree's base branch, else the base folder's own branch, else the repository's default branch. Change it later with workspace.lanes.repoint." },
      },
      required: ['id', 'title', 'owner', 'base', 'brief'],
    },
  },
  {
    name: 'workspace.lanes.deliver',
    description:
      "Deliver your lane (owner only): the patch path, its SHA-256 (verified against the file on disk — a mismatch is refused) and the REPORT path (pointer, optionally #anchor). Never a bare DELIVERED line for laned work: this call verifies the SHA and briefs the reviewer with the pointers; on a lane with a gate, where your build runs lane gate commands, it first applies the patch on a clone of the base and runs the gate there. Without a gate only the SHA is checked: put `git apply --check` against the base and your checks' output in the REPORT. Refused while a review is open; after a FAIL it starts the next round. If you work in your own git worktree (your first brief says so), deliver `{ id, branch, report }` instead of patch and sha: your branch's HEAD commit is pinned, the gate first checks that it merges on the base branch's CURRENT tip (a conflict comes back to you as a rebase, with the files, no round spent), and the reviewer reads the branch's diff. Commit first: uncommitted changes are not delivered. Either form: when no gate command ran (the lane has none, or your build does not run lane gate commands), a green result is only the SHA or merge check, never test evidence: put the project's checks and their output in the REPORT, and the reviewer verifies them.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' }, patch: { type: 'string' }, sha: { type: 'string' }, report: { type: 'string' }, branch: { type: 'string', description: 'Your worktree branch (e.g. hw/ava-v-1a2b3c4d), instead of patch and sha.' },
        docs: { type: 'string', description: "The docs you updated with this change (CLAUDE.md notes, STATUS.md, plans): their paths, or 'none — why'. REQUIRED: a delivery without it is refused (docs-required). The reviewer sees and checks it." },
        skill: { type: 'string', description: "Polished know-how kept as a skill: 'created <path>', 'updated <path>' or 'none — why'. The reviewer sees it." },
      },
      required: ['id', 'report', 'docs'],
    },
  },
  {
    name: 'workspace.lanes.assignReviewer',
    description: 'Only the lane lead may assign or replace a primary or cross-model reviewer while the lane is reviewing. Sends the delivery brief to that reviewer; never waives review.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, paneId: { type: 'string' }, slot: { type: 'string', enum: ['primary', 'crossModel'] } }, required: ['id', 'paneId', 'slot'] },
  },
  {
    name: 'workspace.lanes.review',
    description:
      "Close a review (the lane's reviewer pane only). `verdict` PASS or FAIL, `reviewPath` the REVIEW file (pointer), `required` the fix lines for a FAIL (one each; the owner receives exactly these). A PASS on a red gate is recorded as FAIL with the gate's first line; while the gate is still running the verdict is refused. round > maxRounds escalates to the human.",
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, verdict: { type: 'string', enum: ['PASS', 'FAIL'] }, reviewPath: { type: 'string' }, required: { type: 'array', items: { type: 'string' } } },
      required: ['id', 'verdict', 'reviewPath'],
    },
  },
  {
    name: 'workspace.lanes.stage',
    description: "Integrator (or the human): mark a PASSED lane staged in the release candidate. Refused unless the lane is passed and you are its integrator pane; a visible lane is also refused (judge-pending) until the human approves its judge card.",
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'workspace.lanes.start',
    description: "The lane's owner: say you started an assigned lane (or its fix round after a FAIL). The lane moves to working, so its idle re-brief stops; lanes.deliver works without it.",
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'workspace.lanes.merge',
    description: "Merge a PASSED branch lane (an isolated worker's branch, delivered with lanes.deliver({ branch })) into its base branch: the integrator or the lane's lead (with neither, only the human); NEVER its author or its reviewer (refused: author-cannot-merge / reviewer-cannot-merge). It merges exactly the commit the review passed, with a merge commit, and never pushes. Workspace never merges into a branch someone has checked out: when the base branch is checked out (the human's checkout or any worktree), nothing is merged and the lane is marked ready to merge, naming that checkout; the human merges it there from the app. When it is checked out nowhere, the merge is made in Workspace's own tree and the branch moves only if nobody moved it meanwhile. Refused, with nothing changed, when the branch moved after the PASS (branch-moved: deliver again) or git cannot be read. If the base moved and the branch no longer merges, the lane goes back to its owner as a rebase with the conflicting files. A visible lane needs the human's approved judge card first. Patch lanes use lanes.stage instead.",
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'workspace.lanes.drop',
    description: "Drop a lane that should not run (its base went stale, it was opened by mistake, the work moved elsewhere): its lead, its integrator or the human; never its owner or reviewer (they ask their lead). A lane whose lead pane is gone is taken over by a lead of its project who acts on it (recorded on the lane; that lead is its lead from then on). Covers automatic lanes too. `reason` is required: one line, recorded and told to the owner. At once: the lane leaves every queue (no idle-pull re-brief, no stall, no keep on its panes), briefs still parked for it are withdrawn, and its owner (and a reviewer with a review open) is told once to stop. Final: open a new lane to restart the work. Refused (unreleased-work) while its branch holds commits nothing released has or its tree holds uncommitted changes, unless keepWork: true.",
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string', description: 'One line: why the lane is dropped (the owner reads it).' }, keepWork: { type: 'boolean', description: "Nothing done is lost: a lane whose branch has unreleased commits or whose tree has uncommitted changes is NOT dropped (unreleased-work, with the list). true keeps that work (the tip and the changes pinned under refs/hw-kept/<lane>/, and a git bundle on disk, both recorded on the lane) and drops it." }, because: { type: 'string', enum: ['shipped', 'duplicate', 'replaced', 'abandoned'], description: "Optional: why it ends. Recorded as said; nothing is checked or closed as merged: 'shipped' reads 'closed by its lead as shipped, not verified' (look first with lanes.status({ mergedReport: true })). Left out: the drop as before." } }, required: ['id', 'reason'] },
  },
  {
    name: 'workspace.lanes.repoint',
    description: "Point an open lane at a new `base` (path), `brief` (file pointer) and/or `target` (the branch a branch delivery merges into: 'main', or 'origin/main', checked only; '' clears it): its lead, its integrator or the human (or, when its lead pane is gone, a lead of its project, which takes it over), while nothing is under review (assigned, working or failed). The owner gets the new pointers once and briefs parked with the old ones are withdrawn. A rebase failure against the old base or target is cleared and the lane goes back to working, with no review round spent; a review FAIL's required lines still apply. `priority` (+ `priorityReason` for urgent) alone changes only the live-slot level of the lane's owner and reviewers, in any open state.",
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, base: { type: 'string' }, baseSha: { type: 'string' }, brief: { type: 'string' }, target: { type: 'string' }, tier: { type: 'integer', enum: [0, 1, 2, 3] }, extraRoundReason: { type: 'string', description: 'Lead written reason authorizing a third round after two failed rounds.' }, priority: { type: 'string', enum: ['urgent', 'normal', 'background'], description: "A new live-slot level for the lane's owner and reviewers (any open state, review included; may be the only change; its lead or integrator only). urgent is for an emergency only (a deadline about to pass, the human waiting on it), with priorityReason: it goes ahead of all normal and background work, may put any idle agent to sleep to free a slot, however briefly idle (never one working, owing work or kept awake), and shows your name and reason on the waiting pane." }, priorityReason: { type: 'string', description: 'Why (required for urgent), shown on the waiting pane with your name.' } }, required: ['id'] },
  },
  {
    name: 'workspace.lanes.reopen',
    description: "The lane's lead (or the human; or, when its lead pane is gone, a lead of its project, which takes the lane over) reopens a lane that PASSED (a follow-up delivery on the same lane; lanes.deliver on a passed lane is refused) or ESCALATED (another round). `reason` is required: one line, recorded on the lane (its `decisions`) and told to the owner, who delivers again and is reviewed again. An approval of the old content no longer counts: a visible lane needs a new judge card. Not for a merged, staged or shipped lane: open a new lane. `hold: true` parks it instead: the lane waits on you or the human, not its owner, so no stall or no-delivery nudge is raised until its next state (the owner's delivery); the owner is told to wait for your go.",
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string', description: 'One line: the decision and why (recorded on the lane; the owner reads it).' }, hold: { type: 'boolean', description: 'A hold (waiting on the lead or the human): no stall clock until the next state.' } }, required: ['id', 'reason'] },
  },
  {
    name: 'workspace.lanes.resolve',
    description: "The lane's lead (or the human; or, when its lead pane is gone, a lead of its project, which takes the lane over) rules that an ESCALATED lane's current delivery passes, e.g. the missing approval arrived and the FAILs were only about it. `reason` is required: recorded on the lane (its `decisions`). The lane becomes passed: the integrator is briefed as on any PASS (merge or stage it as usual; a visible lane still needs its approved judge card) and the escalation's Needs-you item is retired. Refused for the lane's author, for any other state, and when a gated delivery (a branch lane, or a lane with a gate where your build runs lane gate commands) has no green result yet (gate-pending).",
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string', description: 'One line: the decision and why (recorded on the lane).' } }, required: ['id', 'reason'] },
  },
  {
    name: 'workspace.lanes.hold',
    description: "The lane's lead (or the human) holds an open lane until a date, e.g. passed work kept for a release: no nudge and no \"[my lanes]\" line about it until then; it shows as \"held until <date> (reason)\" in lanes.status({ openWork: true }). On the date its lead gets ONE nudge. `until`: a day (YYYY-MM-DD, held to the end of that UTC day) or an ISO time, at most 90 days on; `null` releases the hold. `reason`: one short line (≤ 120 chars), shown with it. Nothing else changes: the lane can still be merged, staged or dropped.",
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, until: { type: ['string', 'null'], description: 'YYYY-MM-DD or an ISO time; null releases the hold.' }, reason: { type: 'string', description: 'One short line: why it waits (shown as "held until … (reason)").' } }, required: ['id', 'until'] },
  },
  {
    name: 'workspace.lanes.ship',
    description: "Integrator (or the human): mark a staged lane shipped (the release built with it).",
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'workspace.lanes.status',
    description: "One lane's record (state, round, artifacts, gate result, stalled flag, events) by `id`; without `id`, every open lane. Read this instead of the inbox to know where laned work stands. `mergedReport: true` (read only) lists the project's open lanes whose delivered commit is already in their target branch, with branch, sha, the merge commit, age, and the checkout's unreleased commits and uncommitted/untracked files; nothing is closed: drop a listed lane by hand. Its `installed.shippable` lists open lanes whose delivered commit and branch tip are in the installed build, each with the `close` call a person makes (absent when the build records no commit). `openWork: true` returns the project's OPEN WORK instead: every lane not shipped (passed-not-shipped and dropped-with-kept-work included), every pane queued at the budget, every branch with unreleased commits, each with who owes the next move and its age (`projectId` defaults to yours).",
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, openWork: { type: 'boolean' }, mergedReport: { type: 'boolean' }, projectId: { type: 'string' } } },
  },
  {
    name: 'workspace.lanes.next',
    description: "Your next lane: the oldest lane assigned to you (or a failed one awaiting your fix round), with its brief — none while you have one in progress. Call it when you are idle with nothing to do BEFORE asking your lead; `lane: null` means your queue is empty: say so to your lead in one line and wait. Workspace also types your next lane to you unasked after ~3 min idle.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.lanes.watch',
    description: "Lead digest: the lane events a lead is told about (delivered, passed, failed, escalated, stalled, staged, shipped, the human's gate decided), after `cursor` (pass back the returned cursor next time). Leads normally receive these as coalesced `[lanes]` lines in their pane; watch is for pulling, or for a lead that was archived while they arrived (those are held here, never typed). `mine: true` keeps only lanes you opened. The digest survives an app restart.",
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, release: { type: 'number' }, cursor: { type: 'number' }, mine: { type: 'boolean' } } },
  },
  {
    name: 'workspace.lanes.list',
    description: "Lanes filtered by `project`, `release`, `state` (assigned|working|delivered|reviewing|passed|failed|staged|shipped|escalated|dropped) or `open: true`.",
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, release: { type: 'number' }, state: { type: 'string' }, open: { type: 'boolean' } } },
  },
  {
    name: 'workspace.threads.update',
    description:
      "Project Pulse: report a THREAD of work (a feature, a bug, a campaign, a production watch) on your project's live board, the human's one view of where every stream stands. Call it ONCE PER CHANGE OF STATE: when you start, block, unblock, need the human, or finish. Never as a heartbeat: Workspace measures liveness itself (output, transcript growth, parked messages) and marks stalls without you. The first call creates the thread (needs `title`) and makes you its owner; later calls may come from the owner, its helpers or the project's lead. A lead opens a thread for a worker with `owner: <paneId>`. `blocked` needs `blockedOn` (who or what it waits on). `eta` is plain words Workspace can read (\"today 17:00\", \"fri\", \"2026-10-09T12:00\"); a past ETA marks the thread late. Pass the same `thread` to openClaudePane, lanes.create, judge.request and tasks.escalate so helpers, lanes and asks attach to it. Returns the thread and any `warnings`.",
    inputSchema: {
      type: 'object',
      properties: {
        thread: { type: 'string', description: 'Short slug, unique in the project, e.g. "591-outlook-refresh". Creates the thread on first use.' },
        title: { type: 'string', description: 'Required on the first call: one line, e.g. "#591 Outlook token refresh loop".' },
        area: { type: 'string', enum: ['feature', 'bug', 'marketing', 'prod', 'ops', 'other'] },
        state: { type: 'string', enum: ['working', 'blocked', 'waiting-you', 'paused', 'done'] },
        next: { type: 'string', description: 'The next step, one line (≤ 140 characters).' },
        blockedOn: { type: 'string', description: 'Required with state "blocked": who or what it waits on.' },
        eta: { type: 'string', description: 'When the next step or the thread lands: "today 17:00", "tomorrow", "fri", an ISO time.' },
        note: { type: 'string', description: 'One short line for the timeline (a result, a number).' },
        link: { type: 'object', properties: { label: { type: 'string' }, url: { type: 'string' }, file: { type: 'string' }, surface: { type: 'string' } }, description: 'A PR (http/https url), a file in the project (absolute path) or a surface id.' },
        owner: { type: 'string', description: "Leads only: the paneId that owns the thread (first call), or a hand-over." },
        helpers: { type: 'array', items: { type: 'string' }, description: 'paneIds that work on this thread; their output counts as alive.' },
        lane: { type: 'string', description: 'A lane id to nest under the thread.' },
        expectEvery: { type: 'string', description: 'A thread slow on purpose: "6h", "2d". Replaces the 3 h silence rule.' },
        project: { type: 'string', description: 'Only when calling from outside a project pane.' },
      },
      required: ['thread'],
    },
  },
  {
    name: 'workspace.threads.list',
    description: "Project Pulse: the threads of your project (owner, state, next step, ETA, said / seen-alive times, the stall Workspace detected, the last 5 timeline events). Read this instead of asking the lead where things stand. `state` filters: working | blocked | waiting-you | paused | done | open.",
    inputSchema: { type: 'object', properties: { project: { type: 'string' }, state: { type: 'string' } } },
  },
  {
    name: 'workspace.threads.ack',
    description: "Project Pulse: take a stalled thread (you will fix it or follow it up). A lead's ack holds the stall off the human's Needs you for 2 hours; it is ownership, not recovery, and the stall clears on its own once progress is seen again.",
    inputSchema: { type: 'object', properties: { thread: { type: 'string' }, project: { type: 'string' } }, required: ['thread'] },
  },
  {
    name: 'workspace.workerTrees.reclaim',
    description: 'Reclaim one finished worker tree through verified rescue. Preview first (read-only), then execute the exact path with its single-use token. Keeps unknown/open lanes, protected trees, live/archived/resumable owners, open files and changed trees. Rescues every file and Git history and verifies an independent restore before removal. Never drops lanes or deletes branches. Returns rescue path and measured free-space delta; zero or negative savings are possible. Use list for candidates. Never use this for an unreviewed real-tree pilot.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'preview', 'execute'] }, tree: { type: 'string' }, token: { type: 'string' } }, required: ['action'] },
  },
  {
    name: 'workspace.resources.registerScratch',
    description:
      "Record a scratch directory YOU created (e.g. a repo clone for a build or review) as yours: Workspace records your pane, your agent name and the `lane`. Call it right after `mkdir` / `cp -c`, and do NOT rm it yourself. With automatic cleanup enabled, Workspace rescues then removes it when its lane is shipped/dropped, or when your pane is closed/archived and it is untouched for 24 h — never while its owner runs or a process has a file open in it, never a release tree (hw-*-release). Every file git does not already hold is archived first (a verified .tgz under userData/scratch-gc/archive) and only then is the copy deleted. Check cleanupSupported in the reply: an unsupported path carries a WARNING; make the copy with resources.laneCopy where your build lists it, otherwise directly in the system's temporary folder, named hw-<lane>-<HHMMSS>. Known old review-copy patterns are adopted for full rescue after 24 h; arbitrary unregistered directories stay listed. Register only a directory YOU created: one made before your session started, or one another agent still holds (its session live or pane open), is refused. Refused outside a workspace pane (no owner to attribute) and for paths outside the system's temporary folder.",
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the directory you created.' },
        label: { type: 'string', description: 'Optional lane label for the report (e.g. "hr-sidepanel review copy").' },
        lane: { type: 'string', description: 'The workspace.lanes id (or lane number) this copy serves; recorded with your pane and name. Recorded with your pane and name; a later registration by another agent keeps it.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'workspace.resources.laneCopy',
    description:
      "Cut a LANE COPY of a candidate or repo: `src` plus configs cloned with `cp -c`, `node_modules` from the shared toolchain store — megabytes, not the ~2 GB a full tree costs. Use this instead of `cp -r`/`rsync` of a whole candidate; hand-made copies are what fills a disk. The copy is registered to your pane and lane, so the janitor rescues it before removal when the lane is shipped/dropped, or the pane is gone plus 24 h untouched. Staged lanes and running owners keep their copies. Do not delete it yourself; name it in your DELIVERED line as `cleanup:`. `class: \"test\"` (default) symlinks node_modules to a shared store keyed by the lockfile and is right for vitest / tsc / the harness. `class: \"build\"` gives the copy its OWN node_modules clone and is required for `dist:founder`, `npm i` or any native rebuild, because those write into node_modules — never run them in a test-class copy. Nothing in the copy ever points back into a `hormesis-founder-*` candidate: a build in such a lane would rebuild pty.node inside a delivered release base, and an inbound symlink also makes the candidate impossible to prune. Refused outside a workspace pane (no owner to attribute).",
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Absolute path of the candidate or repo to cut from (the current candidate named in the release inbox).' },
        lane: { type: 'string', description: 'Your lane id or short name; it names the copy and decides when it is reaped.' },
        class: { type: 'string', enum: ['test', 'build'], description: 'test (default): shares the toolchain store. build: its own node_modules clone, for dist:founder / npm i / native rebuilds.' },
        label: { type: 'string', description: 'Optional label for the janitor report (e.g. "janitor review copy").' },
      },
      required: ['base', 'lane'],
    },
  },
  {
    name: 'workspace.heavy.acquire',
    description:
      "Take a ticket for the HEAVY slot before a heavy run: a test suite (vitest, jest, pytest, playwright), a typecheck or build, a render (ffmpeg, remotion), an iOS Simulator boot, `docker compose up`, a browser rig. The machine admits heavy runs by measured memory headroom (available RAM + free swap, less a 2 GB reserve and what running runs were promised) and a CPU ceiling (cores / 4). Admission requires at least 25% available RAM and 15 GB free disk, with no load-average gate. One low-CPU background job may run alongside the heavy slots and obeys the same memory/disk floors; work the human asked for in your pane goes first. Granted (HTTP 200, `state: \"granted\"`): run your command now in THIS pane, and call workspace.heavy.release when it ends (a run that ends is also taken back within a minute). A run you start DETACHED (nohup, `&`, setsid, a job outside this pane's process tree) is invisible to the pane's tree: call workspace.heavy.bind with its root pid right after launching it, or the ticket is taken back when the 120 s startup grace ends while the job is still running. Queued (HTTP 202, `state: \"queued\"`, `position`, `etaMs`, `reason`): this is NOT a failure and nothing was refused. Do not run the command yet: call workspace.heavy.wait with the ticket until it is granted, and tell your lead you are queued for the heavy slot. Never treat a queued ticket as a failed run. Refused outside a workspace pane, and (409 `heavy-destination`, with the reason) when your pane's folder is on another drive that is unplugged, unreadable or nearly full; wait also refuses a granted ticket whose drive went away.",
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['vitest', 'test', 'tsc', 'build', 'render', 'container', 'simulator', 'browser', 'background', 'other'], description: 'What you are about to run: vitest, test (any other suite), tsc, build, render (ffmpeg, remotion, headless capture), container (docker compose), simulator (iOS/Android), browser (a browser rig), background (one long low-CPU job beside the heavy slots), other.' },
        command: { type: 'string', description: 'The command you will run, for the status line.' },
        memoryMb: { type: 'number', description: 'Optional: what your run takes from memory, MB, when you know it better than the default for its kind (clamped to 256–16384).' },
        estimateMs: { type: 'number', description: 'Optional: how long it usually takes, ms. It only improves the ETA others are told.' },
      },
      required: ['kind'],
    },
  },
  {
    name: 'workspace.heavy.wait',
    description:
      "Wait (up to 50 s per call) for a queued heavy ticket to be granted. Returns `state: \"granted\"` (run now) or `state: \"queued\"` with a fresh position and ETA (call again; you are still in the queue, nothing failed). HTTP 404 `heavy-ticket-gone`: the ticket was released or taken back; acquire a new one if you still need to run.",
    inputSchema: { type: 'object', properties: { ticket: { type: 'string' }, timeoutMs: { type: 'number', description: 'At most 50000.' } }, required: ['ticket'] },
  },
  {
    name: 'workspace.heavy.bind',
    description: 'Bind your granted heavy ticket to the root PID of your detached run (nohup/background). Call immediately after launch; do not acquire a second ticket for its children. Only the ticket owner can bind. The latest governor sample must show a matching process class in that root tree, with no other ticket or pane owning it; wait for a fresh sample if needed. One ticket binds one root. The ticket ENDS within a minute of the bound root exiting, even if orphaned children keep running: bind the process that outlives the whole run (the job itself or a wrapper shell that waits for it), never a launcher that exits at once. Refused for a pid that started before the ticket was GRANTED (a run you started while queued, another lane\'s run, Workspace itself, a system daemon), for an agent or idle shell, and for a tree another pane or ticket holds; a browser ticket binds only automation chromium, a background ticket only a tree with no heavy process. Release when the run ends.',
    inputSchema: { type: 'object', properties: { ticket: { type: 'string' }, pid: { type: 'integer', minimum: 2 } }, required: ['ticket', 'pid'] },
  },
  {
    name: 'workspace.heavy.release',
    description: 'Give a heavy ticket back as soon as your run ends (or if you no longer need it while queued), so the next run in the queue starts.',
    inputSchema: { type: 'object', properties: { ticket: { type: 'string' } }, required: ['ticket'] },
  },
  {
    name: 'workspace.heavy.status',
    description: 'The heavy slot now: runs holding it, the queue with positions, memory level and headroom, and what is holding the queue. `untracked` lists heavy processes running WITHOUT a slot (pid, kind, owner project + pane, CPU %, RSS MB, age s): tests, typechecks, builds, browser rigs, and Docker / VM / simulator groups, labelled as such. `agentSlots` is the live-agent budget pane by pane: `held` says why each live slot is held (working, blocked, on screen, or the keeps the last budget pass found), `stopped` lists agents up but stopped at a usage limit or sign-in prompt (they hold no slot), `byReason` counts them. Read-only.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.accounts.list',
    description:
      "List the Claude subscription accounts the human has added to Workspace: `id`, `label` and which is the default for new agents. Pass an id or label as `account` to workspace.openClaudePane (and, when your build lists workspace.graph.run, to it or a graph node's `account`). Read-only: adding an account or signing in is done by the human in Settings → Accounts. Contains no emails, tokens or usage.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.accounts.capacity',
    description:
      "Subscription capacity for Claude accounts and the default local Codex home (docs/PLAN-CAPACITY.md): how much of the week is left, the ESTIMATED weekly budget in weighted tokens with its confidence band (regressed from the fleet's own spend against the provider's gauge — an estimate, refined as samples accrue), burn rate (%/h) and time-to-wall, `fable` (how much of the week went on Fable: `fableSharePercent` against `fableCapPercent` 50, with `source` 'provider' when it comes from Claude's usage report and 'estimate' with its `confidence` when it comes from transcripts), plus `line`, the one-line summary for an hourly brief (\"capacity: 61 % of the week left across 2 accounts, ~3.4 days until the first wall\"). Codex adds rollout-reported quota, resets, credits, a stale flag, last-hour burn and projected wall (no weighted-token budget); stale or insufficient observations have no projection. Read-only; no emails, tokens or Codex authentication files.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.context.status',
    description:
      "Context caps (165, 191): your live context per turn (input tokens of your last turn), the context window your harness REPORTED for your session and your share of it, tokens per hour and cache-hit share, and the threshold: 60 % of that window (35 % when your account is at watch or above; no reported window = no context threshold, nothing estimated; 40M input/h). `myProposal` says what happens at the threshold (action: `rotate` = hand-off to a fresh agent with your name and role, primed with your note at tmp/handoff/<your name>.md, ≤ 300 tokens; `compact` = /compact typed into your pane), when — now / at-boundary / wait-idle / blocked-mid-work — and why. Never mid-work, never while work is open (a lane move you owe, a hand-off waiting either way, an obligation); rotation needs the human (Rotate live or their OK). `dryRun: true` lists every agent and what the tick would do (leads). Read-only.",
    inputSchema: { type: 'object', properties: { dryRun: { type: 'boolean', description: 'Who would rotate now and why, fleet-wide.' } } },
  },
  {
    name: 'workspace.context.defer',
    description:
      "Defer the rotation proposed for you, once: \"I need this context for the fix round\". The rotation then waits for your next lane boundary; a second deferral is refused, and the lead sees deferrals. Returns { ok } or { ok: false, error }.",
    inputSchema: { type: 'object', properties: { reason: { type: 'string', description: 'One line: why this context is still needed.' } }, required: ['reason'] },
  },
  {
    name: 'workspace.accounts.autoSwitch.get',
    description:
      "Read whether automatic moves between Claude accounts are on: `enabled`, the interchangeable account group (`profileIds`), and `thresholdPercent` (used % on the 5-hour or weekly window that counts as exhausted). When on, idle agents on an exhausted account are moved to the group account with the most fresh headroom and new agents go there too. Read-only for agents.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.accounts.autoSwitch.set',
    description:
      "Turn automatic moves between accounts OFF (`{enabled:false}`). Turning them on is the human's decision — it carries a usage-terms notice — and is only possible in Settings → Accounts; this tool refuses it.",
    inputSchema: { type: 'object', properties: { enabled: { type: 'boolean', description: 'Only false is accepted.' } }, required: ['enabled'] },
  },
  {
    name: 'workspace.agents.switchAccount',
    description:
      "Move a Claude agent pane to another subscription account (see workspace.accounts.list) WITH ITS CONVERSATION INTACT: Workspace copies the conversation into that account and relaunches the same pane with `claude --resume`, keeping its tab, place and graph node. By default it is refused while the agent is working, blocked or starting, when someone has typed an unsent draft in it, or while a subagent it started is still running. With `when: 'idle'` it is QUEUED instead and runs at the agent's next idle boundary (at its prompt, untouched composer, no subagent; monitors count as idle) — the way to move an always-busy coordinator, including yourself. YOUR OWN agent (one you started or delegated to, proven by your pane's token) to an account with a fresh reading above 10 % of its week moves (now) or queues (idle) with no card, and shows that you moved it. Anything else (another lead's agent, yourself, a target at or under 10 % or unread, an unidentified caller), now or idle, waits as `awaiting-confirm` for the human's card, then runs at the agent's next idle moment; you get a `[judge]` line (also workspace.judge.get): ask once. The pane shows a pending chip with Cancel, the move times out after `timeoutHours` (default 6) with a notice, and the moved agent is typed a structured `[Workspace] account-move:` notice after its resume so it can re-arm its monitors (that notice is information: do not request another move from it). `cancel: true` withdraws a move an agent asked for (a human's queued move is theirs); it fails with `too-late` once the move is running. The first reply after a move re-reads the conversation uncached (more quota). Only move another agent when the human asked for it; moving yourself ends your current process.",
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'object', additionalProperties: false, description: 'Select a batch by live model (family or * glob), provider, project id/name, group, role, state and current account id/label. All supplied fields must match. Read-only with dryRun; execution waits for one human confirmation then idle boundaries. Codex moves are not supported.', properties: {
          model: { type: 'string' }, provider: { type: 'string', enum: ['claude', 'codex'] }, project: { type: 'string' }, group: { type: 'string' }, role: { type: 'string' }, state: { type: 'string' }, account: { type: 'string' },
        } },
        dryRun: { type: 'boolean', description: 'With filter: preview matching panes without moving anything.' },
        batchId: { type: 'string', description: 'Read the progress/outcomes of a filtered move.' },
        paneId: { type: 'string', description: 'Pane to move (from workspace.agents.list).' },
        sessionId: { type: 'string', description: 'Or the pane’s PTY session id.' },
        model: { type: 'string', description: 'Relaunch this idle Claude pane with --resume and --model. Omit account to keep its current account; same pane and conversation. Only when:now.' },
        account: { type: 'string', description: 'Target account id or label (not needed with cancel).' },
        when: { type: 'string', enum: ['now', 'idle'], description: "'idle': queue the move for the agent's next idle boundary. Default 'now'." },
        timeoutHours: { type: 'number', description: 'With when:idle — give up after this many hours (default 6, max 48).' },
        cancel: { type: 'boolean', description: 'Cancel the pending move-when-idle of this pane.' },
      },
    },
  },
  {
    name: 'workspace.openShellPane',
    description:
      'Spawn a new shell tab in the workspace UI under a chosen project. Defaults to the current project. Use this when the user wants a fresh terminal in a specific project (not Claude).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional — defaults to current project' },
        cwd: { type: 'string', description: "Optional override; usually inferred from the project's path" },
        title: { type: 'string', description: 'Optional tab title' },
        group: {
          type: 'string',
          description:
            "Optional sidebar group to file the new tab under — set it WHEN THE SPAWNED AGENT HAS A CLEAR ROLE, matching the role to a preset name so the tab wears its themed glyph: 'Lead' (orchestrator), 'Frontend', 'Backend', 'Testing', 'Infra', 'Research', 'Marketing', 'Design', 'Docs', 'Ops'. Case-insensitive ('frontend' lands in 'Frontend'). Custom names also work; omit entirely for an ungrouped tab — grouping is a convention, never a requirement.",
        },
      },
    },
  },
  {
    name: 'workspace.layout.openOverlay',
    description:
      "Open one of the workspace's overlays for the human: 'agents' (the radar — every Claude/Codex process on the machine, grouped by project, including sessions started outside the workspace), 'sessions' (past Claude conversations), 'stats' (token/cost usage), 'settings', or 'shortcuts'. Use when the human asks to see what is running, or when you want to surface the fleet you just spawned. These were keyboard-only before, so an agent could arrange panes and author UI but could not open the surface listing its own siblings.",
    inputSchema: {
      type: 'object',
      properties: {
        overlay: {
          type: 'string',
          enum: ['agents', 'sessions', 'stats', 'settings', 'shortcuts', 'close'],
          description: "Which overlay to open. 'agents' is the radar. Pass 'close' to dismiss whatever is open — if you raised an overlay over the human's work, put it back down.",
        },
      },
      required: ['overlay'],
    },
  },
  {
    name: 'workspace.layout.frame',
    description:
      "Move the Home map camera, eased, onto one subject: paneId (an agent's card), cardId (the map card carrying that Needs-you judge card), group (+ projectId when the group name exists in more than one project; a 409 lists the candidate projectIds), projectId alone (the project), or nothing (the whole map, like Fit). With zoom omitted it fits the subject; zoom 'far' | 'mid' | 'near' (0.3 / 0.6 / 1.0) or a number centres the subject at that uniform scale. focus:true dims everything but the subject and the traces touching it to 25 % and holds through preview-panel changes until {clearFocus:true}, the next frame, Esc or a click on empty map. Resolves when the move STARTS with { durationMs, camera, subject }; wait durationMs before the next beat (it is 0 under reduced motion). 404: the subject is not on the map; 409: the Home map is not showing. A human wheel or drag cancels a move in progress.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id: the subject on its own, or the project a group or pane is looked up in.' },
        group: { type: 'string', description: 'Group name (case-insensitive), e.g. Leads.' },
        paneId: { type: 'string', description: "An agent pane: frames its card." },
        cardId: { type: 'string', description: 'A judge card id: frames the map card that carries it (the Needs-you item).' },
        zoom: { description: "'far' | 'mid' | 'near', or a number in [0.1, 3]. Omit to fit the subject.", oneOf: [{ type: 'string', enum: ['far', 'mid', 'near'] }, { type: 'number' }] },
        durationMs: { type: 'number', description: 'Move duration, 0..5000 (default 900).' },
        easing: { type: 'string', enum: ['ease-in-out', 'ease-out', 'ease-in', 'linear'], description: 'Default ease-in-out.' },
        focus: { type: 'boolean', description: 'Spotlight the subject (everything else at 25 %).' },
        clearFocus: { type: 'boolean', description: 'Clear the spotlight only; the camera does not move.' },
      },
    },
  },
  {
    name: 'workspace.agents.list',
    description:
      "List every Claude and Codex agent pane, archived ones included (`archived: true`; filter with `archived`). Address a pane by `paneId`: it never changes. `sessionId` is its current PTY id (re-minted by a restart, sleep/wake, unarchive or account move; old ids keep resolving). `isSelf` marks your own pane. `liveness`: 'live' | 'exited' | 'stuck' (up but owns no conversation: a picker, a trust prompt) | 'unknown' (booting, asleep, archived), with `livenessDetail`. DO NOT queueInput to an `exited` or `stuck` pane: relaunch it, or pick another. `state` says what it is doing: starting | queued | working | blocked | awaiting | idle | monitoring | asleep | unknown | gone (`queued` = the live-agent budget is full and it starts by itself; `monitoring` = at its prompt with a background task or wakeup). `needs`: 'trust-folder' (with `folder`) or 'sign-in' when a pane sits on a setup screen only the human can clear; it is on their Needs-you list already, so wait and do not resend its brief. A recent `lastHumanInputAt` means a human is typing there: don't queue into it. `lead` and `leadVia` say whether a pane is a lead; the automatic `role` 'Agent' never does. Also `kind`, `tabId`, `projectId`, `project`, `group`, `cwd`, `title`, `displayName`, `role`, `lastAgentOutputAt`, `lastActivityAt`, `idleForMs` (age never proves completed work) and, for Claude, `accountProfileId`, `accountSource` ('observed' | 'pinned') and `accountLabel`. Large fleets: filter with `project`, `group`, `state`, `query` and pass `compact: true` (one line per agent; see `columns`); `total` and `matched` count. One pane by name: workspace.agents.find. A lead may queueInput the agents it spawned or delegated to (the first brief, follow-ups, verdict relays). Do not type into an established agent you do not own (your lead, a sibling, another lead's worker) unless the user explicitly directs it for that pane. (See workspace.agents.queueInput.) Unlike claude.listActiveProcesses (every claude process on the machine), these are panes you can send input to.",
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project name (case-insensitive) or project id.' },
        group: { type: 'string', description: 'Tab group, e.g. Frontend (case-insensitive).' },
        state: {
          description: 'One state or several: starting, working, blocked, awaiting, idle, monitoring, asleep (no agent running; it resumes its own conversation when revealed or sent input), unknown, gone.',
          anyOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string', enum: ['starting', 'working', 'blocked', 'awaiting', 'idle', 'monitoring', 'asleep', 'unknown', 'gone'] } },
          ],
        },
        query: { type: 'string', description: 'Case-insensitive substring over name, role, title, project, group, cwd and ids.' },
        compact: { type: 'boolean', description: 'One text line per agent (see `columns` in the result). Use at fleet size: ~130 chars per pane.' },
        archived: { type: 'string', enum: ['include', 'exclude', 'only'], description: "Archived panes: 'include' (default), 'exclude' or 'only'." },
      },
    },
  },
  {
    name: 'workspace.providers',
    description:
      "Which agent PROVIDERS can actually take work right now, so a review is never routed into a fleet that cannot receive it. Returns one row per provider ('claude', 'codex') with `panes` (how many exist), `deliverable` (how many can be reached), `byLiveness` (live / exited / stuck / unknown counts — see agents.list `liveness`), `available`, a one-sentence `reason`, and `retryAt` when a quota window is holding it back. A quota window expires BY THE CLOCK: the provider re-enables itself, nobody has to clear a flag. `route` answers where to send the next assignment: `{ provider, reason }`, or `provider: null` when no provider can take work — queue or escalate then, never send anyway. Pass `prefer` to ask for one; the reason says whether you got it and, if not, why it was skipped. Use this BEFORE routing a review or delegation to a provider's panes.",
    inputSchema: {
      type: 'object',
      properties: {
        prefer: { type: 'string', enum: ['claude', 'codex'], description: 'The provider you would rather use; honoured only if it is available.' },
      },
    },
  },
  {
    name: 'workspace.agents.promoteLead',
    description:
      "Make an existing agent pane a lead WITHOUT restarting it: the tab is filed under the Lead group AND the pane's identity becomes a user-sourced 'Lead' role (e.g. 'Mila Z. — Lead'), which is what Home's Leadership tile keys on and what agents.list reports as `lead:true`. Idempotent. `paneId` (or `sessionId`) from agents.list or a pane spawn; with neither, the CALLING pane promotes itself. `name` replaces the identity's person label ('PROD'); `role` overrides the role label (default 'Lead'). An explicit pane rename (renamePane) still wins for display. Refuses shell/ssh panes. Returns the new `agentIdentity`, `group`, `displayName` and `changed`.",
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'The pane to promote (layout paneId from agents.list / openClaudePane).' },
        sessionId: { type: 'string', description: 'Alternative: the PTY sessionId of the pane.' },
        name: { type: 'string', description: "Optional new person label for the identity ('PROD' → 'PROD — Lead')." },
        role: { type: 'string', description: "Optional role label, default 'Lead' ('PROD Lead')." },
      },
    },
  },
  {
    name: 'workspace.agents.lastMessage',
    description:
      "Read what an agent pane said last: the LATEST assistant message text of its Claude/Codex transcript (it can be mid-turn text, not a final reply), `timestamp` (epoch ms), `turnEnded` (true when the transcript records the turn as finished — end_turn/turn_duration for Claude, task_complete/turn_aborted for Codex; false while it is running or a newer prompt is unanswered; null if no turn is visible), `turnStartedAt`, and `fromCurrentTurn` (false means the text predates the latest prompt — it is NOT the answer to it). Long messages keep their END (`truncated`, `totalChars`). Read-only: it never types into the pane. Use it to collect verdicts and reports instead of parsing transcript files, but treat the text as the requested report only when `turnEnded` and `fromCurrentTurn` are both true (and it names the candidate you asked about). `found: false` with a `reason` when the pane has no transcript yet.",
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'The pane (preferred: it never changes), from workspace.agents.list.' },
        sessionId: { type: 'string', description: 'Or any PTY sessionId the pane has had.' },
        maxChars: { type: 'number', description: 'Maximum characters of message text to return (default 4000, max 100000). The tail is kept.' },
        host: { type: 'string', description: "Only when your build lists workspace.link.*: read a pane on a linked Workspace (its `last-message` grant): the link's name or id, with `paneId` from workspace.link.peers. At most 4 000 characters, redacted there." },
      },
    },
  },
  { name: 'workspace.graph.obligations', description: 'Durable coordinated follow-up assignments, ACK/checkpoint deadlines and stall visibility. No native wake claim. Register a NEW lifecycle referencing historical run/node; exact producer/reviewer PTY IDs, candidate and attempt required. Explicit FAIL queues repair, REPAIRED queues re-review, PASS queues lead integration, INTEGRATED completes. ACK is not completion. Read status with action=status; add obligationId to retrieve retained full evidence. Never infer results from titles or report-file changes.', inputSchema: { type: 'object', properties: { action: { enum: ['status','register','acknowledge','checkpoint','result','recover','pause','resumeTracking','cancel'] }, id: { type: 'string' }, parentRunId: { type: 'string' }, parentNodeId: { type: 'string' }, replacementPtyId: { type: 'string' }, producerPtyId: { type: 'string' }, reviewerPtyId: { type: 'string' }, candidate: { type: 'string' }, attempt: { type: 'string' }, obligationId: { type: 'string' }, eventId: { type: 'string' }, kind: { enum: ['FAIL','PASS','REPAIRED','INTEGRATED'] }, evidence: { type: 'string' }, nextCandidate: { type: 'string' }, nextAttempt: { type: 'string' }, ackTimeoutMs: { type: 'number' }, checkpointTimeoutMs: { type: 'number' } }, required: ['action'] } },
  {
    name: 'workspace.agents.interrupted',
    description:
      "Agents whose turn a Workspace restart cut off: Claude transcripts ending in a tool call or tool result with no final reply, Codex rollouts with no task_complete, and graph nodes briefed before the restart with no report since. Lists them by default (paneId, sessionId, title, reason, cutAt, the graph node when it is one, and what the last Continue did). With `continue` (pane ids, or 'all') and `apply:true` it asks each to continue ('Workspace restarted at HH:MM while you were mid-turn; continue where you left off (last tool: X).') through the pane's draft inbox — typed ONLY into an untouched composer; a pane anyone typed in is parked behind the pane's message chip (status 'parked') for the human to deliver; one still being delivered (the agent is booting, or a key landed mid-delivery) comes back 'queued' and lands on its own; graph nodes go through workspace.graph.resume instead (when your build lists it). A pane bound to a scheduled or on-demand perma agent is its supervisor's (never listed, never continued); while any other message is already on its way into a pane, Continue is refused (status 'refused') because that message takes the turn. Never types into a working pane, never twice, never blocks on a pane. Without `apply`, `continue` is a dry run listing what would be continued. Graph runs are recovered on their own after a restart (`runs` says what was resumed). The workspace does this itself after every restart unless the human turned auto-continue off in Settings — four at a time, 5 s apart; `continuing` lists the panes it is still on its way to, and what is left in `agents` afterwards needs a human (refused, or held behind a draft). Don't continue a pane that is in `continuing`.",
    inputSchema: {
      type: 'object',
      properties: {
        continue: { description: "Pane ids to continue, or 'all'.", anyOf: [{ type: 'string', enum: ['all'] }, { type: 'array', items: { type: 'string' } }] },
        apply: { type: 'boolean', description: 'Default false (list / dry run). Set true to type.' },
      },
    },
  },
  { name: 'workspace.agents.inbox', description: "Messages waiting at a pane. YOUR OWN pane (no paneId, or your own): you get every waiting message whole, in `messages`, and Workspace counts them delivered to you (your \"message waiting\" badge clears; a later one waits again). Another pane: its parked queue, as its sender sees it — messages queueInput could not type because a human is at that pane, each with its position, when it was parked, and when the idle countdown types it (redeliverAt), or why it never will (a draft in the composer, or the human chose Keep parked); nothing is taken. Read this instead of resending a message that came back `parked`. To take back a message YOU sent that is still waiting (instead of queueing an \"ignore that\" behind it), pass `withdraw` with its interactionId: it leaves the inbox untyped and its interaction reads `withdrawn`. Refused if you are not its sender, or once it is with the agent (being typed, or handed to its hook).", inputSchema: { type: 'object', properties: { paneId: { type: 'string', description: 'The pane (preferred: it never changes). Omit it to read your own.' }, sessionId: { type: 'string', description: 'Or any PTY session id the pane has had.' }, withdraw: { type: 'string', description: 'The interactionId of a waiting message you sent: take it back.' }, reason: { type: 'string', description: 'With withdraw: why, in a few words (recorded on the interaction).' } } } },
  { name: 'workspace.agents.interactions', description: 'Read recorded agent messages and handoffs across projects. Delivery is not completion. Use id for any receipt, taskId/target/status to filter, or before (the previous nextCursor) and limit to page all history, including migrated archives. Returned interaction IDs are the replyTo values for queueInput messages; replies to established agents you do not own go through your own report, an agreed file or the memory pull inbox, not their terminal, unless the user explicitly directs it for that pane.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, before: { type: 'string' }, limit: { type: 'number', minimum: 1, maximum: 1000 }, taskId: { type: 'string' }, target: { type: 'string' }, status: { type: 'string', enum: ['pending', 'delivered', 'failed', 'uncertain'] }, archived: { type: 'boolean' } } } },
  {
    name: 'workspace.agents.role',
    description:
      "The ROSTER: who holds a role right now, and how to take one. A role is a property of the WORK ('the reviewer', 'Release Integrator'); a sessionId is a property of a process, and processes rotate, are suspended and die. On 21 Sep a lane sat blocked 2h15m on rulings owed by a retired pane, ten finished patches queued behind an integrator whose pane had vanished overnight, and one ruling was sent three times to three successive panes — every one of those is a role addressed as a process.\n\nNo args: list every role the workspace can name — each open lane's owner/reviewer/integrator, plus the claimed workspace roles — with the pane holding it and whether that pane is `live`. A role whose holder is gone shows `live: false`, and that is the fleet's own missing-persons list.\n\n`resolve: '<address>'` answers who holds one, without sending anything.\n\n`claim: '<role>'` takes a role for YOUR pane. Use it for a role no lane names (a release integrator, a PM) and when you SUCCEED a pane that is gone. Pass `handoff` — the file a successor reads to take over — and it is kept for whoever follows you, so the next holder inherits the pointer rather than your silence. A role whose holder is still LIVE is refused (409): a role is handed over, or taken over when its holder is gone, never seized from a working agent. `release: true` hands yours back.\n\nA lane's cast lives in the lane record; claim is for the roles that have nowhere else to live.",
    inputSchema: {
      type: 'object',
      properties: {
        claim: { type: 'string', description: "Take this role for your pane, e.g. 'Release Integrator'. Normalized, so 'the release integrator' and 'Release_Integrator' are one role." },
        release: { type: 'boolean', description: 'With `claim` (or `role`): hand that role back instead of taking it. Only its holder may.' },
        role: { type: 'string', description: 'The role to release, when releasing.' },
        resolve: { type: 'string', description: "Ask who holds an address — 'the reviewer', 'integrator of 180/fleet-continuity', 'lane:180/x#owner' — and get their paneId + sessionId, or a named vacancy with the last holder and its handoff." },
        handoff: { type: 'string', description: 'With `claim`: the FILE a successor reads to take this role over (a path, never the handoff text). Kept across successors.' },
        announce: { type: 'string', description: "With `claim`: where a vacancy and its successor are announced — usually 'tmp/orchestrator-inbox/INBOX.md'." },
        paneId: { type: 'string', description: 'Claim on behalf of another pane (default: your own).' },
      },
    },
  },
  {
    name: 'workspace.agents.find',
    description:
      "Find agent panes by title, name or any id, WITHOUT the fleet-sized agents.list. Returns at most 10 compact rows `{sessionId, paneId, name, title, group, projectId, kind, archived}` plus `matched`. `title`/`name` match case-insensitively as substrings of the pane name, title or tab title; `paneId`/`id` match exactly any of the pane's ids (PTY session, pane, Claude/Codex conversation). Pass the row's `sessionId` (or `paneId`) to workspace.agents.queueInput.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: "Part of the pane's name or title, e.g. 'BigLead' or 'Jules D.'" },
        name: { type: 'string', description: 'Same as title.' },
        paneId: { type: 'string', description: 'Exact pane id (or any other id of the pane).' },
        id: { type: 'string', description: 'Exact id of any kind: PTY session, pane, Claude or Codex conversation.' },
        project: { type: 'string', description: 'Project id to narrow to.' },
      },
    },
  },
  {
    name: 'workspace.agents.queueInput',
    description:
      "Type a prompt into another agent's pane (its PTY plus a discrete Enter), labelled from you. Target: `paneId` (preferred), any `sessionId` the pane has had, or `role`. DRAFT SAFETY: queueInput is draft-safe. It types into an agent's composer only if the human hasn't typed there since the agent's last output. Otherwise the message is parked (the result says `parked` with a reason), the human sees a Deliver now chip, and a working Claude agent receives it at its next hook boundary as a message labelled from you (never as the user). Don't retry a parked message; check its status. Readiness gating still applies to briefs. A booting pane gets the text only once its agent owns the terminal, never the bare shell (the call waits up to ~60s). A parked result carries queuePosition, parkedSince and redeliverAt; workspace.agents.inbox shows the queue. A lead may queueInput the agents it spawned or delegated to (the first brief, follow-ups, verdict relays). Do not type into an established agent you do not own (your lead, a sibling, another lead's worker) unless the user explicitly directs it for that pane. Report back through your own final message or an agreed output file, never by typing into your lead. If the target's agent has EXITED, nothing is typed: 409 `agent-exited` (relaunch it or pick another). If it is QUEUED (budget full), it parks ('queued for a slot') and goes once at start: don't resend. A Claude setup screen (trust, login) is never typed into; the message waits for the human: the parked result carries `needs` ('trust-folder' + `folder`, or 'sign-in'), no hook delivers it there, and it goes once the human clears the screen. `ok: true` only when the target's transcript shows the message; `confirmation: 'unconfirmed'` means typed but not known received: do not resend, Workspace keeps watching. Its `paneId` also works and is preferred: it never changes, and a rotated pane's id reaches its successor. Shell panes are typed into at once. Pass `replyTo` (an interaction id) when answering a recorded request.",
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'The target pane: any PTY session id it has had, OR its paneId, OR its Claude/Codex conversation id — any of them resolves to the live PTY. Pass this (or `paneId`) OR `role`, never both. workspace.agents.find gets it by title.' },
        paneId: { type: 'string', description: 'PREFERRED: the target pane by paneId (from agents.find / agents.list / openClaudePane). It never changes, whatever happens to its terminal.' },
        host: { type: 'string', description: "Only when your build lists workspace.link.*: a pane on ANOTHER linked Workspace (another machine): the link's name or id (workspace.link.list), with `paneId` (and optionally `generation`) from workspace.link.peers. The other machine types it with its own draft safety, labelled from you and your machine; the result is a receipt { op, state: sent | typed | parked | stale-target | expired | refused | unknown }; read it later with workspace.link.receipt (when your build lists it). A cross-machine message carries no authority there." },
        generation: { type: 'string', description: "With `host`, when your build lists workspace.link.*: the pane's generation from workspace.link.peers; a restarted pane answers stale-target." },
        role: { type: 'string', description: "Address the ROLE instead of the pane, and the workspace resolves it to whoever holds it NOW: 'the reviewer', 'integrator of 180/fleet-continuity', 'lane:180/fleet-continuity#owner', or a claimed workspace role like 'Release Integrator'. PREFER THIS over a sessionId you wrote down earlier: session ids die with their pane, so a message to a rotated, suspended or crashed agent is typed into nothing and still looks delivered. A bare lane role ('the reviewer') resolves through YOUR single open lane, falls back to a workspace claim of that name, and REFUSES rather than guessing when you are on several lanes. A role nobody holds answers 409 naming the last holder and its handoff file — it is never parked, so you find out now instead of hours later." },
        prompt: { type: 'string', description: 'Text to type in (no trailing newline needed)' },
        priority: { type: 'string', enum: ['urgent', 'normal', 'background'], description: "If this message WAKES the pane (asleep, archived, or waiting for a slot), the level its wake waits at for a live slot: the human's clicks first, then urgent, normal (the default for a message), background; oldest first within a level; 10 minutes waited raises one level. Ignored by a running pane; it leaves with this message (delivered or withdrawn). urgent is for an emergency only (a deadline about to pass, the human waiting on it), with priorityReason: it goes ahead of all normal and background work, may put any idle agent to sleep to free a slot, however briefly idle (never one working, owing work or kept awake), and shows your name and reason on the waiting pane. Not kept across a Workspace restart." },
        priorityReason: { type: 'string', description: "Why (required for urgent): one short line, e.g. 'deadline 14:00Z' or 'the human\'s ask'." },
        interactionKind: { type: 'string', enum: ['message', 'delegation', 'review', 'reply'], description: 'Explicit handoff intent for the interaction map' },
        replyTo: { type: 'string', description: 'Original interactionId when replying to that request; delivery does not mean the assignment is complete' },
        continuesTask: { type: 'string', description: "With interactionKind delegation or review: the taskId (from an earlier queueInput result, `T-` + 6 characters) this brief CONTINUES: a retry, a correction or a follow-up on the same work. It stays one task and one row in Work. Ignored unless that task is one you have open on this pane." },
        replacesTask: { type: 'string', description: 'With interactionKind delegation or review: the taskId this brief takes the PLACE of. The old task closes as replaced when this one is delivered; nothing is deleted. A brief that only adds work must not pass it.' },
        founderQuote: { type: 'string', description: "VERIFIED RELAY: pass this whenever you pass on a decision the user gave YOU. It is one or more COMPLETE sentences of one of the user's prompts, exactly as they typed them in YOUR pane during your current conversation (at most 2,000 characters; only runs of whitespace may differ, and the last sentence's closing mark may be left off). A part of a sentence is refused: it can drop a condition the user set. Workspace checks it against its own record of what the user typed there and, when it matches, hands the target your message with those sentences marked as verified by Workspace (and as an excerpt when the prompt said more): the target may then treat them as the user's go for exactly what they say. Your pane is the one your pane token proves, never a claimed id. A quote that does not match (a paraphrase, an edit, words from another pane or another agent, words from before /clear, /resume, a restart of your agent or of Workspace, or a prompt Workspace could not bind to the user's own Enter) is REFUSED with 422 and nothing is sent: it never falls back to an ordinary message. Claude targets only; it arrives through the target's hooks, never typed. It cannot pass on credentials, passwords, payments or spending: those stay with the user. Only in builds that keep a record of what the user types: in a build without verified relays the quote is ignored, the message goes as an ordinary one (no go from the user), and the answer says founderQuote: 'ignored'." },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'workspace.link.list',
    description: "529: this Workspace's links to Workspaces on the founder's other machines (a Windows PC, another Mac): name, state (connected | unreachable + reason | revoked), last seen, what this machine grants each (message, presence, last-message, shared projects), the live pairing code's status, and the authorized_keys line(s) the other machine needs to reach this one over ssh (`forcedCommand: true`). No key material.",
    inputSchema: { type: 'object', properties: { forcedCommand: { type: 'boolean', description: 'Also return the authorized_keys line(s) for THIS machine (paste on the machine whose sshd answers; the key at the end is the dialling machine\'s own public key).' } } },
  },
  {
    name: 'workspace.link.pair',
    description: "529: link this Workspace with another one of the founder's own machines. On the ANSWERING machine call it with no arguments: it shows a one-time 9-character code (10 minutes, 3 tries) to its human and returns it. On the DIALLING machine call it with that `code` and `reach` ('ssh user@host' or 'ssh host:port'; the founder's own ssh key, the forced command installed on the other side, see workspace.link.list({ forcedCommand: true })). Both humans then see six words on their own screens and confirm they match; nothing is linked without both. Pins are permanent; a later key change is `identity-changed`, never a silent re-pair.",
    inputSchema: { type: 'object', properties: { code: { type: 'string', description: 'The code the other machine shows (dialling side only).' }, reach: { type: 'string', description: "'ssh user@host[:port]' (dialling side only)." } } },
  },
  {
    name: 'workspace.link.peers',
    description: "529: the linked Workspace's shared projects and their agents (name, role, state, title, paneId, generation), as its `presence` grant allows. Use a paneId (+ generation) with workspace.agents.queueInput({ host, paneId }) or workspace.agents.lastMessage({ host, paneId }). An unshared project never appears.",
    inputSchema: { type: 'object', properties: { host: { type: 'string', description: "The link's name or id (workspace.link.list)." } }, required: ['host'] },
  },
  {
    name: 'workspace.link.selectProjects',
    description: "529: what THIS machine shares with a linked Workspace: `projects` (ids here; the peer may see them and message their agents) and the switches `message`, `presence`, `lastMessage`. Narrowing takes effect at once; sharing a project or turning a switch on asks this machine's human first (a card) and fails with `declined-here` if they say no.",
    inputSchema: { type: 'object', properties: { link: { type: 'string' }, projects: { type: 'array', items: { type: 'string' } }, message: { type: 'boolean' }, presence: { type: 'boolean' }, lastMessage: { type: 'boolean' } }, required: ['link'] },
  },
  {
    name: 'workspace.link.receipt',
    description: '529: the receipt of a message sent with queueInput({ host }): queued | sent | typed | parked | stale-target | expired | refused | unknown (an effect the other machine cannot vouch for; never resent by Workspace), with the reason.',
    inputSchema: { type: 'object', properties: { op: { type: 'string' } }, required: ['op'] },
  },
  {
    name: 'workspace.link.connect',
    description: "529: (re)connect a link now, or set where THIS machine dials it with `reach` ('ssh user@host[:port]'; the side that answered at pairing learns the other's ssh host key over the live link and pins it).",
    inputSchema: { type: 'object', properties: { link: { type: 'string' }, reach: { type: 'string' } }, required: ['link'] },
  },
  {
    name: 'workspace.link.revoke',
    description: '529: end a link here, at once: the connection drops, its outbox fails `peer-revoked`, what it may do here is cleared. The other side clears at its next connect. Pair again to link again.',
    inputSchema: { type: 'object', properties: { link: { type: 'string' } }, required: ['link'] },
  },
  {
    name: 'workspace.daily.add',
    description:
      "Append a line to the HUMAN's personal daily log (their human day-tracker, separate from project tasks). Use to auto-capture something you shipped/finished FOR them — defaults to today, pre-ticked done (e.g. 'Shipped the HTML→PDF export'). Be concise and outcome-oriented (what got done, not how). Set done:false to leave them a to-do instead. This is the human's reflection surface — only log real, user-visible accomplishments, not routine steps.",
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The accomplishment / item, concise.' },
        done: { type: 'boolean', description: 'Default true (logged as done). false = a to-do for them.' },
        date: { type: 'string', description: 'YYYY-MM-DD; defaults to today.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'workspace.agents.notify',
    description:
      "PUBLIC: an ntfy topic is readable by anyone who knows its name, so never send work, data, paths, names or secrets; on this machine use workspace.toast (the human) or workspace.agents.queueInput (an agent). Send a CROSS-MACHINE notification via ntfy. Unlike toast (local) and queueInput (a pane on THIS machine), this POSTs a message to an ntfy topic so an agent or human subscribed on ANOTHER machine receives it. Topic resolves from the explicit `topic` arg, else the calling project's configured ntfy topic. Use for hand-offs between machines ('build done on gpu-box', 'need input on the prod migration'). Subscribe elsewhere with `ntfy subscribe <topic>` or the ntfy app.",
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Body of the notification.' },
        title: { type: 'string', description: 'Optional title.' },
        topic: { type: 'string', description: 'ntfy topic. Defaults to the project\'s configured topic.' },
        priority: { type: 'number', description: 'Optional ntfy priority 1-5.' },
        server: { type: 'string', description: 'Optional ntfy server (default https://ntfy.sh).' },
      },
      required: ['message'],
    },
  },
  {
    name: 'workspace.guide',
    description:
      "The agent handbook shipped with this Workspace: how to work here as each role. No arguments returns the index; `role` returns that role's guide ('everyone' | 'lead' | 'worker' | 'checker' | 'monitor' | 'secretary'); `role` + `section` returns one `##` section of it (a heading, case-insensitive; a prefix works), so you load only what you need. Each result lists the role's `sections`. A pane Workspace spawns already received its role's guide with its first brief; read 'everyone' for the rules every agent follows.",
    inputSchema: {
      type: 'object',
      properties: {
        role: { type: 'string', enum: ['everyone', 'lead', 'worker', 'checker', 'monitor', 'secretary'], description: 'Which role guide. Omit for the index.' },
        section: { type: 'string', description: "One `##` section of the role's guide, by heading (e.g. 'Deliver', 'Verdict'). Needs `role`." },
      },
    },
  },
  {
    name: 'workspace.toast',
    description:
      "Push a notification to the workspace's bottom-right toast stack. Use this for an outcome the human needs to notice (a meaningful result, an error), not routine agent status, not as a required step after writing a file, and never for an ask or a decision: a plain toast fades and is not an ask; those go to workspace.tasks.escalate, whose `surfaced` result says where the ask went (only 'needs-you' is in front of the human). Severity 'info' (default) for informational notices, 'warn' for attention, 'error' for failures. Auto-dismisses after ttlMs (default 5000); pass 0 to make it stick until clicked.",
    inputSchema: {
      type: 'object',
      properties: {
        notificationKind: { type: 'string', enum: ['routine', 'question', 'permission', 'failure'], description: 'Intent, not severity. Routine agent status routes to recorded coordinator/history. Human-only decisions use tasks.escalate.' },
        incidentId: { type: 'string', description: 'Origin-local ID for the same incident; keep it on retries. Matching IDs across agents do not prove forwarding.' },
        title: { type: 'string', description: 'Headline, one line' },
        detail: { type: 'string', description: 'Optional second line, ~500 chars max' },
        severity: { type: 'string', enum: ['info', 'warn', 'error'] },
        ttlMs: { type: 'number', description: 'Auto-dismiss after ms; 0 = sticky' },
      },
      required: ['title'],
    },
  },
  {
    name: 'workspace.openSshPane',
    description:
      "Spawn a new SSH pane that connects to a remote host. Use this to attach to agents/shells running on other machines — the workspace's local SSH config and keys handle auth. Pass `target` (user@host or an ~/.ssh/config alias) and optionally a `remoteCommand` (e.g. 'claude --resume <id>' to land directly in a specific remote conversation, 'tmux a' to attach to a session, etc.). When omitted, an interactive remote shell is spawned (with -t).",
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'user@host or ssh-config alias' },
        remoteCommand: { type: 'string', description: 'Optional command to run on the remote' },
        projectId: { type: 'string', description: 'Optional — defaults to current project' },
        title: { type: 'string', description: 'Optional tab title' },
      },
      required: ['target'],
    },
  },
  // ── Plan files ────────────────────────────────────────────────────
  {
    name: 'workspace.getPlan',
    description: 'Read the PLAN.md of a project. Returns {path, exists, content}.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
    },
  },
  {
    name: 'workspace.setPlan',
    description: 'Replace the PLAN.md of a project with the given content. Creates the file if missing.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['projectId', 'content'],
    },
  },
  // ── Projects ──────────────────────────────────────────────────────
  {
    name: 'workspace.createProject',
    description: "Create a new workspace project (domain). Provide name and optionally projectPath, parentId, icon. Returns the new project's id. A git worktree of an open project's repository is NOT a new project: the reply is that project (`existing: true`, `worktreeOf`) and nothing is created; open panes with its id and `cwd` set to the worktree. `separate: true` creates one anyway: only when the human asked for a separate project.",
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        projectPath: { type: 'string', description: 'Absolute filesystem path' },
        parentId: { type: 'string' },
        icon: { type: 'string' },
        separate: { type: 'boolean', description: 'Create a project even for a git worktree of an open project. Only when the human asked for one.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'workspace.scanForProjects',
    description: 'Scan a directory (default: the Work folder in the home directory, max depth 3) for plausible projects. Returns candidates with markers (.git, CLAUDE.md, package.json, etc.). Use before workspace.createProject to bulk-import.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Optional root path; default: the Work folder in the home directory' },
        maxDepth: { type: 'number', description: 'Max recursion depth; default 3, at most 6' },
      },
    },
  },
  // ── Timeline ──────────────────────────────────────────────────────
  {
    name: 'workspace.getTimeline',
    description: 'Aggregated cross-project timeline: task created/completed events + PLAN.md dated items + plan-edited markers. Returns past+future events with project context.',
    inputSchema: {
      type: 'object',
      properties: {
        pastDays: { type: 'number', description: 'Window of past events (default 14)' },
        futureDays: { type: 'number', description: 'Window of future plan items (default 30)' },
      },
    },
  },
  // ── Git status ────────────────────────────────────────────────────
  {
    name: 'workspace.getGitStatus',
    description: 'Get current git status of a project: {branch, ahead, behind, dirtyCount, state}. Cached 15s; pass force=true to bypass.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        force: { type: 'boolean' },
      },
      required: ['projectId'],
    },
  },
  // ── Railway ───────────────────────────────────────────────────────
  {
    name: 'workspace.railway.listProjects',
    description: 'List every Railway project the configured API token can see, with services + environments. Used to build a picker before calling workspace.railway.link. Requires the user to have set their Railway API token in the workspace settings.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.railway.link',
    description: "Link a workspace project to a Railway service. Pass project + service + (optional) environment ids. Pass null values to clear an existing link. Get the ids from workspace.railway.listProjects.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Workspace project id' },
        railwayProjectId: { type: 'string' },
        railwayServiceId: { type: 'string' },
        railwayEnvironmentId: { type: 'string' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'workspace.railway.getStatus',
    description: 'Latest deployment status for the Railway service linked to a workspace project. Returns {status, deployedAt, url} or null when unlinked.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
    },
  },
  // ── Claude process control ────────────────────────────────────────
  {
    name: 'workspace.claude.listActiveProcesses',
    description:
      "List every currently-running `claude` CLI process on the user's machine, with PID, ppid, cwd, and (when resolvable) the .jsonl conversation id it has open (never its command line). Used to find chats running outside the workspace (in iTerm etc.) so an agent can migrate them in.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.claude.killProcess',
    description:
      'SIGTERM a claude process by PID. Use after migrating its conversation into the workspace (spawn a new pane with `--resume <id>` first; kill the old one second).',
    inputSchema: {
      type: 'object',
      properties: {
        pid: { type: 'number', description: 'Process id from listActiveProcesses' },
      },
      required: ['pid'],
    },
  },
  {
    name: 'workspace.claude.attach',
    description:
      "Reuse the canonical pane of a Workspace-owned provider process. External/unattributed live writers are refused: stop explicitly before using resumeSessionId. Never kills or clones the original process.",
    inputSchema: {
      type: 'object',
      properties: {
        pid: { type: 'number', description: 'Process id from listActiveProcesses' },
        projectId: { type: 'string', description: 'Workspace project to host the new pane. If omitted, the workspace picks by cwd-prefix match.' },
        projectName: { type: 'string', description: 'Alternative to projectId: name an existing project. Created if missing (requires projectPath).' },
        projectPath: { type: 'string', description: 'Only used when projectName is set and the project must be created.' },
        killOriginal: { type: 'boolean', description: 'Compatibility field only; attach never kills or clones a live writer.' },
      },
      required: ['pid'],
    },
  },
  {
    name: 'workspace.claude.attachMany',
    description:
      'Batch canonical reuse for Workspace-owned provider processes. Does not move projects or kill originals; external/unattributed writers are skipped. Returns a read-only plan when dryRun is true.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'object',
          properties: {
            cwdContains: { type: 'string' },
            domainId: { type: 'string', description: 'Limit to processes already matched to this workspace project.' },
            excludeWorkspace: { type: 'boolean', description: 'Default true. Workspace-hosted panes are already "attached" — re-attaching them is a no-op.' },
          },
        },
        target: {
          type: 'object',
          properties: {
            projectId: { type: 'string' },
            projectName: { type: 'string' },
            projectPath: { type: 'string' },
            initialColor: { type: 'string', description: 'One of: amber, sage, rose, teal, slate, brick, ochre, moss, plum, cream, terracotta, olive.' },
            initialIconDetect: { type: 'boolean', description: 'Run the icon scanner on the new project after creation.' },
          },
        },
        killOriginals: { type: 'boolean' },
        dryRun: { type: 'boolean', description: 'Return the plan without executing.' },
      },
      required: ['filter', 'target'],
    },
  },
  {
    name: 'workspace.projects.setColor',
    description: 'Set a project\'s color from the 12-color palette. Pass null to clear. Palette: amber, sage, rose, teal, slate, brick, ochre, moss, plum, cream, terracotta, olive.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        colorId: {
          type: ['string', 'null'],
          description: 'One of the 12 palette ids, or null to clear.',
        },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'workspace.projects.detectIcon',
    description: "Re-run the workspace's project-icon scanner. Looks at conventional paths (assets/icon.*, resources/icon.*, public/favicon.*, etc.) and persists the first match as the project's iconDataUrl. Returns ok=false if nothing was found.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'workspace.projects.setIcon',
    description: "Set a project's icon from a specific image file path (PNG/SVG/JPG/ICO/WEBP, <256KB). Use this when the logo isn't at a conventional path the auto-scanner checks (e.g. a frontend/public/*-logo.svg). Persists it as the project's iconDataUrl.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        path: { type: 'string', description: 'Absolute path to an image file' },
      },
      required: ['projectId', 'path'],
    },
  },
  {
    name: 'workspace.projects.update',
    description: 'Generic update: name, description, projectPath, defaultPaneKind, defaultSshHost, defaultTmuxSession, muteToasts, pinOrder, isActive. Pass only the fields to change.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        name: { type: 'string' },
        description: { type: ['string', 'null'] },
        projectPath: { type: ['string', 'null'] },
        defaultPaneKind: {
          type: ['string', 'null'],
          enum: ['shell', 'claude', 'codex', 'ssh', null],
        },
        defaultSshHost: { type: ['string', 'null'] },
        defaultTmuxSession: { type: ['string', 'null'] },
        muteToasts: { type: 'boolean' },
        pinOrder: { type: 'number' },
        isActive: { type: 'boolean' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'workspace.railway.listDeployments',
    description: 'Recent deployments (newest first) for the linked Railway service. Limit defaults to 10.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['projectId'],
    },
  },
  // ── Layout / view panes ────────────────────────────────────────────
  {
    name: 'workspace.layout.openIssues',
    description:
      "Open (or refresh) an Issues view pane for a project — the issue tracker, provider-generic (GitHub via `gh` today). Splits beside the active terminal and jumps the user to it. Use when the user asks to see issues/features/bugs for a project, or to surface a tracker next to the work. Detects the GitHub repo from the project's git remote; shows a friendly empty-state if it's not a GitHub repo or `gh` isn't installed/authed.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Optional — project to show issues for. Defaults to the project matching the caller cwd.',
        },
      },
    },
  },
  {
    name: 'workspace.issues.list',
    description:
      "List a project's issues as JSON (read-only) — provider-generic, GitHub via `gh`. Use to answer questions like 'what features are open in Storefront?' (filter by label client-side) or to act on issues. Returns { ok, provider, repo, issues:[{number,title,state,labels,assignees,author,url,updatedAt}], reason? }.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional — defaults to the project matching the caller cwd.' },
        state: { type: 'string', enum: ['open', 'closed', 'all'], description: "Default 'open'." },
        force: { type: 'boolean', description: 'Bypass the 60s cache.' },
      },
    },
  },
  {
    name: 'workspace.layout.openPreview',
    description:
      "Show a local file in the workspace's Preview pane. Reuses the existing Preview pane in the chosen project (path updates in place) so successive calls don't litter tabs. Spawns a fresh Preview tab if none exists. Use this whenever you've generated, fetched, or located a file the user should see — images, PDFs, video, audio, markdown, logs, JSON, source files. Preferred over telling the user to click a path in the terminal.",
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the file. ~/ is expanded.' },
        projectId: {
          type: 'string',
          description: 'Optional — project (domain) to host the Preview pane. Defaults to the project whose path matches the caller cwd, or global tabs if no match.',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'workspace.layout.createViewPane',
    description:
      "Create a tab hosting a registered view-pane component (e.g. 'preview', 'issues'). View panes are non-terminal — they render React components fed by a JSON `viewState` you control. Use this for the rare case where you want to spawn a NEW pane even though one of the same kind already exists; otherwise prefer `openPreview` / future per-kind convenience tools that reuse.",
    inputSchema: {
      type: 'object',
      properties: {
        viewKind: { type: 'string', description: 'Registry name, including `preview` and `issues`, plus `project-pulse` and `agent-graph` where your build has Pulse and graphs.' },
        projectId: { type: 'string', description: 'Optional — defaults to global tabs.' },
        title: { type: 'string', description: 'Optional tab title (defaults to capitalized viewKind).' },
        initialState: {
          type: 'object',
          description: 'Optional initial viewState. For preview: `{path: "/absolute/path"}`. Shape is per-viewKind.',
        },
      },
      required: ['viewKind'],
    },
  },
  {
    name: 'workspace.layout.updateViewState',
    description:
      "Shallow-patch the persisted viewState of an existing view-pane leaf. Triggers a re-render. Use to update a Preview pane's path, scroll a Pulse section open where your build has Pulse, etc. tabId + paneId come from createViewPane / openPreview return values.",
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string' },
        paneId: { type: 'string' },
        patch: { type: 'object', description: 'Object merged shallowly into the current viewState.' },
      },
      required: ['tabId', 'paneId', 'patch'],
    },
  },
  {
    name: 'workspace.layout.renderComponent',
    description:
      "Author a live UI component as a workspace pane from a JSON spec — a table, dashboard, checklist, metric cards, etc. Renders themed + native (no code, pure data). Pass a `name` to make it a persistent, reopenable tool: re-calling with the same name UPDATES that pane in place (so you can fill a table live as you research, or update a tracker over days). This is how you SHOW the user structured info you've built — e.g. a competitor matrix, an SEO keyword tracker, a marketing dashboard — instead of dumping it as text. " +
      "Spec shape: { name?: string, root: UINode }. UINode types: " +
      "stack{children,item?}, row{children,align?,item?}, heading{text,level?}, text{text,muted?,mono?}, " +
      "metric{label,value,delta?,deltaUp?}, badge{text,color?}, divider, spacer{size?}, " +
      "keyValue{pairs:[{key,value}]}, list{items[],ordered?}, checklist{items:[{text,checked?}],toggleAction?}, " +
      "progress{value(0..1),label?}, table{columns[],rows[][],rowAction?}, button{label,action,accent?,params?}, link{text,path?,url?}. " +
      "Colors for badge: amber sage rose teal slate brick ochre moss plum cream terracotta olive. " +
      "Reviewing images: when the component sits beside a Gallery (the human opens both on the map), each image and its item select each other. An item is a stack/row with `item: \"<image name or its prefix>\"`, or a run between dividers whose link `path` or button `params` names the image file (e.g. params {file: \"03-search.png\"}).",
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object', description: 'The UI spec: { name?, root: UINode }.' },
        name: { type: 'string', description: 'Persistent tool name. Re-render with the same name to update in place.' },
        projectId: { type: 'string', description: 'Optional — defaults to global tabs / caller cwd project.' },
        tabId: { type: 'string', description: 'Optional — update a specific existing component pane.' },
        paneId: { type: 'string', description: 'Optional — paired with tabId to target a pane.' },
        forHuman: { type: 'boolean', description: "Default false. true = this is FOR THE HUMAN to look at (an approval, a result they must see): the workspace raises a sticky Needs-you item (\"Look at: <name>\") that opens the component when they click it (one per component name; a re-render updates it). Without it, the pane opens beside your own and they may never see it — they usually work in Home, which does not follow agent navigation." },
      },
      required: ['spec'],
    },
  },
  {
    name: 'workspace.layout.listComponents',
    description:
      "List the saved named components in the user's Tools shelf (the persistent library you've built for them). Use to see what tools exist before re-rendering or to remind the user what's available.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional — scope to one project; omit for all.' },
      },
    },
  },
  {
    name: 'workspace.layout.openComponent',
    description:
      "Reopen a saved component by name — re-renders it as a pane from its stored spec (or focuses the existing one). Use when the user says 'open my SEO tracker' or you want to resurface a tool you built earlier. Then update it with renderComponent (same name). By default this is FOR THE HUMAN (`forHuman` true): a sticky Needs-you item (\"Look at: <name>\") links to it until they open it; their view is not switched. Pass forHuman:false only to reopen a tool for your own use.",
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        projectId: { type: 'string', description: 'Optional — defaults to global.' },
        forHuman: { type: 'boolean', description: 'Default true: raise a Needs-you item for the human that opens it. false = reopen quietly.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'workspace.layout.listViewKinds',
    description:
      'Available view-pane kinds. Use to discover what `createViewPane` can spawn (preview, issues, …) and what shape their `viewState` expects.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.layout.listTabs',
    description:
      "List every tab the user has open, with enough metadata to identify it: tabId, projectId, title, color, the active pane's kind / cwd / claudeSessionId. Filterable by `projectId` (omit for all, pass null for global/unassigned tabs) and `query` (case-insensitive substring across title, userTitle, cwd, claudeSessionId). Use this BEFORE `activateTab` to find the right tab when the user says something like 'switch to my Telegram tab' — match on title/cwd, then activate.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Filter to a single project. Omit for all projects; pass null for global/unassigned tabs.',
        },
        query: {
          type: 'string',
          description: 'Case-insensitive substring; matches title, userTitle, cwd, claudeSessionId across all panes in the tab.',
        },
      },
    },
  },
  {
    name: 'workspace.layout.renamePane',
    description:
      "Name a single PANE — how it reads in the agents radar, the sidebar and the pane header. Renaming the TAB only names the container: in a split, every agent in it inherits the tab title, so three agents working on different things show up as three identical rows in exactly the surface you use to tell them apart. Call this on yourself after you know what you are working on ('atlas: fix due-date clamp'), or on a sibling you spawned. Omit tabId/paneId to name your OWN pane. Empty title clears it.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: "Short, specific. Empty string clears the name." },
        tabId: { type: 'string', description: "Omit to target your own pane." },
        paneId: { type: 'string', description: "Omit to target your own pane." },
      },
      required: ['title'],
    },
  },
  {
    name: 'workspace.layout.renameTab',
    description:
      "Rename a tab. Omit tabId to rename YOUR OWN tab — do this when your task changes materially (you finish one piece of work and start another, you're redirected, you pick up a new issue), so the human can tell agents apart at a glance ('Fix issue #12', 'Acme competitor research'). The rename survives claude's own title updates and yields back to them once the work moves on; pass an empty title to release it immediately. Keep it under ~40 chars — the strip truncates. A tab whose only agent is a lead with a recorded role (`lead:` on openClaudePane, or promoteLead) is shown by that role; your title then reads as its last task on hover. A name the human gave wins over both.",
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'New tab title. Empty string releases the manual rename back to automatic titles.' },
        tabId: { type: 'string', description: "Tab to rename (from listTabs). Omit for the calling agent's own tab." },
      },
      required: ['title'],
    },
  },
  {
    name: 'workspace.layout.closeTab',
    description:
      'Close an entire tab and kill all its panes/agents. Use to clean up faux/duplicate/finished tabs. tabId from listTabs.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string' } },
      required: ['tabId'],
    },
  },
  {
    name: 'workspace.layout.closePane',
    description:
      'Close a single pane within a tab (the split reflows). If it was the last pane, the tab is removed. tabId + paneId from listTabs / split results.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string' }, paneId: { type: 'string' } },
      required: ['tabId', 'paneId'],
    },
  },
  {
    name: 'workspace.layout.splitPane',
    description:
      "Split an existing pane and spawn a new terminal/claude/codex/ssh pane in the new half. direction 'right' (side-by-side) or 'down' (stacked). Use to arrange info next to a working pane — e.g. split a terminal 'right' with a fresh claude, or 'down' with a shell. For view panes (e.g. preview) use createViewPane then movePane, or openPreview.",
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string' },
        paneId: { type: 'string', description: 'The pane to split.' },
        direction: { type: 'string', enum: ['right', 'down'], description: "Default 'right'." },
        kind: { type: 'string', enum: ['shell', 'claude', 'codex', 'ssh'], description: "Default 'shell'." },
        cwd: { type: 'string', description: 'Working dir for the new pane. Defaults to home.' },
        autoCommand: { type: 'string', description: 'Command typed on spawn (e.g. `claude --resume <id>`).' },
      },
      required: ['tabId', 'paneId'],
    },
  },
  {
    name: 'workspace.layout.moveTabIntoPane',
    description:
      "Move a whole tab INTO another tab as a pane (split). Dissolves the source tab and docks its content into the target. PTYs/agents keep running. 'Underpane' (stacked below) = direction 'down', placement 'after' (the default). Use to consolidate related conversations into one tab — e.g. put two Acme marketing claudes side by side or stacked.",
    inputSchema: {
      type: 'object',
      properties: {
        sourceTabId: { type: 'string', description: 'Tab to dissolve + dock.' },
        targetTabId: { type: 'string', description: 'Tab to dock INTO.' },
        targetPaneId: { type: 'string', description: 'Pane in the target to split against. Defaults to the target tab\'s active pane.' },
        direction: { type: 'string', enum: ['right', 'down'], description: "'down' = underpane (default), 'right' = side-by-side." },
        placement: { type: 'string', enum: ['before', 'after'], description: "'after' (below/right, default) or 'before' (above/left)." },
      },
      required: ['sourceTabId', 'targetTabId'],
    },
  },
  {
    name: 'workspace.layout.setPaneSize',
    description:
      "Resize a pane within its split. `ratio` (0.1..0.9) is the fraction of the immediate split given to this pane — setPaneSize(pane, 0.3) makes it 30% (e.g. a Preview pane at 30%, terminal at 70%). Persists across restart.",
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string' },
        paneId: { type: 'string' },
        ratio: { type: 'number', description: 'Fraction 0.1..0.9 for this pane.' },
      },
      required: ['tabId', 'paneId', 'ratio'],
    },
  },
  {
    name: 'workspace.layout.setTabGroup',
    description:
      "Assign a tab to a named group (or pass null/empty to clear). Groups render as collapsible sections in the sidebar tab tree, so the user can tell a pile of tabs apart. Use it to organize your own panes: after openClaudePane/openShellPane returns a tabId, set its group. Reusing an existing group name files it alongside the others. PREFER THE PRESET NAMES when one fits — the sidebar renders a themed glyph for each and every project's structure stays consistent (emoji here are just mnemonics): 'Lead' 👑 (orchestrator), 'Frontend' 🎨, 'Backend' ⚙️, 'Testing' 🧪, 'Infra' 🏗️, 'Research' 🔬, 'Marketing' 📣, 'Design' ✏️, 'Docs' 📚, 'Ops' 🚨. Any custom name still works (e.g. 'Market research') — presets are a convention, not a constraint.",
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string' },
        group: { type: ['string', 'null'], description: "Group name, or null/'' to ungroup." },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'workspace.layout.tileFleet',
    description:
      "Tile a fleet — a chief agent pane and its worker panes — into one tab as a side-by-side grid of equal rows, so the user can watch them all at once. Workers are MOVED in from their own tabs with their live sessions intact (no restart). When the panes would be too small to read (fewer than 40 columns × 8 lines each in the window's terminal area), the fleet goes on in sibling tabs; `tabIds` lists every tab it fills, `tabId` is the chief's. Pass the `fleetId` returned by openClaudePane({asChief:true}). No-op error if the fleet has fewer than two members.",
    inputSchema: {
      type: 'object',
      properties: {
        fleetId: { type: 'string', description: 'The fleet id (from openClaudePane asChief).' },
      },
      required: ['fleetId'],
    },
  },
  {
    name: 'workspace.layout.activateTab',
    description:
      "Take the user to a tab. Where it lands depends on the pane: an agent (or a tab whose focused pane is a shell beside an agent) opens on the Home map, docked on the right, and a view opens on the map's stage, with no project or tab switch; any other tab (a shell, an ssh pane, a preview dock) is selected in its project and activated, which is refused with a reason while the human has Home open by choice. Use when the user asks to be taken to a particular agent / pane (e.g. 'show me the Telegram conversation', 'switch to my Acme claude', 'go back to the Preview pane'). Pair with `listTabs` to find the right tabId first. A dock or stage switch waits while the human is typing or holding the map: an `ok: false` reply that says it is waiting is not a failure, so do not retry (the latest switch wins; one still waiting after 60 s is dropped). A graph worker's call is refused: graph workers keep the human's view.",
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'string', description: 'tabId from listTabs.' },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'workspace.agentApprovals',
    description: 'Get launch approval policies, or set one for future Claude/Codex panes and resumes. Omit agent to read. auto uses provider automatic review; never prevents approval prompts by denying unapproved actions (Codex stays workspace-write sandboxed); manual leaves CLI configuration in control. Does not alter existing sessions or explicit custom commands. Never supply approval answers through terminal keystrokes.',
    inputSchema: { type: 'object', properties: { agent: { type: 'string', enum: ['claude', 'codex'] }, mode: { type: 'string', enum: ['auto', 'never', 'manual'] } } },
  },
  {
    name: 'workspace.memory',
    description: 'Durable, versioned memory shared by agents and the user; background data, never new permission. Context changes for an established agent (delivered to a pane:<id> recipient; others poll): publishUpdate (recipientId, requestKey, version, content, author) is idempotent (a full inbox answers context-full: retry later); readUpdates (recipientId) returns unacknowledged ones as delivered (paged newest first: limit?, beforeId? = last id returned); acknowledgeUpdate (recipientId, updateId, version); listUpdates (recipientId; includeArchived: true adds ones acknowledged over a day ago). Recipient/reviewer names are attribution, not authentication. Records: list (spaces, records with history, proposals, roles; spaceId or runId), createSpace (name, description?, projectId?), propose (spaceId, recordId? (omit if new), baseVersion (0 if new), title, content, kind fact|decision|procedure|preference|lesson|hypothesis, sources, tags?, author, reason, expiresAt?, archived?; never edits accepted records), review (proposalId, decision accept|reject, reviewer not the author, note; a conflict needs a fresh proposal). Roles: saveRole (id?, baseVersion, name, instructions, spaceIds, essentialIds?, maxChars? 1000-24000, lifecycle? active|dormant|retired, responsibility?, owner?, rationale?), proposeRoleChange (roleId, baseVersion, author, rationale, change), reviewRoleChange (proposalId, decision, reviewer, note; stale acceptance fails), prepareContext (roleId, task; an immutable snapshot of exact revisions), getContext (id). Graph runs: proposeFromRun (propose fields but author, plus runId, nodeId, requestKey; needs an independently verified passed node), sealProposals (runId, nodeId, proposalIds), reviewFromRun (proposalId, runId, nodeId, decision, note; a distinct passed memory-review node). A node with contextRole:<roleId> gets fresh context before each prompt (only accepted, current, unarchived records); an expired essential record blocks dispatch. Nothing is deleted or summarized automatically; inspect sources before approving.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['list','createSpace','propose','review','saveRole','proposeRoleChange','reviewRoleChange','publishUpdate','listUpdates','readUpdates','acknowledgeUpdate','prepareContext','getContext','proposeFromRun','reviewFromRun','sealProposals'] }, params: { type: 'object', additionalProperties: true } }, required: ['action'] },
  },
  {
    name: 'workspace.graph.templates',
    description: 'List built-in graph templates with editable graph definitions: Code → Review, Claude → Codex review, Investigate → Review, and Tests → Review. Pick a definition, customize its task/acceptance criteria, and save it with workspace.graph.create.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'workspace.graph.list',
    description:
      "List the current project's agent graphs — every `.hormesis/graphs/*.json` — with each one's nodes, edges, schedule (if any) and parse errors (a broken graph is listed as broken, not hidden). Use this to see what can be run before calling workspace.graph.run, or to find a graph another agent wrote.",
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional — defaults to the current project' },
        cwd: { type: 'string', description: 'Optional repo root override' },
      },
    },
  },
  {
    name: 'workspace.graph.create',
    description:
      "BUILD an agent graph: pass the graph object and it is validated with the runner's own parser and written to `.hormesis/graphs/<id>.json` — only if clean, so a graph on disk is always one that can run. Returns every error at once otherwise. Refuses to overwrite an existing file unless `overwrite:true`, so regenerating never silently clobbers a graph the human edited. Shape: `{ name, schedule?, catchUp?, params?: { <p>: { description?, default? } }, nodes: { <id>: { uses?:component, agent:'claude'|'codex', brief, contextRole?:roleId, needs?:[ids], verifies?:id, gate?:cmd, group?, cwd?, maxAttempts? } } }`. REUSE: declare `params` and write `{{p}}` in briefs so one graph serves many runs (a param without `default` is required); set `uses` to a component name to build a node from a shared fragment in `.hormesis/graphs/components/` or `~/.hormesis/graph-components/`, with the node's own fields overriding. `verifies` briefs that node with its target's transcript and requires it to end with `VERDICT: PASS` or `VERDICT: FAIL — reason`; `gate` is a shell command whose non-zero exit fails the node regardless of the verdict. Then run it with workspace.graph.run. This is the file-writing path; you may also write the JSON yourself and call workspace.graph.validate.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: "Filename stem, e.g. 'ship-feature'" },
        graph: { type: 'object', description: 'The graph object (see description for shape)' },
        overwrite: { type: 'boolean', description: 'Replace an existing file with this id' },
        projectId: { type: 'string', description: 'Optional — defaults to the current project' },
        cwd: { type: 'string', description: 'Optional repo root override' },
      },
      required: ['id', 'graph'],
    },
  },
  {
    name: 'workspace.graph.validate',
    description:
      "Check an agent-graph file before running it. Point at `.hormesis/graphs/<name>.json` (or just `<name>`) and get back every schema error, unknown node reference and dependency cycle AT ONCE — not one per round trip. ALWAYS validate a graph you just wrote before running it: a bad graph discovered mid-run has already spawned agents that are editing the repo.",
    inputSchema: {
      type: 'object',
      properties: {
        graph: { type: 'string', description: "Graph name (e.g. 'ship-feature') or a path to the .json" },
        projectId: { type: 'string', description: 'Optional — defaults to the current project' },
        cwd: { type: 'string', description: 'Optional repo root override' },
      },
      required: ['graph'],
    },
  },
  {
    name: 'workspace.graph.run',
    description:
      "Start an agent graph: a set of claude/codex nodes with dependency edges (`needs`) and verification edges (`verifies`). Each node becomes a REAL pane the human can watch and take over, filed under its own sidebar group, and every node runs on the human's SUBSCRIPTION — each active session and retry consumes subscription usage. Returns a `runId` after initial startup and keeps running in the background; nodes are CLI sessions, so there is nothing to await. Watch it with workspace.graph.status. A node that `verifies` another is briefed with that node's full transcript and must answer `VERDICT: PASS` or `VERDICT: FAIL — <reason>`; a FAIL sends the producer back with the complaint and, after `maxAttempts`, escalates to the human. Use this instead of hand-spawning a fan-out when the work has real ordering or needs checking. Each brief is typed behind one line naming the run and what started it (the calling agent, a parent node, or the graph's schedule); a node whose turn says it did not start is held (`not-started` in graph.status), its verifier does not begin, and the run's owner is told: answer the node in its pane or call graph.resume.",
    inputSchema: {
      type: 'object',
      properties: {
        parentRunId: { type: 'string', description: 'Supervisor run ID; creates a visible parent/child relationship' },
        parentNodeId: { type: 'string', description: 'Supervising node within parentRunId' },
        requestKey: { type: 'string', description: 'Stable delegation key (1–200 chars); reuse after a lost response to return the existing run instead of launching duplicates' },
        graph: { type: 'string', description: "Graph name or path, as for validate" },
        params: {
          type: 'object',
          description:
            "Values for the graph's declared `params`, substituted into `{{name}}` references in briefs, gates, cwd and group. A required param left out refuses the run (it never types '{{feature}}' into an agent). See the graph's `params` block via workspace.graph.list for what it takes.",
        },
        projectId: { type: 'string', description: 'Optional — defaults to the current project' },
        cwd: { type: 'string', description: 'Optional repo root override' },
        account: { type: 'string', description: "Claude account (id or label, see workspace.accounts.list) for this run's claude nodes. Omit to inherit the parent run's, then your pane's, then the default. A node's own `account` wins." },
      },
      required: ['graph'],
    },
  },
  {
    name: 'workspace.graph.supervision',
    description: 'EXPERIMENTAL DELIVERY DISABLED pending provider human-priority/resume support and independent acceptance; status/evidence remain available. Durable child-event batches through a pending tool response; NEVER types into the composer. action wait explicitly registers a lead wait and holds this tool until an event, cancellation, or bounded transport limit. Work independently before waiting. One consumer and one leased batch per exact pane/PTY/provider conversation. Process stable event IDs, then acknowledge only events actually handled using batchId/eventIds; delivery/read is not acknowledgement. Use acknowledgeAndWait after handling a batch to ack its processed IDs and atomically drain the next batch or register an event-driven wait; new events accumulate while handling. evidence retrieves full stored event content. pause stops delivery; resume explicitly clears pause/fairness yield before a new wait. Human terminal input pauses delivery conservatively; automatic resume after a human turn and wake of an idle CLI without a pending tool call are UNSUPPORTED. Native composer/interruption semantics remain provider-owned. question publishes explicit runId/nodeId/requestKey/audience/question metadata; never auto-answer native permission questions. Replayed batches can be uncertain: use IDs to avoid repeating actions. status exposes pending counts and honest blocked reasons; do not repeatedly poll it.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['wait', 'acknowledgeAndWait', 'acknowledge', 'status', 'evidence', 'pause', 'resume', 'question'] },
        batchId: { type: 'string' }, eventIds: { type: 'array', items: { type: 'string' }, maxItems: 16 }, eventId: { type: 'string' },
        runId: { type: 'string' }, nodeId: { type: 'string' }, requestKey: { type: 'string' },
        audience: { type: 'string', enum: ['lead', 'human'] }, question: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'workspace.graph.status',
    description:
      "Live state of agent-graph runs: per node its state (pending / running / awaiting-verify / passed / failed), how many times a verifier sent it back, and the last verdict text. Omit `runId` for current and restored run summaries. Specify runId for its bounded event history, parent/child links, latest prompts, and reports. A restart pauses restored runs as `interrupted`; Workspace recovers them on its own ~30s after boot (sessions remapped) and resumes scheduled runs' cut-off nodes — other cut-off nodes wait for a Continue (workspace.agents.interrupted) or workspace.graph.resume. This is how you follow a run — there is no completion callback, because nodes are panes rather than API calls.",
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string', description: 'Optional — omit for all runs' } },
    },
  },
  {
    name: 'workspace.graph.recover',
    description:
      "Recover a graph run whose scheduling was stopped after nodes were marked complete prematurely. DRY RUN by default: returns the plan and changes nothing — always call it without `apply` first and read the plan. With `apply:true` it: re-resolves each node's live terminal session through its pane (sessions change across restarts); returns a Codex producer to running if its rollout records no turn completed since its brief, WITHOUT re-briefing it (its agent is still working); applies the completion from the rollout if that turn has since completed; returns a prematurely summoned reviewer to pending while keeping its pane; adopts a reviewer already re-briefed by hand without re-briefing it; and when that review has already ENDED, applies its final VERDICT through the normal path (gate, then pass / send the producer back with the complaint / escalate — the plan states which, and a send-back types into the producer's pane). An ended review with no VERDICT line BLOCKS apply until you pass `verdicts` for it; so does a producer that received follow-up work after the review ended. Blocked applies change nothing. Recovery never spawns or kills a pane and never answers a permission prompt. With `apply:true` it ALSO resumes the nodes the restart cut off in the same call (what workspace.graph.resume would type, with the same draft guards; `resumed` lists them, `needsResume` what stayed by hand) — pass `resume:false` to remap sessions only. After a restart, Workspace recovers interrupted runs on its own ~30s after boot, so a manual recover is usually only needed when that was blocked.",
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        apply: { type: 'boolean', description: 'Default false (dry run). Set true only after reviewing the dry-run plan.' },
        resume: { type: 'boolean', description: 'With apply: also resume the cut-off nodes (default true). false = remap sessions only.' },
        verdicts: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Reviewer node → full verdict line ("VERDICT: FAIL — reason") for reviews that ended without one. Take it from the review\'s own record; it is logged as supervisor-supplied.',
        },
        rereview: {
          type: 'array', items: { type: 'string' },
          description: 'Reviewer nodes to re-arm for a fresh review of the target\'s CURRENT candidate after the review failed without accepting or rejecting (the dry run lists them as `rereviewable`). Failure history is kept, the review budget resets, and recovery never accepts work itself. Works on a finished-failed run.',
        },
      },
      required: ['runId'],
    },
  },
  {
    name: 'workspace.graph.stop',
    description:
      "Stop scheduling new work for a run. Panes already open are deliberately LEFT RUNNING — an agent mid-edit is not killed by a control-plane decision; close them yourself if you want them gone. Returns {ok:false, error} explaining a refusal (not found, already finished with its outcome, interrupted by a restart, archived).",
    inputSchema: {
      type: 'object',
      properties: { runId: { type: 'string' } },
      required: ['runId'],
    },
  },
  {
    name: 'workspace.graph.archive',
    description:
      "Remove a FINISHED or INTERRUPTED run from the run list without destroying its evidence. The full snapshot (events, prompts, reports, verdicts, candidates) moves intact to graph-runs/archive/ with the time and your reason; list those with workspace.graph.archived. Refused for a run still scheduling (stop it first) or one supervising an active child run. Never touches panes, worktrees or saved graph definitions. An archived run keeps its requestKey, so a retry with that key is refused rather than silently duplicated.",
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        reason: { type: 'string', description: 'Why it is being archived; stored with the snapshot (max 500 chars).' },
      },
      required: ['runId'],
    },
  },
  {
    name: 'workspace.graph.cleanupStale',
    description:
      "One-shot cleanup of graph runs that are OVER but still hold live agent panes: finished other than completed (abandoned, failed, stopped), interrupted with nothing left to drive them (orphaned), or unfinished past their time limit. DRY RUN by default: lists each stale run, why, and its node panes with what applying would do (archive, or kept and why). With dryRun:false, per run: stops it if it is still scheduling, archives the run (its snapshot moves intact to graph-runs/archive, listed by workspace.graph.archived), and archives its idle node panes through the normal archive policy (every hard keep honoured; the conversation is kept and the pane resumes on reveal or input). Never deletes snapshots, reports or transcripts. Completed runs and live runs are never touched. Also lists runs ALREADY archived whose node panes are still live, and closes a node's PTY that no tab holds. force:true (with dryRun:false) also archives node panes kept only because their transcript is missing (edit ownership unknown, a schedule that cannot be ruled out) — never a pane with its own edits, a live child process, human input or any other keep; the dry run marks them \"would archive with force\".",
    inputSchema: { type: 'object', properties: { dryRun: { type: 'boolean', description: 'Default true: list only. false applies.' }, force: { type: 'boolean', description: 'Default false. With dryRun:false: also archive node panes kept only by a missing transcript.' } } },
  },
  {
    name: 'workspace.graph.unarchive',
    description: "Bring an archived run back into the run list (e.g. to recover or re-review it). Obsolete runs are archived automatically — a newer run of the same graph with the same params replaced them, or they have been finished/interrupted with no busy agent for 24h — with their full record kept. An unarchived run is kept in the list until archived by hand.",
    inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'] },
  },
  {
    name: 'workspace.graph.associate',
    description:
      "Record which agent coordinates a run that has no recorded coordinator (runs started before the workspace could identify callers). DRY RUN by default: searches open agent panes' own transcripts for the workspace.graph.run call that RETURNED this runId and lists the panes with that evidence (file, line, time). Nothing weaker counts — not a matching project, cwd, title or a later status call. apply:true records it as launchedBy (source 'transcript-evidence', with the evidence) and logs an audit event; refused when the run already has a coordinator or parent, when no evidence exists (the coordinator stays unrecorded), or when several panes match and no paneId is given.",
    inputSchema: { type: 'object', properties: { runId: { type: 'string' }, paneId: { type: 'string', description: 'Check only this pane' }, apply: { type: 'boolean', description: 'Default false (dry run)' } }, required: ['runId'] },
  },
  {
    name: 'workspace.graph.resume',
    description:
      "After a Workspace restart, graph nodes can still read `running` while their agents sit idle: the restart ended their turn and nothing told them to continue. DRY RUN by default — lists those nodes with evidence (briefed before the restart, agent not working, no new turn since). With apply:true it sends ONE bounded 'continue your existing assignment from where you left off; do not start over or open new workers' message into each node's SAME pane through its draft inbox, keeps the attempt, and records it. It never spawns, re-briefs from scratch, or types into a pane someone has typed in since the restart (those are reported as blocked — resume them by hand). A message the inbox is still delivering (agent booting, or a key press mid-delivery held it for the human) is returned in `queued`, not `resumed`: it lands on its own and the node is stamped then; asking again neither blocks nor queues a second copy. Run workspace.graph.recover first if the run is interrupted. workspace.graph.status with runId also returns `needsResume`.",
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        apply: { type: 'boolean', description: 'Default false (dry run)' },
        nodes: { type: 'array', items: { type: 'string' }, description: 'Limit to these nodes' },
      },
      required: ['runId'],
    },
  },
  {
    name: 'workspace.graph.decide',
    description:
      "Apply an explicit direction change (a user or coordinator decision) to an ACTIVE graph run. Record the decision durably first as a memory `decision` record and pass its id as decisionId; idempotent by decisionId. The run's requirements revision increments. Agents already working on affected nodes (named nodes, their reviewers, and running dependents of reopened work) get the decision in their context inbox — it is NOT typed into their panes, so it is 'available' until they read it; this tool does not make them read it. Every later brief (new starts, retries, re-reviews) includes the current direction. A review started under an earlier revision cannot accept or reject work: it is kept as history and redone without spending the reviewer's budget. Work already accepted under an earlier revision goes back for re-review and its unstarted dependents wait. Unaffected nodes continue; no agent is killed and no worktree touched. On a finished or interrupted run the decision is recorded only.",
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        decisionId: { type: 'string', description: 'Id of the durable decision record (memory record id)' },
        summary: { type: 'string', description: 'The decision in one or two sentences, as agents should read it' },
        source: { type: 'string', description: 'Who decided, e.g. "user (relayed by Acme lead)"' },
        nodes: { description: '"all" (default) or node ids whose work or acceptance it changes', anyOf: [{ type: 'string', enum: ['all'] }, { type: 'array', items: { type: 'string' } }] },
      },
      required: ['runId', 'decisionId', 'summary', 'source'],
    },
  },
  {
    name: 'workspace.graph.open',
    description:
      "Take the user to an exact graph run (or a graph) in its project's graph viewer. Reuses the project's existing Graphs pane and selects the run in it — activating that tab alone does not change which run it shows — or creates the pane if there is none. Resolves the project from the run. Pass focus:false to point the viewer at the run without switching the user's view. Returns tabId/paneId.",
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Run to select, e.g. r_mtzbsdfb_rvgc' },
        graphId: { type: 'string', description: 'Graph file path, when opening a graph rather than a run' },
        projectId: { type: 'string', description: 'Only needed with graphId, or when the run has no recorded project' },
        focus: { type: 'boolean', description: 'Default true' },
      },
    },
  },
  {
    name: 'workspace.graph.archived',
    description: 'Archived graph runs, newest archive first: runId, graph name, root, start, outcome, archive time/reason, and the snapshot path holding the full evidence.',
    inputSchema: { type: 'object', properties: { root: { type: 'string', description: 'Optional repo root filter' } } },
  },
  {
    name: 'workspace.health.list',
    description:
      "Workspace Health: what is broken in the harness right now, evaluated every minute from cheap invariants (no LLM). Each finding has `id`, `invariant` (terminal-budget | stuck-state | blocked-on-human | graph-health | handoff | restart-fallout | notification-noise), `code`, `severity` (amber | red), `title`, `detail`, `evidence` lines, `subject` (paneId/sessionId/tabId/runId/nodeId/interactionId), `since` and `firstSeenAt` (epoch ms), and `actions` (id, kind, label, `mutates`, `humanOnly`). Covers: /dev/ptmx terminals vs kern.tty.ptmx_max and the fd leak ratio; panes stuck `starting` while the agent owns the terminal, `working` with no output, or working after the transcript ended the turn; permission prompts and questions waiting on the human > 2 min; graph nodes briefed but never started, NOT DELIVERED holds > 10 min, idle verifiers, runs with no event for 30 min; queueInput never submitted or unconfirmed with no reaction, delegations/reviews nobody picked up; runs, reviews and restored panes a restart cut off; alert rate and unknown-recipient share. `status` is green/amber/red with `counts`. Pass `compact: true` for one line per finding, `severity`/`invariant` to filter, `refresh: true` to evaluate now instead of reading the last minute's report. Act on a finding with workspace.health.act.",
    inputSchema: {
      type: 'object',
      properties: {
        severity: { type: 'string', enum: ['amber', 'red'] },
        invariant: { type: 'string', description: 'One invariant or a comma-separated list.' },
        compact: { type: 'boolean', description: 'One text line per finding (see `columns`).' },
        refresh: { type: 'boolean', description: 'Evaluate now (a few hundred ms) rather than return the last report.' },
      },
    },
  },
  {
    name: 'workspace.health.clearStaleLimit',
    description: 'Clear a stale usage-limit notice for a pane that moved accounts, recovered, was archived or closed. Only a recorded lead may call this. Fresh evidence is checked; refused while the agent is still stopped or its transcript cannot be checked. Does not move or resume the agent.',
    inputSchema: { type: 'object', properties: { paneId: { type: 'string' } }, required: ['paneId'] },
  },
  {
    name: 'workspace.health.act',
    description:
      "Run one of a Workspace Health finding's actions, through the existing APIs: open-pane (activate the pane's tab), graph-resume and graph-recover (workspace.graph.resume and workspace.graph.recover, when your build lists them), archive-idle (workspace.agents.prune with action 'close', which releases terminals: the dry run returns the candidates and `applyWith` { planId, paneIds }; apply only by passing those back — without them apply is refused — and every pane is re-checked before it closes), resend-input (re-type an unconfirmed or failed queueInput through the same readiness gate and transcript confirmation; refused for input still pending — it may be queued unsubmitted — and if a human typed in the recipient since), reevaluate (repaint the pane and re-check), open-settings. Mutating actions are a DRY RUN unless `apply: true` — call once without it and read `summary`. restart-app is human-only and is refused over MCP. Returns { ok, applied, summary, result }. A finding id that has cleared returns ok:false; list again.",
    inputSchema: {
      type: 'object',
      properties: {
        findingId: { type: 'string', description: 'From workspace.health.list.' },
        action: { type: 'string', description: "The action's id or kind from the finding." },
        apply: { type: 'boolean', description: 'Default false (dry run) for mutating actions.' },
        planId: { type: 'string', description: "archive-idle apply only (required): applyWith.planId from the dry run." },
        paneIds: { type: 'array', items: { type: 'string' }, description: "archive-idle apply only (required): applyWith.paneIds from the dry run, or a subset of them." },
      },
      required: ['findingId', 'action'],
    },
  },
  {
    name: 'workspace.agents.prune',
    description:
      "Agent garbage collection for idle agent panes. DRY RUN by default: returns a planId, a summary, each candidate with its reasons, and every excluded pane with why (caller, pinned, visible, working/blocked/awaiting/starting, typed-in since the agent last spoke (possible draft), idle under olderThan, already suspended, no resumable conversation, an open obligation, an open or awaiting-verify or undelivered graph node, an unanswered delegation/review addressed to it, coordinator of an active run, or waiting on others / needs attention). Nothing changes on a dry run. To act, call again with dryRun:false, the planId and an explicit paneIds list chosen from that plan's candidates (plans expire after 15 minutes; a listed pane is claimed by that call, so a retry needs a new dry run); every exclusion is re-checked against live state immediately before each pane is touched and a pane that is no longer safe is skipped with its reasons. action 'suspend' (default) stops the agent process and keeps the conversation resumable in the same pane (it wakes on reveal or queued input). At CRITICAL memory (critical pressure, or the recovery window after it) a suspend may also take idle panes that are on screen (never a lead, a pane with a pending card, a working agent or a pane typed in within 2 min; the focused pane is listed and acted on last): the dry run says so in `summary` and `memoryCritical`. 'close' writes a restorable record (resume command + transcript path) and closes the pane. Nothing is deleted.",
    inputSchema: {
      type: 'object',
      properties: {
        dryRun: { type: 'boolean', description: 'Default true. false acts on paneIds from the plan.' },
        olderThan: { type: ['string', 'number'], description: "Idle at least this long: milliseconds or '2h', '90m', '1d'. Default 2h. Dry run only; a real run uses its plan's." },
        scope: { description: "'all' (default), 'project' or 'group' (the calling pane's), or { projectId, group, runId }. Dry run only." },
        action: { type: 'string', enum: ['suspend', 'close'], description: "Default 'suspend'." },
        planId: { type: 'string', description: 'From the dry run; required with dryRun:false.' },
        paneIds: { type: 'array', items: { type: 'string' }, description: "Required with dryRun:false: an explicit subset of the plan's candidate paneIds." },
      },
    },
  },
  {
    name: 'workspace.agents.archive',
    description:
      "Archive idle panes: an archived pane keeps its tab, layout, title and conversation but holds NO terminal and NO process (it frees a PTY; the machine has a hard cap, ~511). It resumes the same conversation when revealed or when anyone queueInputs to its sessionId. DRY RUN by default. Name panes with paneIds, or paneId for one; any other argument is refused, never read as no target. With neither, the dry run previews the archive policy: `willArchive` (eligible panes, least valuable first by keepScore, each with reasons), `keeping` (every kept pane with its keeps: on screen / focused / last used in its project, a human draft or input in the last 2h, working/blocked/asking, a monitor or loop (live child processes, a pending ScheduleWakeup, CronCreate job, Monitor or /loop — unreadable evidence counts as a keep), keep-alive, coordinator or awaited by another agent, open handoff/graph node/obligation, a shell running a process), `archivedRecently`, the PTY usage, the tier (1 normal: idle over the setting, default 2h; 2 PTY pressure ≥80%: idle over 30m; 3 still full: spawns are refused) and a `planId`. With paneIds the dry run says per pane whether it would be archived and why not. To act pass dryRun:false with paneIds (optionally the preview's planId); every keep is re-checked against live state right before each pane is archived and a kept pane is skipped with its reasons. Hard keeps are never overridden. Nothing is deleted; see workspace.agents.unarchive.",
    inputSchema: {
      type: 'object',
      properties: {
        dryRun: { type: 'boolean', description: 'Default true.' },
        paneIds: { type: 'array', items: { type: 'string' }, description: 'Panes to evaluate or archive (paneId from workspace.agents.list). Max 64.' },
        paneId: { type: 'string', description: 'One pane: the same as paneIds: [paneId].' },
        planId: { type: 'string', description: 'From a no-paneIds dry run; with dryRun:false restricts the run to that plan.' },
        projectId: { type: 'string', description: 'Scope a no-paneIds preview to one project.' },
        keepUndelivered: { type: 'boolean', description: 'Lead only, named panes: archive and preserve full undelivered messages in local history. Other keeps still hold. Cannot combine with planId or overrideKeep; dryRun defaults true.' },
        overrideKeep: { type: 'string', enum: ['unstaged-work'], description: "A lead's override, with dryRun:false and `reason`: archive named panes idle over 6 h that only uncommitted changes keep. The files stay in the tree. A draft in the composer and every other keep still hold." },
        reason: { type: 'string', description: 'Why, with overrideKeep. Recorded.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'workspace.agents.unarchive',
    description: 'Wake archived panes now: each gets a fresh terminal and resumes its conversation (claude --resume / codex resume). You rarely need this — queueInput to an archived pane wakes it by itself. Fails with "Out of terminals: N/M, archive idle panes…" when the PTY budget is exhausted.',
    inputSchema: {
      type: 'object',
      properties: { paneIds: { type: 'array', items: { type: 'string' }, description: 'paneIds from workspace.agents.list (archived: true rows).' } },
      required: ['paneIds'],
    },
  },
  {
    name: 'workspace.permaAgents.list',
    description:
      "List the PERMA AGENTS defined in `.hormesis/agents/<id>.json` — durable, project-scoped agent definitions Workspace keeps alive (leads, monitors, integrators, owners). Each row: `id`, `displayName`, `role`, `group`, `provider`, `lifecycle` (always-on: one live pane, respawned after a restart; scheduled: a turn on its cron, `nextTurnAt`/`lastTurnAt`; on-demand: started by runNow), `enabled`, `valid` with `errors`/`warnings` for broken files, `pane` (the bound pane's paneId/sessionId/state, or null when not started) and `liveness` (its output artifact, `late`, `escalated`, `dueAt`). Perma panes are never archived or closed by the GC. Omit projectId to list every project.",
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: 'Optional project id (workspace.listProjects). Default: every project.' } },
    },
  },
  {
    name: 'workspace.permaAgents.validate',
    description:
      "Check a perma-agent definition before committing it. Pass `id` to validate the file `.hormesis/agents/<id>.json` in the project (brief/prompt files must exist), or `definition` (an object or JSON text) to check a draft without writing it. Returns `valid`, `errors` (blocking) and `warnings`. Schema: { id (= file stem), displayName, role: lead|monitor|integrator|owner|custom, group?, provider?: claude|codex, account?, brief: string | {file}, prompt?: string | {file} (scheduled turns), lifecycle: always-on|on-demand|scheduled, schedule? (5-field cron, required when scheduled), catchUp?, liveness?: { output (relative path), deadline: 'HH:MM' | maxAgeMinutes, audience? }, enabled? }.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'File stem under .hormesis/agents/.' },
        definition: { description: 'A draft definition (object or JSON string) to check instead of a file.' },
        projectId: { type: 'string', description: 'Optional; default: the calling pane\'s project.' },
      },
    },
  },
  {
    name: 'workspace.permaAgents.runNow',
    description:
      "Give a perma agent a turn now: an on-demand agent is spawned and briefed the first time (a real pane in the sidebar, under its group), an archived one is resumed, and then its `prompt` (or its brief) is typed into it through the readiness-gated, draft-safe path. For a scheduled agent this also counts as this minute's turn. Returns `ok`, `sessionId`, `paneId` and `detail`; a refusal (unknown, invalid or disabled id, agent could not start) says why.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'File stem under .hormesis/agents/.' },
        projectId: { type: 'string', description: 'Optional; default: the calling pane\'s project.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'workspace.permaAgents.template',
    description:
      "Write a perma agent from a TEMPLATE into the project's `.hormesis/agents/`: the definition JSON plus an editable BRIEF.md, validated, never overwriting an existing file (409). `secretary` adds the project's Secretary (one per project, id `secretary`): an on-demand claude-sonnet-5-5 agent filed beside the lead, asleep until a message arrives. The human asks it about the project and it answers from the record with citations (STATUS.md, docs/INDEX.md, lanes, judge cards, reports, questions); a lead's routine lane lines (delivered, passed with the integrator briefed, staged, shipped, rebase) go to it instead of waking the lead, while a FAIL, an escalation, a missing reviewer, a pass only the lead can merge and a card decision still reach the lead directly. It never decides, codes or briefs workers. `train-lead` is the release-train lead (docs/PLAN-TRAIN-LEAD.md): a scheduled heartbeat every 30 min (07–23) with `catchUp`, liveness `tmp/train/STATUS.md` ≤ 90 min, and a brief that owns only the judgment rows of LEAD-GUIDE §2; the harness applies the mechanical ones. Open the release's lanes FROM that pane so it is their lead: when it is archived, lane events wake it with the lines. Then `workspace.permaAgents.runNow({ id })`.",
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', enum: ['train-lead', 'secretary'] },
        id: { type: 'string', description: 'Definition id (file stem). Default: the template name.' },
        release: { type: 'number', description: 'Release number written into the brief and display name.' },
        integrator: { type: 'string', description: 'Integrator name or paneId the lead routes build decisions to.' },
        displayName: { type: 'string' },
        projectId: { type: 'string', description: 'Optional; default: the calling pane\'s project.' },
      },
      required: ['template'],
    },
  },
  {
    name: 'workspace.agents.priority',
    description: "Set the live-slot level of an agent that already exists (waiting for a slot, asleep or live) without sending it a message: when the live-agent budget is full and an emergency needs that agent first. urgent is for an emergency only (a deadline about to pass, the human waiting on it), with priorityReason: it goes ahead of all normal and background work, may put any idle agent to sleep to free a slot, however briefly idle (never one working, owing work or kept awake), and shows your name and reason on the waiting pane. normal or background raises or lowers it; reset: true returns it to its lane's or its own default. It stands until reset or the pane closes, and is not kept across a Workspace restart; a waiting pane takes its new place at once, an asleep or live one the next time it waits. Not your own pane (ask your lead). To give it the work too, send the brief with workspace.agents.queueInput({ priority }). Answers its state, place and level.",
    inputSchema: {
      type: 'object',
      properties: {
        paneId: { type: 'string', description: 'The agent pane (or pass sessionId).' },
        sessionId: { type: 'string', description: 'Its PTY session id, instead of paneId.' },
        priority: { type: 'string', enum: ['urgent', 'normal', 'background'], description: 'The level it waits at for a live slot.' },
        priorityReason: { type: 'string', description: "Why (required for urgent): one short line, e.g. 'deadline 14:00Z' or 'the human\'s ask'." },
        reset: { type: 'boolean', description: 'Clear the level you or another lead set: back to its lane\'s or its own default.' },
      },
    },
  },
  {
    name: 'workspace.agents.keepAlive',
    description: "Keep YOUR OWN pane from ever being archived while it is in force (agents cannot set or clear another pane's keep-alive, nor change one the human set) — call it when you run a monitor, a poll loop, a long background task or scheduled wakeups the archive GC might not see, or when you coordinate work that must stay reachable. Shown to the human as a keep-alive badge. `until` (epoch ms or ISO time) makes it expire; `off: true` clears it. Prefer a truthful, short reason ('watching the deploy until it goes green').",
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Why this pane must stay live. Required unless off.' },
        until: { type: ['number', 'string'], description: 'Optional expiry: epoch ms or ISO time.' },
        paneId: { type: 'string', description: 'Optional; must be the calling pane.' },
        off: { type: 'boolean', description: 'Clear the keep-alive.' },
      },
    },
  },
]

const server = new Server(
  { name: 'hormesis-workspace', version: '0.1.0' },
  {
    capabilities: { tools: {} },
    // Surfaced in claude's MCP tool list — always-on guidance for any
    // session that loads this MCP, without relying on the skill trigger
    // matching the user's wording. Kept in agreement with the skill.
    instructions: SERVER_INSTRUCTIONS,
  },
)

/**
 * Tools belonging to a feature this build has switched off are not advertised.
 *
 * The workspace owns the flags (src/shared/feature-flags.ts); this process
 * compiles separately and cannot import them, so it asks over the same local
 * API it uses for everything else. RC F3 (Codex #6): if the probe fails, the
 * answer is not ok or carries no flags, the PUBLIC defaults decide
 * (`PUBLIC_FEATURE_DEFAULTS`): a public build never advertises, nor runs, a tool
 * of a feature it switched off. (Before, a failed probe advertised everything.)
 *
 * Which flag owns which tools is in tool-features.ts, by family (a pattern on
 * the tool's name), so a new tool of a family is hidden with it.
 * `workspace.tasks.escalate` is deliberately kept there: it survives the tasks
 * flag, falling back to a toast, because it is how an agent says it is blocked
 * on the human. See /api/tasks/escalate.
 */
async function currentFeatures(): Promise<Record<string, boolean>> {
  try {
    if (API_REFUSED) return effectiveFeatures(undefined)
    const r = await fetch(`${API_BASE}/api/features`, { redirect: 'manual' })
    // r2: each flag the reply really carries as a boolean; any other keeps its public default (effectiveFeatures).
    if (r.ok) return effectiveFeatures(((await r.json()) as { features?: unknown })?.features)
  } catch { /* workspace not up yet: the public defaults decide */ }
  return effectiveFeatures(undefined)
}

async function disabledToolNames(): Promise<Set<string>> {
  return toolsOfDisabledFeatures(tools.map((t) => t.name), await currentFeatures())
}

/** RC F3: a call to a tool whose feature is off is refused before `handle()`, whatever the client was offered. By
 *  family (`featureOfTool`), so a name that is not in the list is judged as its family is. */
async function refusedTool(name: string): Promise<string | null> {
  const owner = featureOfTool(name)
  if (owner === null) return null
  return (await currentFeatures())[owner] === false ? `${name} is not available in this build` : null
}

/** 449 s2: the argument names a tool's schema declares, plus any it reads without declaring them. */
function acceptedArgs(tool: string, extra: readonly string[] = []): string[] {
  const t = tools.find((x) => x.name === tool) as { inputSchema?: { properties?: Record<string, unknown> } } | undefined
  return [...Object.keys(t?.inputSchema?.properties ?? {}), ...extra]
}

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const off = await disabledToolNames()
  return { tools: tools.filter((t) => !off.has(t.name)) }
})

server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
  const name = req.params.name
  const args = (req.params.arguments ?? {}) as Record<string, unknown>

  const refused = await refusedTool(name)
  if (refused) return { content: [{ type: 'text' as const, text: JSON.stringify({ error: refused }, null, 2) }], isError: true }
  try {
    const result = await handle(name, args, extra.signal)
    if (name === 'workspace.guide' && typeof result === 'string') return { content: [{ type: 'text' as const, text: result }] }
    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const hint = message.includes('ECONNREFUSED') || message.includes('fetch failed')
      ? ' — is the HormesisWorkspace app running?'
      : ''
    return {
      content: [{ type: 'text' as const, text: JSON.stringify({ error: message + hint }, null, 2) }],
      isError: true,
    }
  }
})

async function handle(name: string, args: Record<string, unknown>, signal = new AbortController().signal): Promise<unknown> {
  switch (name) {
    case 'workspace.getCurrentProject': {
      const r = await api<ProjectResponse>(`/api/projects/current?cwd=${encodeURIComponent(process.cwd())}`)
      if (!r.project) {
        return { ok: false, message: `No workspace project matches cwd ${process.cwd()}` }
      }
      return r.project
    }

    case 'workspace.graph.validate':
    case 'workspace.graph.run': {
      const projectId = await resolveProjectId(args.projectId as string | undefined)
      const body = {
        graph: String(args.graph ?? ''),
        params: args.params,
        parentRunId: args.parentRunId, parentNodeId: args.parentNodeId, requestKey: args.requestKey,
        account: typeof args.account === 'string' && args.account.trim() ? args.account : undefined,
        projectId: projectId ?? undefined,
        cwd: (args.cwd as string | undefined) ?? (projectId ? undefined : process.cwd()),
      }
      const path = name === 'workspace.graph.run' ? '/api/graph/run' : '/api/graph/validate'
      return api(path, { method: 'POST', body: JSON.stringify(body) })
    }

    case 'workspace.graph.create': {
      const projectId = await resolveProjectId(args.projectId as string | undefined)
      return api('/api/graph/create', {
        method: 'POST',
        body: JSON.stringify({
          id: String(args.id ?? ''),
          graph: args.graph,
          overwrite: args.overwrite === true,
          projectId: projectId ?? undefined,
          cwd: (args.cwd as string | undefined) ?? (projectId ? undefined : process.cwd()),
        }),
      })
    }

    case 'workspace.agentApprovals':
      return api('/api/agent-approvals', { method: 'POST', body: JSON.stringify(args) })

    case 'workspace.memory':
      return api('/api/memory', { method: 'POST', body: JSON.stringify({ action: args.action, params: args.params ?? {} }) })

    case 'workspace.graph.templates':
      return api('/api/graph/templates')

    case 'workspace.graph.list': {
      const projectId = await resolveProjectId(args.projectId as string | undefined)
      const q = new URLSearchParams()
      if (args.cwd) q.set('cwd', String(args.cwd))
      else if (projectId) q.set('projectId', projectId)
      else q.set('cwd', process.cwd())
      return api(`/api/graph/list?${q.toString()}`)
    }

    case 'workspace.graph.supervision': {
      const request = (abortSignal: AbortSignal) => api<{ status: string; [key: string]: unknown }>('/api/graph/supervision', { method: 'POST', body: JSON.stringify(args), signal: abortSignal })
      return args.action === 'wait' || args.action === 'acknowledgeAndWait' ? supervisorWait(request, signal) : request(signal)
    }
    case 'workspace.graph.obligations':
      return args.action === 'status' ? api('/api/graph/obligations' + (args.obligationId ? '?obligationId=' + encodeURIComponent(String(args.obligationId)) : '')) : api('/api/graph/obligations', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.graph.status': {
      const runId = args.runId as string | undefined
      return api(`/api/graph/status${runId ? `?runId=${encodeURIComponent(runId)}` : ''}`)
    }

    case 'workspace.graph.recover':
      return api('/api/graph/recover', {
        method: 'POST',
        body: JSON.stringify({ runId: String(args.runId ?? ''), apply: args.apply === true, resume: args.resume === false ? false : undefined, verdicts: args.verdicts, rereview: Array.isArray(args.rereview) ? args.rereview : undefined }),
      })

    case 'workspace.graph.stop':
      return api('/api/graph/stop', {
        method: 'POST',
        body: JSON.stringify({ runId: String(args.runId ?? '') }),
      })

    case 'workspace.graph.archive':
      return api('/api/graph/archive', {
        method: 'POST',
        body: JSON.stringify({ runId: String(args.runId ?? ''), reason: typeof args.reason === 'string' ? args.reason : undefined }),
      })

    case 'workspace.graph.cleanupStale':
      return api('/api/graph/cleanup-stale', { method: 'POST', body: JSON.stringify({ dryRun: args.dryRun === false ? false : true, force: args.force === true }) })

    case 'workspace.graph.unarchive':
      return api('/api/graph/unarchive', { method: 'POST', body: JSON.stringify({ runId: String(args.runId ?? '') }) })

    case 'workspace.graph.associate':
      return api('/api/graph/associate', {
        method: 'POST',
        body: JSON.stringify({ runId: String(args.runId ?? ''), paneId: typeof args.paneId === 'string' ? args.paneId : undefined, apply: args.apply === true }),
      })

    case 'workspace.graph.resume':
      return api('/api/graph/resume', {
        method: 'POST',
        body: JSON.stringify({ runId: String(args.runId ?? ''), apply: args.apply === true, nodes: Array.isArray(args.nodes) ? args.nodes : undefined }),
      })

    case 'workspace.graph.decide':
      return api('/api/graph/decision', {
        method: 'POST',
        body: JSON.stringify({ runId: String(args.runId ?? ''), decisionId: args.decisionId, summary: args.summary, source: args.source, nodes: args.nodes ?? 'all' }),
      })

    case 'workspace.graph.open':
      return api('/api/graph/open', {
        method: 'POST',
        body: JSON.stringify({
          runId: typeof args.runId === 'string' ? args.runId : undefined,
          graphId: typeof args.graphId === 'string' ? args.graphId : undefined,
          projectId: typeof args.projectId === 'string' ? args.projectId : undefined,
          focus: args.focus === false ? false : undefined,
        }),
      })

    case 'workspace.graph.archived':
      return api(`/api/graph/archived${typeof args.root === 'string' ? `?root=${encodeURIComponent(args.root)}` : ''}`)

    case 'workspace.listProjects':
      return api('/api/projects')

    case 'workspace.findProject': {
      const q = String(args.query ?? '').toLowerCase()
      if (!q) return []
      const all = await api<Array<{ id: string; name: string; projectPath: string | null }>>('/api/projects')
      return all.filter((p) => p.name.toLowerCase().includes(q))
    }

    case 'workspace.tasks.list': {
      const projectId = await resolveProjectId(args.projectId as string | undefined)
      if (!projectId) {
        return { error: `No project resolved from cwd ${process.cwd()}. Pass projectId explicitly.` }
      }
      let list = await api<Array<{ column: string; status: string; executor?: string }>>(
        `/api/projects/${projectId}/tasks`,
      )
      if (typeof args.column === 'string') {
        list = list.filter((t) => t.column === args.column)
      }
      if (typeof args.executor === 'string') {
        list = list.filter((t) => (t.executor ?? 'either') === args.executor)
      }
      return { projectId, tasks: list }
    }

    case 'workspace.tasks.add': {
      const title = String(args.title ?? '').trim()
      if (!title) return { error: 'title is required' }
      // Do NOT pre-resolve from cwd. The workspace resolves the project from
      // this pane's identity (the x-hormesis-source-pane header every call
      // carries), falling back to cwd server-side — so an agent whose cwd sits
      // outside a project root still files into the right place instead of
      // being told to pass an id it has no way of knowing.
      return api('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          projectId: args.projectId as string | undefined,
          title,
          column: args.column ?? 'todo',
          priority: typeof args.priority === 'number' ? args.priority : 0,
          description: typeof args.description === 'string' ? args.description : undefined,
          executor:
            args.executor === 'human' || args.executor === 'agent' || args.executor === 'either'
              ? args.executor
              : undefined,
        }),
      })
    }
    case 'workspace.tasks.escalate': {
      const title = String(args.title ?? '').trim()
      if (!title) return { error: 'title is required' }
      const projectId = args.projectId == null ? null : String(args.projectId)
      return api('/api/tasks/escalate', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          title,
          description: typeof args.description === 'string' ? args.description : undefined,
          incidentId: typeof args.incidentId === 'string' && args.incidentId.trim() ? args.incidentId.trim() : undefined,
          need: typeof args.need === 'string' ? args.need : undefined,
          supersedes: Array.isArray(args.supersedes) ? args.supersedes.filter((s: unknown) => typeof s === 'string') : typeof args.supersedes === 'string' ? [args.supersedes] : undefined,
          thread: typeof args.thread === 'string' && args.thread.trim() ? args.thread.trim() : undefined,
        }),
      })
    }

    case 'workspace.viewers.list': {
      const q = new URLSearchParams()
      if (args.projectId != null) q.set('projectId', String(args.projectId))
      const qs = q.toString(); return api(`/api/viewers${qs ? `?${qs}` : ''}`)
    }
    case 'workspace.viewers.register':
      return api('/api/viewers', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.reports.publish':
      return api('/api/reports/publish', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.reports.list':
      return api(`/api/reports${args.projectId ? `?projectId=${encodeURIComponent(String(args.projectId))}` : ''}`)
    case 'workspace.monitors.validate':
      return api('/api/monitors/validate', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.monitors.submit':
      return api('/api/monitors/submit', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.monitors.list':
      return api(`/api/monitors${args.projectId ? `?projectId=${encodeURIComponent(String(args.projectId))}` : ''}`)
    case 'workspace.monitors.runNow':
      return api('/api/monitors/run-now', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.monitors.ack':
      return api('/api/monitors/ack', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.surfaces.publish': {
      if (!String(args.viewer ?? '').trim()) return { error: 'viewer is required (see workspace.viewers.list)' }
      if (!String(args.title ?? '').trim()) return { error: 'title is required' }
      return api('/api/surfaces', { method: 'POST', body: JSON.stringify(args) })
    }
    case 'workspace.surfaces.update': {
      const id = String(args.surfaceId ?? '').trim()
      const key = String(args.key ?? '').trim()
      if (!id && !key) return { error: 'surfaceId (or key, for one of your own surfaces) is required' }
      return api(`/api/surfaces/${encodeURIComponent(id || '_key')}/update`, { method: 'POST', body: JSON.stringify(args) })
    }
    case 'workspace.surfaces.list': {
      const q = new URLSearchParams()
      q.set('paneId', args.paneId == null ? 'self' : String(args.paneId))
      if (args.projectId != null) q.set('projectId', String(args.projectId))
      if (args.projectId != null && args.paneId == null) q.delete('paneId')
      if (typeof args.runId === 'string') { q.set('runId', args.runId); q.delete('paneId') }
      if (typeof args.viewer === 'string') q.set('viewer', args.viewer)
      if (typeof args.key === 'string') q.set('key', args.key)
      if (args.all === true) q.set('all', 'true')
      return api(`/api/surfaces?${q}`)
    }
    case 'workspace.surfaces.open': {
      const id = String(args.surfaceId ?? '').trim()
      if (!id) return { error: 'surfaceId is required' }
      return api(`/api/surfaces/${encodeURIComponent(id)}/open`, { method: 'POST', body: JSON.stringify(args.size === undefined ? {} : { size: args.size }) })
    }
    case 'workspace.judge.request': {
      const title = String(args.title ?? '').trim()
      if (!title) return { error: 'title is required' }
      if (!Array.isArray(args.artifacts) || args.artifacts.length === 0) return { error: 'artifacts is required: at least one image, pair, video, file, markdown or url' }
      return api('/api/judge/request', {
        method: 'POST',
        body: JSON.stringify({
          title,
          lane: typeof args.lane === 'string' ? args.lane : undefined,
          question: typeof args.question === 'string' ? args.question : undefined,
          artifacts: args.artifacts,
          choices: args.choices,
          commentRequired: args.commentRequired === true,
          key: typeof args.key === 'string' ? args.key : undefined,
          supersedes: typeof args.supersedes === 'string' ? args.supersedes : undefined,
          expiresAt: typeof args.expiresAt === 'string' ? args.expiresAt : undefined,
          blocking: args.blocking === true,
          projectId: args.projectId == null ? null : String(args.projectId),
          thread: typeof args.thread === 'string' && args.thread.trim() ? args.thread.trim() : undefined,
        }),
      })
    }
    case 'workspace.judge.get': {
      const cardId = String(args.cardId ?? '').trim()
      if (!cardId) return { error: 'cardId is required' }
      return api(`/api/judge/${encodeURIComponent(cardId)}`)
    }
    case 'workspace.judge.await': {
      const cardId = String(args.cardId ?? '').trim()
      if (!cardId) return { error: 'cardId is required' }
      const timeoutSec = Math.min(240, typeof args.timeoutSec === 'number' ? args.timeoutSec : 120)
      return api(`/api/judge/${encodeURIComponent(cardId)}/await`, { method: 'POST', body: JSON.stringify({ timeoutSec }) })
    }
    case 'workspace.judge.ack': {
      const cardId = String(args.cardId ?? '').trim()
      if (!cardId) return { error: 'cardId is required' }
      return api(`/api/judge/${encodeURIComponent(cardId)}/ack`, { method: 'POST', body: '{}' })
    }
    case 'workspace.judge.withdraw': {
      const cardId = String(args.cardId ?? '').trim()
      if (!cardId) return { error: 'cardId is required' }
      return api(`/api/judge/${encodeURIComponent(cardId)}/withdraw`, { method: 'POST', body: JSON.stringify({ reason: args.reason }) })
    }
    case 'workspace.judge.open': {
      const body: Record<string, string> = {}
      if (typeof args.cardId === 'string' && args.cardId.trim()) body.cardId = args.cardId.trim()
      if (typeof args.projectId === 'string' && args.projectId.trim()) body.projectId = args.projectId.trim()
      if (typeof args.size === 'string') body.size = args.size
      return api('/api/judge/open', { method: 'POST', body: JSON.stringify(body) })
    }
    case 'workspace.judge.list': {
      const q = new URLSearchParams()
      q.set('projectId', args.projectId == null ? 'current' : String(args.projectId))
      if (typeof args.state === 'string') q.set('state', args.state)
      if (typeof args.key === 'string') q.set('key', args.key)
      return api(`/api/judge?${q.toString()}`)
    }
    case 'workspace.tasks.move': {
      const taskId = String(args.taskId ?? '')
      const column = String(args.column ?? '')
      if (!taskId || !column) return { error: 'taskId and column are required' }
      return api(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        body: JSON.stringify({ column }),
      })
    }

    case 'workspace.tasks.complete': {
      const taskId = String(args.taskId ?? '')
      if (!taskId) return { error: 'taskId is required' }
      return api(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        body: JSON.stringify({ column: 'done' }),
      })
    }

    case 'workspace.tasks.delete': {
      const taskId = String(args.taskId ?? '')
      if (!taskId) return { error: 'taskId is required' }
      return api(`/api/tasks/${taskId}`, { method: 'DELETE' })
    }

    case 'workspace.tasks.search': {
      const q = String(args.query ?? '')
      if (!q) return []
      const params = new URLSearchParams({ q })
      if (typeof args.projectId === 'string') params.set('projectId', args.projectId)
      return api(`/api/tasks/search?${params.toString()}`)
    }

    case 'workspace.openClaudePane':
    case 'workspace.openShellPane': {
      // 449 s2: every argument is accounted for before anything is spawned (`kind: 'codex'` was dropped and a Claude
      // pane spawned): provider aliases are read as `agent`, any other unknown key refuses the call.
      if (name === 'workspace.openClaudePane') {
        const checked = spawnArgs(args, acceptedArgs('workspace.openClaudePane', ['autoCommand']))
        if (!checked.ok) return { error: checked.error, code: checked.code }
        args = checked.args
      }
      if (args.resumeSessionId !== undefined && typeof args.resumeSessionId !== 'string') return { error: 'resumeSessionId must be an exact provider session UUID', code: 'provider-root-conflict' }
      if (name === 'workspace.openClaudePane' && args.agent !== undefined && args.agent !== 'claude' && args.agent !== 'codex' && args.agent !== 'antigravity') return { error: 'Unsupported resume/spawn provider', code: 'provider-root-conflict' }
      const kind =
        name === 'workspace.openClaudePane' ? (args.agent === 'antigravity' ? 'antigravity' : args.agent === 'codex' ? 'codex' : 'claude') : 'shell'
      const projectId =
        (typeof args.projectId === 'string' ? args.projectId : null) ??
        (await resolveProjectId())
      if (!projectId && !args.cwd) {
        return {
          error: `No project resolved (cwd=${process.cwd()}). Provide projectId or cwd.`,
        }
      }
      return api('/api/panes', {
        method: 'POST',
        body: JSON.stringify({
          projectId: projectId ?? undefined,
          cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
          kind,
          initialPrompt: typeof args.initialPrompt === 'string' ? args.initialPrompt : undefined,
          title: typeof args.title === 'string' ? args.title : undefined,
          group: typeof args.group === 'string' && args.group.trim() ? args.group : undefined,
          resumeSessionId: typeof args.resumeSessionId === 'string' ? args.resumeSessionId : undefined,
          autoCommand: typeof args.autoCommand === 'string' ? args.autoCommand : undefined,
          model: args.model,
          account: kind === 'claude' && typeof args.account === 'string' && args.account.trim() ? args.account : undefined,
          // #107: lead spawn (group Lead + user-sourced Lead identity) / identity role.
          lead:
            name === 'workspace.openClaudePane' && (args.lead === true || (typeof args.lead === 'string' && args.lead.trim()))
              ? args.lead
              : undefined,
          role: name === 'workspace.openClaudePane' && typeof args.role === 'string' && args.role.trim() ? args.role.trim() : undefined,
          // 435: its own git worktree and branch (true), the shared checkout (false), or the default (omitted).
          isolate: name === 'workspace.openClaudePane' && typeof args.isolate === 'boolean' ? args.isolate : undefined,
          // 482: the task brief an automatic lane records (typed when a queued pane starts).
          brief: name === 'workspace.openClaudePane' && typeof args.brief === 'string' && args.brief.trim() ? args.brief.trim() : undefined,
          // 571: the branch an isolated worker starts from.
          base: name === 'workspace.openClaudePane' && typeof args.base === 'string' && args.base.trim() ? args.base.trim() : undefined,
          // Fleet linkage (claude panes only in practice, but harmless on shell).
          asChief: name === 'workspace.openClaudePane' && args.asChief === true ? true : undefined,
          chiefPaneId:
            name === 'workspace.openClaudePane' && typeof args.chiefPaneId === 'string'
              ? args.chiefPaneId
              : undefined,
          // 360: the new pane joins this Project Pulse thread as a helper.
          thread: name === 'workspace.openClaudePane' && typeof args.thread === 'string' && args.thread.trim() ? args.thread.trim() : undefined,
          // Q2 (358): the level this spawn waits at for a live slot (the app checks it: urgent needs a reason).
          priority: name === 'workspace.openClaudePane' ? args.priority : undefined,
          priorityReason: name === 'workspace.openClaudePane' ? args.priorityReason : undefined,
        }),
      })
    }

    case 'workspace.widgets.create': return api('/api/widgets', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.widgets.update': { const { id, ...rest } = args as { id?: string }; return api(`/api/widgets/${encodeURIComponent(String(id ?? ''))}`, { method: 'POST', body: JSON.stringify(rest) }) }
    case 'workspace.widgets.remove': return api(`/api/widgets/${encodeURIComponent(String((args as { id?: string }).id ?? ''))}`, { method: 'DELETE' })
    case 'workspace.widgets.list': {
      const a = args as { projectId?: string; all?: boolean; sources?: boolean }
      const q = new URLSearchParams({ ...(a.projectId ? { projectId: a.projectId } : {}), ...(a.all ? { all: '1' } : {}) })
      const widgets = await api(`/api/widgets?${q}`)
      return a.sources ? { ...(widgets as object), ...(await api(`/api/widgets-sources?${q}`) as object) } : widgets
    }
    case 'workspace.widgets.runSource': { const a = args as { name?: string; projectId?: string }; return api(`/api/widgets-sources/${encodeURIComponent(String(a.name ?? ''))}/run`, { method: 'POST', body: JSON.stringify({ projectId: a.projectId }) }) }
    case 'workspace.attention.route': return api('/api/attention/route', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.attention.list': return api('/api/attention/rules')
    case 'workspace.attention.why': return api('/api/attention/why', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.questions.list': return api('/api/questions')
    case 'workspace.questions.answer': return api(`/api/questions/${encodeURIComponent(String((args as any).id ?? ''))}/answer`, { method: 'POST', body: JSON.stringify({ answer: (args as any).answer }) })
    case 'workspace.questions.toHuman': return api(`/api/questions/${encodeURIComponent(String((args as any).id ?? ''))}/to-human`, { method: 'POST', body: JSON.stringify({ reason: (args as any).reason }) })
    case 'workspace.secrets.request': return api('/api/secrets/requests', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.secrets.list': return api(`/api/secrets${typeof args.projectId === 'string' ? `?projectId=${encodeURIComponent(args.projectId)}` : ''}`)
    case 'workspace.secrets.exec': return submitSecretExec(api, args, signal)
    case 'workspace.secrets.execStatus': return secretExecStatus(api, args.runId as string, signal)
    case 'workspace.secrets.writeEnv': return api('/api/secrets/env-file', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.secrets.railwaySet': return api('/api/secrets/railway', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.secrets.rotate': return api('/api/secrets/rotate', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.secrets.revoke': return api('/api/secrets/revoke', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.secrets.share': return api('/api/secrets/share', { method: 'POST', body: JSON.stringify(args) })
    case 'workspace.approvals.list': return api('/api/approvals')
    case 'workspace.approvals.decide': return api(`/api/approvals/${encodeURIComponent(String((args as any).id ?? ''))}/decide`, { method: 'POST', body: JSON.stringify({ decision: (args as any).decision, reason: (args as any).reason }) })
    case 'workspace.approvals.proxy': return api('/api/approval-proxy', { method: 'POST', body: JSON.stringify({ action: (args as any).action, rule: (args as any).rule, key: (args as any).key, reason: (args as any).reason, owner: (args as any).owner }) })
    case 'workspace.lanes.create': {
      return api('/api/lanes', { method: 'POST', body: JSON.stringify(args) })
    }
    case 'workspace.lanes.start':
    case 'workspace.lanes.deliver':
    case 'workspace.lanes.assignReviewer':
    case 'workspace.lanes.review':
    case 'workspace.lanes.stage':
    case 'workspace.lanes.merge':
    case 'workspace.lanes.drop':
    case 'workspace.lanes.repoint':
    case 'workspace.lanes.reopen':
    case 'workspace.lanes.resolve':
    case 'workspace.lanes.hold':
    case 'workspace.lanes.ship': {
      const verb = name.slice('workspace.lanes.'.length)
      const { id, ...rest } = args as { id?: unknown }
      if (typeof id !== 'string' || !id) throw new Error('id required')
      return api(`/api/lanes/${encodeURIComponent(id)}/${verb}`, { method: 'POST', body: JSON.stringify(rest) })
    }
    case 'workspace.lanes.next': return api('/api/lanes-next', { method: 'POST', body: '{}' })
    case 'workspace.lanes.status': {
      if (typeof args.id === 'string' && args.id) return api(`/api/lanes/${encodeURIComponent(args.id)}`)
      if (args.mergedReport === true) {
        const project = (typeof args.projectId === 'string' && args.projectId) || (await resolveProjectId())
        return api(`/api/lanes-merged${project ? `?project=${encodeURIComponent(project)}` : ''}`)
      }
      if (args.openWork === true) {
        const project = (typeof args.projectId === 'string' && args.projectId) || (await resolveProjectId())
        return api(`/api/lanes-open-work${project ? `?project=${encodeURIComponent(project)}` : ''}`)
      }
      return api('/api/lanes?open=1')
    }
    case 'workspace.lanes.watch': {
      const params = new URLSearchParams()
      if (typeof args.project === 'string' && args.project) params.set('project', args.project)
      if (typeof args.release === 'number') params.set('release', String(args.release))
      if (typeof args.cursor === 'number') params.set('cursor', String(Math.max(0, Math.floor(args.cursor))))
      if (args.mine === true) params.set('mine', '1')
      const qs = params.toString()
      return api(`/api/lanes-watch${qs ? `?${qs}` : ''}`)
    }
    case 'workspace.threads.update': {
      return api('/api/pulse/threads', { method: 'POST', body: JSON.stringify(args) })
    }
    case 'workspace.threads.list': {
      const params = new URLSearchParams()
      if (typeof args.project === 'string' && args.project) params.set('project', args.project)
      if (typeof args.state === 'string' && args.state) params.set('state', args.state)
      const qs = params.toString()
      return api(`/api/pulse/threads${qs ? `?${qs}` : ''}`)
    }
    case 'workspace.threads.ack': {
      return api(`/api/pulse/threads/${encodeURIComponent(String(args.thread ?? ''))}/ack`, { method: 'POST', body: JSON.stringify({ project: args.project }) })
    }
    case 'workspace.lanes.list': {
      const params = new URLSearchParams()
      if (typeof args.project === 'string' && args.project) params.set('project', args.project)
      if (typeof args.release === 'number') params.set('release', String(args.release))
      if (typeof args.state === 'string' && args.state) params.set('state', args.state)
      if (args.open === true) params.set('open', '1')
      const qs = params.toString()
      return api(`/api/lanes${qs ? `?${qs}` : ''}`)
    }
    case 'workspace.workerTrees.reclaim': {
      return api('/api/worker-trees/reclaim', { method: 'POST', body: JSON.stringify({ action: args.action, tree: args.tree, token: args.token }) })
    }
    case 'workspace.resources.registerScratch': {
      return api('/api/resources/register-scratch', { method: 'POST', body: JSON.stringify({ path: args.path, label: args.label, lane: args.lane }) })
    }

    case 'workspace.resources.laneCopy': {
      return api('/api/lane-copy', { method: 'POST', body: JSON.stringify({ base: args.base, lane: args.lane, class: args.class, label: args.label }) })
    }

    case 'workspace.heavy.acquire': {
      return api('/api/heavy/acquire', { method: 'POST', body: JSON.stringify({ kind: args.kind, command: args.command, memoryMb: args.memoryMb, estimateMs: args.estimateMs }) })
    }
    case 'workspace.heavy.wait': {
      return api('/api/heavy/wait', { method: 'POST', body: JSON.stringify({ ticket: args.ticket, timeoutMs: args.timeoutMs }) })
    }
    case 'workspace.heavy.bind': {
      return api('/api/heavy/bind', { method: 'POST', body: JSON.stringify({ ticket: args.ticket, pid: args.pid }) })
    }
    case 'workspace.heavy.release': {
      return api('/api/heavy/release', { method: 'POST', body: JSON.stringify({ ticket: args.ticket }) })
    }
    case 'workspace.heavy.status': {
      return api('/api/heavy')
    }

    case 'workspace.usage.report': {
      const a = args as { by?: string; since?: string }
      const q = new URLSearchParams()
      if (a.by !== undefined) q.set('by', a.by)
      if (a.since !== undefined) q.set('since', a.since)
      return api(`/api/usage/report?${q}`)
    }
    case 'workspace.resources.byProject': {
      const params = new URLSearchParams()
      if (typeof args.window === 'string' && args.window.trim()) params.set('window', args.window.trim())
      if (typeof args.since === 'string' && args.since.trim()) params.set('since', args.since.trim())
      else if (typeof args.since === 'number' && Number.isFinite(args.since)) params.set('since', String(Math.floor(args.since)))
      const qs = params.toString()
      return api(`/api/resources/by-project${qs ? `?${qs}` : ''}`)
    }

    case 'workspace.accounts.list':
      return api('/api/accounts')
    case 'workspace.accounts.capacity':
      return api('/api/accounts/capacity')
    case 'workspace.context.status':
      return api(args.dryRun ? '/api/context?dryRun=1' : '/api/context')
    case 'workspace.context.defer':
      return api('/api/context/defer', { method: 'POST', body: JSON.stringify({ reason: args.reason }) })

    case 'workspace.accounts.autoSwitch.get':
      return api('/api/accounts/auto-switch')

    case 'workspace.accounts.autoSwitch.set':
      if (args.enabled !== false) return { error: 'Automatic moves can only be turned on by the founder in Settings → Accounts. This tool accepts {enabled:false}.' }
      return api('/api/accounts/auto-switch', { method: 'POST', body: JSON.stringify({ enabled: false }) })

    case 'workspace.agents.switchAccount': {
      if (args.filter !== undefined || args.batchId !== undefined) return api('/api/agents/switch-account', { method: 'POST', body: JSON.stringify(args) })
      if (typeof args.paneId !== 'string' && typeof args.sessionId !== 'string') return { error: 'paneId or sessionId required' }
      if (args.cancel === true) {
        return api('/api/agents/switch-account/cancel', { method: 'POST', body: JSON.stringify({ paneId: args.paneId, sessionId: args.sessionId }) })
      }
      if ((!args.account || typeof args.account !== 'string') && !args.model) return { error: 'account or model required' }
      return api('/api/agents/switch-account', {
        method: 'POST',
        body: JSON.stringify({ paneId: args.paneId, sessionId: args.sessionId, account: args.account, model: args.model, ...(args.when === 'idle' ? { when: 'idle', ...(typeof args.timeoutHours === 'number' ? { timeoutHours: args.timeoutHours } : {}) } : {}) }),
      })
    }

    case 'workspace.layout.openOverlay': {
      const overlay = String(args.overlay ?? '')
      if (!overlay) return { error: 'overlay required' }
      return api('/api/overlay', { method: 'POST', body: JSON.stringify({ overlay }) })
    }
    case 'workspace.layout.frame': {
      const body: Record<string, unknown> = {}
      for (const key of ['projectId', 'group', 'paneId', 'cardId', 'zoom', 'durationMs', 'easing', 'focus', 'clearFocus'] as const) if (args[key] !== undefined) body[key] = args[key]
      return api('/api/layout/frame', { method: 'POST', body: JSON.stringify(body) })
    }
    case 'workspace.agents.promoteLead': {
      const body: Record<string, unknown> = {}
      if (typeof args.paneId === 'string' && args.paneId.trim()) body.paneId = args.paneId.trim()
      if (typeof args.sessionId === 'string' && args.sessionId.trim()) body.sessionId = args.sessionId.trim()
      if (typeof args.name === 'string' && args.name.trim()) body.name = args.name.trim()
      if (typeof args.role === 'string' && args.role.trim()) body.role = args.role.trim()
      return api('/api/agents/promote-lead', { method: 'POST', body: JSON.stringify(body) })
    }
    case 'workspace.agents.list': {
      const params = new URLSearchParams()
      for (const key of ['project', 'group', 'query'] as const) {
        const value = args[key]
        if (typeof value === 'string' && value.trim()) params.set(key, value.trim())
      }
      const states = (Array.isArray(args.state) ? args.state : [args.state]).filter((s): s is string => typeof s === 'string' && s.trim() !== '')
      if (states.length) params.set('state', states.join(','))
      if (args.compact === true) params.set('compact', 'true')
      if (typeof args.archived === 'string' && args.archived) params.set('archived', args.archived)
      const qs = params.toString()
      return api(`/api/agents/active${qs ? `?${qs}` : ''}`)
    }
    case 'workspace.agents.find': {
      const params = new URLSearchParams()
      for (const key of ['title', 'name', 'paneId', 'id', 'project'] as const) {
        const value = args[key]
        if (typeof value === 'string' && value.trim()) params.set(key, value.trim())
      }
      if (!params.toString()) return { error: 'pass title, name, paneId or id' }
      return api(`/api/agents/find?${params}`)
    }
    case 'workspace.providers': {
      const prefer = typeof args.prefer === 'string' && args.prefer.trim() ? `?prefer=${encodeURIComponent(args.prefer.trim())}` : ''
      return api(`/api/providers${prefer}`)
    }
    case 'workspace.agents.lastMessage': {
      if (typeof args.host === 'string' && args.host.trim()) {
        if (typeof args.paneId !== 'string' || !args.paneId.trim()) return { error: 'with host, pass paneId (from workspace.link.peers)' }
        return api(`/api/link/${encodeURIComponent(args.host.trim())}/last-message?${new URLSearchParams({ paneId: args.paneId.trim() })}`)
      }
      const sessionId = typeof args.paneId === 'string' && args.paneId.trim() ? args.paneId.trim() : typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
      if (!sessionId) return { error: 'paneId (or sessionId) required, from workspace.agents.list' }
      const params = new URLSearchParams({ sessionId })
      if (typeof args.maxChars === 'number' && Number.isFinite(args.maxChars)) params.set('maxChars', String(Math.floor(args.maxChars)))
      return api(`/api/agents/last-message?${params}`)
    }
    case 'workspace.agents.interrupted': {
      const want = args.continue === 'all' ? 'all' : Array.isArray(args.continue) ? args.continue.filter((p): p is string => typeof p === 'string') : undefined
      if (!want) return api('/api/agents/interrupted')
      if (args.apply !== true) {
        const report = (await api('/api/agents/interrupted')) as { agents?: Array<{ paneId: string; title: string; run?: unknown; continue?: { status: string } }> }
        const agents = (report.agents ?? []).filter((a) => want === 'all' || want.includes(a.paneId))
        return { dryRun: true, wouldContinue: agents.map((a) => ({ paneId: a.paneId, title: a.title, via: a.run ? 'graph.resume' : 'typed "continue" (untouched composer only)' })), note: 'Pass apply:true to continue them.' }
      }
      return api('/api/agents/interrupted/continue', { method: 'POST', body: JSON.stringify({ paneIds: want }) })
    }
    case 'workspace.agents.interactions': {
      const q = new URLSearchParams()
      for (const key of ['id', 'before', 'limit', 'taskId', 'target', 'status']) if (args[key] !== undefined) q.set(key, String(args[key]))
      if (args.archived) q.set('archived', '1')
      return api(`/api/agents/interactions?${q}`)
    }
    case 'workspace.agents.inbox': {
      // 524: take back a message you sent that is still waiting (by the interactionId its parked result carried).
      const withdraw = String(args.withdraw ?? '').trim()
      if (withdraw) return api('/api/agents/inbox/withdraw', { method: 'POST', body: JSON.stringify({ interactionId: withdraw, ...(typeof args.reason === 'string' ? { reason: args.reason } : {}) }) })
      // 582: no pane = your own (this pane's PTY id). Whether it IS yours, Workspace decides by your pane token alone.
      const id = String(args.paneId ?? args.sessionId ?? process.env.HORMESIS_PANE_ID ?? '').trim()
      if (!id) return { error: 'paneId (or sessionId) required' }
      return api(`/api/agents/inbox?sessionId=${encodeURIComponent(id)}`)
    }
    case 'workspace.agents.role': {
      const resolve = String(args.resolve ?? '').trim()
      if (resolve) return api(`/api/agents/roles/resolve?role=${encodeURIComponent(resolve)}`)
      const role = String(args.claim ?? args.role ?? '').trim()
      if (!role) return api('/api/agents/roles')
      return api('/api/agents/roles', {
        method: 'POST',
        body: JSON.stringify({
          role,
          release: args.release === true ? true : undefined,
          handoff: typeof args.handoff === 'string' ? args.handoff : undefined,
          announce: typeof args.announce === 'string' ? args.announce : undefined,
          paneId: typeof args.paneId === 'string' ? args.paneId : undefined,
        }),
      })
    }
    case 'workspace.agents.queueInput': {
      const sessionId = String(args.sessionId ?? args.paneId ?? '').trim()
      const role = String(args.role ?? '').trim()
      const prompt = String(args.prompt ?? '')
      if (!prompt) return { error: 'prompt required' }
      // 529: a pane on a linked Workspace.
      if (typeof args.host === 'string' && args.host.trim()) {
        if (args.founderQuote !== undefined) return { error: 'founderQuote cannot cross to a linked Workspace: a cross-machine message carries no authority there. Nothing was sent.' }
        if (typeof args.paneId !== 'string' || !args.paneId.trim()) return { error: 'with host, pass paneId (from workspace.link.peers)' }
        return api('/api/link/send', { method: 'POST', body: JSON.stringify({ host: args.host.trim(), paneId: args.paneId.trim(), ...(typeof args.generation === 'string' ? { generation: args.generation } : {}), prompt, ...(typeof args.replyTo === 'string' ? { replyTo: args.replyTo } : {}) }) })
      }
      if (!sessionId && !role) return { error: 'sessionId, paneId or role required — a role ("the reviewer", "integrator of <laneId>") resolves to whoever holds it now; workspace.agents.find finds a pane by title' }
      if (sessionId && role) return { error: 'pass role OR sessionId/paneId, not both' }
      return api('/api/agents/queue-input', {
        method: 'POST',
        body: JSON.stringify({ ...(role ? { role } : { sessionId }), prompt, interactionKind: args.interactionKind, replyTo: args.replyTo, continuesTask: args.continuesTask, replacesTask: args.replacesTask, ...(args.founderQuote !== undefined ? { founderQuote: args.founderQuote } : {}), ...(args.priority !== undefined ? { priority: args.priority } : {}), ...(args.priorityReason !== undefined ? { priorityReason: args.priorityReason } : {}) }),
      })
    }
    case 'workspace.link.list': {
      const r = await api<Record<string, unknown>>('/api/link')
      return args.forcedCommand === true ? { ...r, forcedCommand: await api('/api/link/forced-command') } : r
    }
    case 'workspace.link.pair': {
      if (typeof args.code !== 'string' || !args.code.trim()) return api('/api/link/offer', { method: 'POST', body: '{}' })
      if (typeof args.reach !== 'string' || !args.reach.trim()) return { error: "with code, pass reach: 'ssh user@host[:port]'" }
      return api('/api/link/pair', { method: 'POST', body: JSON.stringify({ code: args.code, reach: args.reach }) })
    }
    case 'workspace.link.peers': {
      if (typeof args.host !== 'string' || !args.host.trim()) return { error: 'host required (workspace.link.list)' }
      return api(`/api/link/${encodeURIComponent(args.host.trim())}/peers`)
    }
    case 'workspace.link.selectProjects': {
      if (typeof args.link !== 'string' || !args.link.trim()) return { error: 'link required' }
      const body = {
        ...(Array.isArray(args.projects) ? { projects: args.projects.filter((x): x is string => typeof x === 'string') } : {}),
        ...(typeof args.message === 'boolean' ? { message: args.message } : {}),
        ...(typeof args.presence === 'boolean' ? { presence: args.presence } : {}),
        ...(typeof args.lastMessage === 'boolean' ? { lastMessage: args.lastMessage } : {}),
      }
      return api(`/api/link/${encodeURIComponent(args.link.trim())}/grants`, { method: 'POST', body: JSON.stringify(body) })
    }
    case 'workspace.link.receipt': {
      if (typeof args.op !== 'string' || !args.op.trim()) return { error: 'op required (from queueInput({ host }))' }
      return api(`/api/link/receipt/${encodeURIComponent(args.op.trim())}`)
    }
    case 'workspace.link.connect': {
      if (typeof args.link !== 'string' || !args.link.trim()) return { error: 'link required' }
      const link = encodeURIComponent(args.link.trim())
      if (typeof args.reach === 'string' && args.reach.trim()) await api(`/api/link/${link}/reach`, { method: 'POST', body: JSON.stringify({ reach: args.reach.trim() }) })
      return api(`/api/link/${link}/connect`, { method: 'POST', body: '{}' })
    }
    case 'workspace.link.revoke': {
      if (typeof args.link !== 'string' || !args.link.trim()) return { error: 'link required' }
      return api(`/api/link/${encodeURIComponent(args.link.trim())}/revoke`, { method: 'POST', body: '{}' })
    }
    case 'workspace.daily.add': {
      const text = String(args.text ?? '').trim()
      if (!text) return { error: 'text required' }
      return api('/api/daily/add', {
        method: 'POST',
        body: JSON.stringify({
          text,
          done: args.done === false ? false : true,
          date: typeof args.date === 'string' ? args.date : undefined,
        }),
      })
    }
    case 'workspace.agents.notify': {
      const message = String(args.message ?? '')
      if (!message) return { error: 'message required' }
      return api('/api/notify', {
        method: 'POST',
        body: JSON.stringify({
          message,
          title: typeof args.title === 'string' ? args.title : undefined,
          topic: typeof args.topic === 'string' ? args.topic : undefined,
          priority: typeof args.priority === 'number' ? args.priority : undefined,
          server: typeof args.server === 'string' ? args.server : undefined,
        }),
      })
    }

    case 'workspace.guide': {
      const params = new URLSearchParams()
      if (typeof args.role === 'string' && args.role.trim()) params.set('role', args.role.trim())
      if (typeof args.section === 'string' && args.section.trim()) params.set('section', args.section.trim())
      const qs = params.toString()
      // Markdown, returned as text (not JSON-escaped) so the guide reads as written.
      const r = await api<{ role: string | null; sections: string[]; text: string }>(`/api/guide${qs ? `?${qs}` : ''}`)
      return r.sections.length ? `${r.text}\n\n(${r.role} sections: ${r.sections.join(' · ')})` : r.text
    }
    case 'workspace.toast': {
      const title = String(args.title ?? '').trim()
      if (!title) return { error: 'title required' }
      return api('/api/toast', {
        method: 'POST',
        body: JSON.stringify({
          title,
          notificationKind: ['routine', 'question', 'permission', 'failure'].includes(String(args.notificationKind)) ? args.notificationKind : undefined,
          incidentId: typeof args.incidentId === 'string' ? args.incidentId.slice(0,200) : undefined,
          detail: typeof args.detail === 'string' ? args.detail : undefined,
          severity:
            args.severity === 'warn' || args.severity === 'error' ? args.severity : 'info',
          ttlMs: typeof args.ttlMs === 'number' ? args.ttlMs : undefined,
        }),
      })
    }

    case 'workspace.openSshPane': {
      const target = String(args.target ?? '').trim()
      if (!target) return { error: 'target required (user@host or ssh-config alias)' }
      const remoteCommand =
        typeof args.remoteCommand === 'string' ? args.remoteCommand.trim() : ''
      const sshArgs = ['-t', target]
      if (remoteCommand) sshArgs.push(remoteCommand)
      const projectId =
        (typeof args.projectId === 'string' ? args.projectId : null) ??
        (await resolveProjectId())
      const title =
        (typeof args.title === 'string' ? args.title : null) ??
        `⌁ ${target}${remoteCommand ? ` · ${remoteCommand.split(' ')[0]}` : ''}`
      return api('/api/panes', {
        method: 'POST',
        body: JSON.stringify({
          projectId: projectId ?? undefined,
          kind: 'ssh',
          ssh: sshArgs,
          title: title.slice(0, 60),
        }),
      })
    }

    case 'workspace.getPlan': {
      const projectId = String(args.projectId ?? '')
      if (!projectId) return { error: 'projectId required' }
      return api(`/api/projects/${encodeURIComponent(projectId)}/plan`)
    }

    case 'workspace.setPlan': {
      const projectId = String(args.projectId ?? '')
      const content = String(args.content ?? '')
      if (!projectId || typeof args.content !== 'string') {
        return { error: 'projectId and content required' }
      }
      return api(`/api/projects/${encodeURIComponent(projectId)}/plan`, {
        method: 'PUT',
        body: JSON.stringify({ content }),
      })
    }

    case 'workspace.createProject': {
      const body: Record<string, unknown> = { name: args.name }
      if (typeof args.projectPath === 'string') body.projectPath = args.projectPath
      if (typeof args.parentId === 'string') body.parentId = args.parentId
      if (typeof args.icon === 'string') body.icon = args.icon
      if (args.separate === true) body.separate = true
      if (!body.name) return { error: 'name required' }
      return api('/api/projects', {
        method: 'POST',
        body: JSON.stringify(body),
      })
    }

    case 'workspace.scanForProjects': {
      const params = new URLSearchParams()
      if (typeof args.root === 'string') params.set('root', args.root)
      if (typeof args.maxDepth === 'number') params.set('maxDepth', String(args.maxDepth))
      const qs = params.toString()
      return api(`/api/scan${qs ? `?${qs}` : ''}`)
    }

    case 'workspace.getTimeline': {
      const params = new URLSearchParams()
      if (typeof args.pastDays === 'number') params.set('pastDays', String(args.pastDays))
      if (typeof args.futureDays === 'number') params.set('futureDays', String(args.futureDays))
      const qs = params.toString()
      return api(`/api/timeline${qs ? `?${qs}` : ''}`)
    }

    case 'workspace.getGitStatus': {
      const projectId = String(args.projectId ?? '')
      if (!projectId) return { error: 'projectId required' }
      const force = args.force === true ? '?force=true' : ''
      return api(`/api/projects/${encodeURIComponent(projectId)}/git${force}`)
    }

    case 'workspace.railway.listProjects':
      return api('/api/railway/projects')

    case 'workspace.railway.link': {
      const projectId = String(args.projectId ?? '')
      if (!projectId) return { error: 'projectId required' }
      return api(`/api/projects/${encodeURIComponent(projectId)}/railway/link`, {
        method: 'POST',
        body: JSON.stringify({
          railwayProjectId: typeof args.railwayProjectId === 'string' ? args.railwayProjectId : null,
          railwayServiceId: typeof args.railwayServiceId === 'string' ? args.railwayServiceId : null,
          railwayEnvironmentId: typeof args.railwayEnvironmentId === 'string' ? args.railwayEnvironmentId : null,
        }),
      })
    }

    case 'workspace.railway.getStatus': {
      const projectId = String(args.projectId ?? '')
      if (!projectId) return { error: 'projectId required' }
      return api(`/api/projects/${encodeURIComponent(projectId)}/railway/status`)
    }

    case 'workspace.railway.listDeployments': {
      const projectId = String(args.projectId ?? '')
      if (!projectId) return { error: 'projectId required' }
      const params = new URLSearchParams()
      if (typeof args.limit === 'number') params.set('limit', String(args.limit))
      const qs = params.toString()
      return api(`/api/projects/${encodeURIComponent(projectId)}/railway/deployments${qs ? `?${qs}` : ''}`)
    }

    case 'workspace.claude.listActiveProcesses':
      return api('/api/claude/processes')

    case 'workspace.claude.killProcess': {
      const pid = Number(args.pid)
      if (!Number.isFinite(pid) || pid <= 0) return { error: 'pid required' }
      return api('/api/claude/kill', {
        method: 'POST',
        body: JSON.stringify({ pid }),
      })
    }

    case 'workspace.claude.attach': {
      const pid = Number(args.pid)
      if (!Number.isFinite(pid) || pid <= 0) return { error: 'pid required' }
      // Resolve the process so we can read its cwd + sessionId.
      const procs = await api<Array<{
        pid: number; cwd: string | null; sessionId: string | null; agent: string; workspaceOwned?: boolean
      }>>('/api/claude/processes')
      const proc = procs.find((p) => p.pid === pid)
      if (!proc) return { error: `no process with pid ${pid} found` }
      if (!proc.sessionId) return { error: `process ${pid} has no resolvable conversation id; cannot attach` }
      if (proc.workspaceOwned !== true) return { error: 'External or unattributed writer is still live; attach will not start a second writer or kill the original. Stop it explicitly, then use resumeSessionId.', code: 'provider-root-conflict' }
      const spawn = await api<{ paneId: string; sessionId: string; tabId: string }>(
        '/api/panes',
        {
          method: 'POST',
          body: JSON.stringify({
            kind: proc.agent === 'codex' ? 'codex' : 'claude',
            cwd: proc.cwd ?? undefined,
            resumeSessionId: proc.sessionId,
            requireExistingResume: true,
            title: `▶ resumed ${proc.sessionId.slice(0, 8)}`,
          }),
        },
      )
      return { attached: { ...spawn, originalPid: pid, providerSessionId: proc.sessionId }, killed: false }
    }

    case 'workspace.claude.attachMany': {
      const filter = (args.filter ?? {}) as { cwdContains?: string; domainId?: string; excludeWorkspace?: boolean }
      const dryRun = !!args.dryRun
      // Find candidates.
      const procs = await api<Array<{
        pid: number; cwd: string | null; sessionId: string | null
        agent: string; ppid: number | null; command: string; workspaceOwned?: boolean
      }>>('/api/claude/processes')
      const candidates = procs.filter((p) => {
        if (filter.cwdContains && (!p.cwd || !p.cwd.includes(filter.cwdContains))) return false
        return true
      })
      const plan = candidates.map((p) => ({
        pid: p.pid,
        cwd: p.cwd,
        sessionId: p.sessionId,
        skip: !p.sessionId ? 'no resolvable session id' : p.workspaceOwned !== true ? 'external or unattributed live writer; stop explicitly before resume' : null,
      }))
      if (dryRun) {
        return { matched: candidates.length, plan, domain: { preserved: true, created: false } }
      }
      const attached: Array<unknown> = []
      const skipped: Array<unknown> = []
      const failures: Array<unknown> = []
      for (const p of candidates) {
        if (!p.sessionId) {
          skipped.push({ pid: p.pid, reason: 'no sessionId' })
          continue
        }
        if (p.workspaceOwned !== true) { skipped.push({ pid: p.pid, reason: 'external or unattributed live writer; no second writer or automatic kill' }); continue }
        try {
          const spawn = await api<{ paneId: string; sessionId: string; tabId: string }>(
            '/api/panes',
            {
              method: 'POST',
              body: JSON.stringify({
                kind: p.agent === 'codex' ? 'codex' : 'claude',
                cwd: p.cwd ?? undefined,
                resumeSessionId: p.sessionId,
                requireExistingResume: true,
                title: `▶ ${p.sessionId.slice(0, 8)}`,
              }),
            },
          )
          attached.push({ pid: p.pid, sessionId: p.sessionId, paneId: spawn.paneId })
        } catch (err) {
          failures.push({ pid: p.pid, error: err instanceof Error ? err.message : String(err) })
        }
      }
      return {
        matched: candidates.length,
        attached,
        skipped,
        failures,
        domain: { preserved: true, created: false },
      }
    }

    case 'workspace.projects.setColor': {
      const projectId = String(args.projectId ?? '')
      if (!projectId) return { error: 'projectId required' }
      return api(`/api/projects/${encodeURIComponent(projectId)}/color`, {
        method: 'PATCH',
        body: JSON.stringify({ colorId: args.colorId ?? null }),
      })
    }

    case 'workspace.projects.detectIcon': {
      const projectId = String(args.projectId ?? '')
      if (!projectId) return { error: 'projectId required' }
      const r = (await api(`/api/projects/${encodeURIComponent(projectId)}/icon/detect`, {
        method: 'POST',
        body: JSON.stringify({}),
      })) as { ok?: boolean; dataUrl?: string | null }
      // Drop the data URL. It is a base64 image — tens of thousands of
      // characters — and the caller is an AGENT, which can do nothing with the
      // bytes and pays for every one of them in context. The icon is already
      // persisted server-side; all the caller needs is whether one was found.
      return { ok: !!r?.ok, found: !!r?.dataUrl }
    }

    case 'workspace.projects.setIcon': {
      const projectId = String(args.projectId ?? '')
      const path = String(args.path ?? '')
      if (!projectId) return { error: 'projectId required' }
      if (!path) return { error: 'path required' }
      return api(`/api/projects/${encodeURIComponent(projectId)}/icon`, {
        method: 'POST',
        body: JSON.stringify({ path }),
      })
    }

    case 'workspace.projects.update': {
      const projectId = String(args.projectId ?? '')
      if (!projectId) return { error: 'projectId required' }
      const { projectId: _omit, ...patch } = args
      return api(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      })
    }

    case 'workspace.layout.openIssues': {
      const projectId = args.projectId == null ? null : String(args.projectId)
      return api('/api/issues/open', {
        method: 'POST',
        body: JSON.stringify({ projectId }),
      })
    }
    case 'workspace.issues.list': {
      const projectId = args.projectId == null ? null : String(args.projectId)
      return api('/api/issues/list', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          state: args.state ?? 'open',
          force: !!args.force,
        }),
      })
    }
    case 'workspace.layout.openPreview': {
      const path = String(args.path ?? '')
      if (!path) return { error: 'path required' }
      const projectId = args.projectId == null ? null : String(args.projectId)
      return api('/api/preview', {
        method: 'POST',
        body: JSON.stringify({ path, projectId }),
      })
    }
    case 'workspace.layout.createViewPane': {
      const viewKind = String(args.viewKind ?? '')
      if (!viewKind) return { error: 'viewKind required' }
      return api('/api/views', {
        method: 'POST',
        body: JSON.stringify({
          viewKind,
          projectId: args.projectId ?? null,
          title: args.title,
          initialState: args.initialState,
        }),
      })
    }
    case 'workspace.layout.updateViewState': {
      const tabId = String(args.tabId ?? '')
      const paneId = String(args.paneId ?? '')
      if (!tabId || !paneId) return { error: 'tabId + paneId required' }
      const patch = (args.patch ?? {}) as Record<string, unknown>
      return api(
        `/api/views/${encodeURIComponent(tabId)}/${encodeURIComponent(paneId)}/state`,
        { method: 'POST', body: JSON.stringify({ patch }) },
      )
    }
    case 'workspace.layout.renderComponent': {
      if (!args.spec || typeof args.spec !== 'object') return { error: 'spec (object) required' }
      return api('/api/component', {
        method: 'POST',
        body: JSON.stringify({
          spec: args.spec,
          name: args.name,
          projectId: args.projectId ?? null,
          tabId: args.tabId,
          paneId: args.paneId,
          forHuman: args.forHuman === true ? true : undefined,
        }),
      })
    }
    case 'workspace.layout.listComponents': {
      const qs = typeof args.projectId === 'string' ? `?projectId=${encodeURIComponent(args.projectId)}` : ''
      return api(`/api/components${qs}`)
    }
    case 'workspace.layout.openComponent': {
      const name = String(args.name ?? '')
      if (!name) return { error: 'name required' }
      return api('/api/components/open', {
        method: 'POST',
        body: JSON.stringify({ name, projectId: args.projectId ?? null, forHuman: args.forHuman === false ? false : undefined }),
      })
    }
    case 'workspace.layout.listViewKinds': {
      return api('/api/views/kinds')
    }
    case 'workspace.layout.closeTab': {
      const tabId = String(args.tabId ?? '')
      if (!tabId) return { error: 'tabId required' }
      return api(`/api/tabs/${encodeURIComponent(tabId)}`, { method: 'DELETE' })
    }
    case 'workspace.layout.closePane': {
      const tabId = String(args.tabId ?? '')
      const paneId = String(args.paneId ?? '')
      if (!tabId || !paneId) return { error: 'tabId + paneId required' }
      return api(`/api/panes/${encodeURIComponent(tabId)}/${encodeURIComponent(paneId)}`, {
        method: 'DELETE',
      })
    }
    case 'workspace.layout.splitPane': {
      const tabId = String(args.tabId ?? '')
      const paneId = String(args.paneId ?? '')
      if (!tabId || !paneId) return { error: 'tabId + paneId required' }
      return api(
        `/api/panes/${encodeURIComponent(tabId)}/${encodeURIComponent(paneId)}/split`,
        {
          method: 'POST',
          body: JSON.stringify({
            direction: args.direction,
            kind: args.kind,
            cwd: args.cwd,
            autoCommand: args.autoCommand,
          }),
        },
      )
    }
    case 'workspace.layout.moveTabIntoPane': {
      const sourceTabId = String(args.sourceTabId ?? '')
      const targetTabId = String(args.targetTabId ?? '')
      if (!sourceTabId || !targetTabId) return { error: 'sourceTabId + targetTabId required' }
      return api(`/api/tabs/${encodeURIComponent(sourceTabId)}/move-into`, {
        method: 'POST',
        body: JSON.stringify({
          targetTabId,
          targetPaneId: args.targetPaneId,
          direction: args.direction,
          placement: args.placement,
        }),
      })
    }
    case 'workspace.layout.setPaneSize': {
      const tabId = String(args.tabId ?? '')
      const paneId = String(args.paneId ?? '')
      if (!tabId || !paneId) return { error: 'tabId + paneId required' }
      if (typeof args.ratio !== 'number') return { error: 'ratio (number) required' }
      return api(
        `/api/panes/${encodeURIComponent(tabId)}/${encodeURIComponent(paneId)}/size`,
        { method: 'POST', body: JSON.stringify({ ratio: args.ratio }) },
      )
    }
    case 'workspace.layout.listTabs': {
      const params = new URLSearchParams()
      if (args.projectId === null) params.set('projectId', 'null')
      else if (typeof args.projectId === 'string') params.set('projectId', args.projectId)
      if (typeof args.query === 'string' && args.query) params.set('query', args.query)
      const qs = params.toString()
      return api(`/api/tabs/list${qs ? `?${qs}` : ''}`)
    }
    case 'workspace.layout.activateTab': {
      const tabId = String(args.tabId ?? '')
      if (!tabId) return { error: 'tabId required' }
      return api(`/api/tabs/${encodeURIComponent(tabId)}/activate`, { method: 'POST' })
    }
    case 'workspace.layout.setTabGroup': {
      const tabId = String(args.tabId ?? '')
      if (!tabId) return { error: 'tabId required' }
      const group = args.group == null ? null : String(args.group)
      return api(`/api/tabs/${encodeURIComponent(tabId)}/group`, {
        method: 'POST',
        body: JSON.stringify({ group }),
      })
    }
    case 'workspace.layout.tileFleet': {
      const fleetId = String(args.fleetId ?? '')
      if (!fleetId) return { error: 'fleetId required' }
      return api(`/api/fleet/${encodeURIComponent(fleetId)}/tile`, { method: 'POST' })
    }
    case 'workspace.layout.renamePane': {
      if (typeof args.title !== 'string') return { error: 'title required' }
      return api('/api/panes/rename', {
        method: 'POST',
        body: JSON.stringify({ title: args.title, tabId: args.tabId, paneId: args.paneId }),
      })
    }
    case 'workspace.layout.renameTab': {
      if (typeof args.title !== 'string') return { error: 'title (string) required' }
      const tabId = args.tabId ? String(args.tabId) : undefined
      return api('/api/tabs/rename', {
        method: 'POST',
        body: JSON.stringify({ tabId, title: args.title }),
      })
    }

    case 'workspace.agents.archive': {
      // 527: paneId is [paneId]; any other key refuses the call, so a named target never runs the global preview.
      const checked = archiveArgs(args, acceptedArgs('workspace.agents.archive'))
      if (!checked.ok) return { error: checked.error, code: checked.code }
      return api('/api/agents/archive', { method: 'POST', body: JSON.stringify(checked.body) })
    }
    case 'workspace.agents.unarchive': {
      if (!Array.isArray(args.paneIds) || !args.paneIds.length) return { error: 'paneIds (string[]) required' }
      return api('/api/agents/unarchive', { method: 'POST', body: JSON.stringify({ paneIds: args.paneIds }) })
    }
    case 'workspace.permaAgents.list': {
      const params = new URLSearchParams()
      if (typeof args.projectId === 'string' && args.projectId) params.set('projectId', args.projectId)
      const q = params.toString()
      return api(`/api/perma-agents${q ? `?${q}` : ''}`)
    }
    case 'workspace.permaAgents.validate': {
      return api('/api/perma-agents/validate', {
        method: 'POST',
        body: JSON.stringify({ id: args.id, definition: args.definition, projectId: args.projectId }),
      })
    }
    case 'workspace.permaAgents.runNow': {
      return api('/api/perma-agents/run-now', {
        method: 'POST',
        body: JSON.stringify({ id: args.id, projectId: args.projectId }),
      })
    }
    case 'workspace.permaAgents.template': {
      return api('/api/perma-agents/template', {
        method: 'POST',
        body: JSON.stringify({ template: args.template, id: args.id, release: args.release, integrator: args.integrator, displayName: args.displayName, projectId: args.projectId }),
      })
    }
    case 'workspace.agents.priority': {
      return api('/api/agents/priority', {
        method: 'POST',
        body: JSON.stringify({ paneId: args.paneId, sessionId: args.sessionId, priority: args.priority, priorityReason: args.priorityReason, ...(args.reset === true ? { reset: true } : {}) }),
      })
    }
    case 'workspace.agents.keepAlive': {
      return api('/api/agents/keep-alive', {
        method: 'POST',
        body: JSON.stringify({ reason: args.reason, until: args.until, paneId: args.paneId, off: args.off === true }),
      })
    }
    case 'workspace.health.list': {
      const params = new URLSearchParams()
      if (typeof args.severity === 'string' && args.severity) params.set('severity', args.severity)
      if (typeof args.invariant === 'string' && args.invariant.trim()) params.set('invariant', args.invariant.trim())
      if (args.compact === true) params.set('compact', 'true')
      if (args.refresh === true) params.set('refresh', 'true')
      const qs = params.toString()
      return api(`/api/health/findings${qs ? `?${qs}` : ''}`)
    }
    case 'workspace.health.clearStaleLimit': {
      if (typeof args.paneId !== 'string' || !args.paneId) return { error: 'paneId required' }
      return api('/api/health/clear-stale-limit', { method: 'POST', body: JSON.stringify({ paneId: args.paneId }) })
    }
    case 'workspace.health.act': {
      if (typeof args.findingId !== 'string' || typeof args.action !== 'string') return { error: 'findingId and action required (from workspace.health.list)' }
      return api('/api/health/act', {
        method: 'POST',
        body: JSON.stringify({ findingId: args.findingId, action: args.action, apply: args.apply === true, planId: args.planId, paneIds: args.paneIds }),
      })
    }

    case 'workspace.agents.prune': {
      return api('/api/agents/prune', {
        method: 'POST',
        body: JSON.stringify({
          dryRun: args.dryRun === false ? false : true,
          olderThan: args.olderThan,
          scope: args.scope,
          action: args.action,
          planId: args.planId,
          paneIds: args.paneIds,
        }),
      })
    }

    default:
      throw new Error(`Unknown tool: ${name}`)
  }
}

async function main() {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error(`[hormesis-workspace-mcp] ready (api=${API_BASE})`)
}

main().catch((err) => {
  console.error('[hormesis-workspace-mcp] fatal:', err)
  process.exit(1)
})

process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
