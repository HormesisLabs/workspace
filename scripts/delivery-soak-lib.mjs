/**
 * 324 delivery soak — the pure parts (no app, no Claude): scenario plan, receipt rule, rig files, environments and
 * the report. scripts/delivery-soak.mjs drives the real app with them; scripts/delivery-soak.test.mjs tests them.
 *
 * HomeroomBuster shape: a scenario is a named fault/condition (an idle stretch, a sleep, a restart, an update) plus
 * ONE invariant — "the message lands in the receiver's transcript, where the MODEL sees it, within 60 s, and nothing
 * was typed" — every event goes to a JSONL timeline, and the run ends in a report with a PASS/FAIL per scenario.
 */
import { readdirSync, readFileSync, statSync, existsSync, realpathSync } from 'node:fs'
import { join, dirname, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const RECEIPT_WINDOW_MS = 60_000
export const MIN = 60_000

/**
 * The scenarios. `receiver` picks one of the two receiver panes so independent idle clocks run side by side (A beside
 * G/H/D, B beside C); `after` orders the ones that restart the app. `short` = the release gate (founder-build).
 */
export const SCENARIOS = {
  A: { title: 'receiver idle 2 min', idleMs: 2 * MIN, receiver: 'r2', lane: 1, short: true },
  G: { title: 'busy receiver (gets it at the next tool)', receiver: 'r1', lane: 0, short: true, busy: true },
  // D before H: the archive (rightly) keeps a pane a human just typed into.
  D: { title: 'after the receiver pane sleeps and wakes (308)', receiver: 'r1', lane: 0, short: true, sleepWake: true, idleMs: 30_000 },
  H: { title: 'receiver with a human draft (never typed; delivered after)', receiver: 'r1', lane: 0, short: true, draft: true, idleMs: 20_000 },
  B: { title: "receiver idle 15 min (past Claude's 600 s async-hook limit)", idleMs: 15 * MIN, receiver: 'r2', lane: 1, phase: 1 },
  C: { title: 'receiver idle 35 min', idleMs: 35 * MIN, receiver: 'r1', lane: 0, phase: 1 },
  E: { title: 'after a full app quit and relaunch', receiver: 'r1', lane: 0, phase: 2, restart: true, idleMs: 2 * MIN },
  F: { title: 'after a simulated app update that rewrites settings.json hooks (then idle 11 min)', receiver: 'r1', lane: 0, phase: 3, update: true, idleMs: 11 * MIN },
  // 318: a lead wrote the receiver's PTY id down before it slept; the wake re-mints it. The old id must still reach the pane.
  I: { title: "addressed by the receiver's OLD sessionId after it sleeps and wakes (318)", receiver: 'r2', lane: 1, sleepWake: true, oldId: true, idleMs: 30_000 },
  // 505: its own panes (a lead recorded on Fable, its approvals helper (Sonnet by default, 505b), a worker it spawned); last, not in the gate.
  J: { title: "approvals helper (505): a Fable lead's worker hits a permission prompt; the Sonnet helper gets it, never the lead", lane: 0, phase: 4, approvals: true, idleMs: 60_000 },
  // 571: real claude through a full budget, on a dirty shared tree; its own pane, not in the gate. Its `receiver` is the
  // pane it CLOSES for good to free the slot (runQueued). release331 integration: K runs before M (M must stay last) and
  // closes r1, which no later scenario uses; on its branch it closed r2, which would leave M without its receiver.
  K: { title: 'a spawn queued at a full budget: its brief and a message wait, and each lands once when a slot frees (571)', receiver: 'r1', lane: 0, phase: 5, queued: true },
  // 578: an idle agent is moved, and the resumed Claude's SessionStart poll is its only way to get a message. Last: the move
  // leaves the pane pinned to a folder its Claude does not run in (MOVE_TARGET_ACCOUNT_ID), so nothing should follow it.
  // Phase 6 (release331 integration; 5 on its branch): after 571's K, alone.
  M: { title: 'after an account move (578): the resumed Claude binds and a queued message arrives by its hook', receiver: 'r2', lane: 1, phase: 6, accountMove: true, idleMs: 30_000 },
  // 643 (640): its own pane `l`, no receiver. A stub `claude` (the rig's, argv0 `claude`) stands in for Claude at its weekly
  // limit; no walled account and no account change. Last of all: its red-memory step may put the other panes to sleep.
  L: { title: 'limit-stopped (640): the stopped pane frees its slot, a message to it is held, red memory parks it, and the real Claude resumes and gets the message once', lane: 0, phase: 7, limitStop: true },
  // 644: its own pane `n`, like L, but its stub shows Claude 2.1.326's rate-limit menu with paid rows and runs Claude's StopFailure
  // hook; automatic moves are on with the pool [the launching account, the rig's move target], the target given room by a plan
  // reading. Needs `--account` (the move target, as M). After L: never in the gate.
  N: { title: 'limit menu + automatic move (644): the stopped pane frees its slot, nothing picks a paid row, automatic moves take it to the pool account with room, and the held message lands once', lane: 0, phase: 8, limitStop: true, limitMove: true },
  // 652 item 1: its own pane `rr`, spawned by the sender (its lead). Needs `--account` AND `--account2`: two REAL signed-in
  // account folders, used in place (no credential is read or copied). Alone: the rig then opens only the sender.
  R: { title: 'resume on another account (652): openClaudePane({ resumeSessionId, account }) moves the asleep pane to the second real account, and the conversation continues there', lane: 0, phase: 9, resumeAccount: true, byNameOnly: true },
  // 667c: the project's Secretary, live, on a real patch lane (sender = its lead, r1 = owner, r2 = reviewer). By name only:
  // it starts a lead pane and a real Claude on claude-sonnet-5-5 (two short turns), and waits out the 5 min idle timer (~20 min).
  S: { title: 'project Secretary (667): a routine lane line starts it on Sonnet 5.5, a review FAIL reaches the lead, the idle timer puts it to sleep and frees its slot, and the next routine line wakes it', lane: 0, phase: 10, secretary: true, byNameOnly: true },
  // 701: the Program Status Protocol (OSC 7501) in real panes: handshake answered, a status-report turn calm, AskUserQuestion and a permission
  // prompt loud, 10 sleep/wake resumes with no missed handshake, Codex reporting unasked, a crash leaving no stale report. By name only;
  // needs a rig tree with FEATURES.programStatus on. Last of all: it kills a Claude and opens a Codex.
  T: { title: 'status standard (701): the OSC 7501 handshake is answered, a status turn is calm, a question and a permission are loud, 10 resumes report, Codex reports unasked, a crash leaves no stale report', lane: 0, phase: 11, statusStandard: true, byNameOnly: true },
  // L1 (3 Dec, founder: "agents should be woken up if they have a message; otherwise they shouldn't be checking in a loop"):
  // r2 is put to sleep and woken once by the rig, so its only hook is a SessionStart(resume) wake poll and no turn follows.
  // With FEATURES.idleClockV2 on, the app's own archive timer must put it to sleep after at least two empty poll renewals;
  // its Claude, its poll helper and its PTY's processes must be seen to exit; then ONE message to its pre-sleep PTY id wakes
  // it on the same conversation and lands exactly once, by a hook, never typed. By name only; needs a rig tree with
  // FEATURES.idleClockV2 on (~25 min). Last: the timer may put the other rig panes to sleep too.
  W: { title: 'idle sleep (L1): a resumed idle pane with only its wake poll is put to sleep by the timer, holds no poll, process or slot asleep, and one message wakes it and lands once', receiver: 'r2', lane: 0, phase: 12, idleSleep: true, byNameOnly: true },
}
export const SHORT = Object.keys(SCENARIOS).filter((k) => SCENARIOS[k].short)
/** 652: a scenario that needs a second real account (R) runs only when named, never in --full. */
export const FULL = Object.keys(SCENARIOS).filter((k) => !SCENARIOS[k].byNameOnly)

/** Parse `--scenarios A,D` / `--short` / `--full` into an ordered, validated list. */
export function pickScenarios({ list, short, full } = {}) {
  if (list) {
    const ids = String(list).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
    const bad = ids.filter((id) => !SCENARIOS[id])
    if (bad.length) throw new Error(`unknown scenario(s) ${bad.join(', ')}; known: ${Object.keys(SCENARIOS).join(', ')}`)
    return Object.keys(SCENARIOS).filter((id) => ids.includes(id))
  }
  if (full) return FULL
  if (short) return SHORT
  return SHORT
}

/**
 * Group the picked scenarios into phases (run one after another); inside a phase, each lane runs its scenarios in
 * order and the lanes run side by side (they use different receivers, so their idle clocks are independent).
 */
export function planPhases(ids) {
  const phases = new Map()
  for (const id of ids) {
    const s = SCENARIOS[id]
    const p = s.phase ?? 0
    if (!phases.has(p)) phases.set(p, new Map())
    const lanes = phases.get(p)
    if (!lanes.has(s.lane)) lanes.set(s.lane, [])
    lanes.get(s.lane).push(id)
  }
  return [...phases.keys()].sort((a, b) => a - b).map((p) => [...phases.get(p).entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l))
}

/** Rough wall-clock of a plan (for the gate's 10-minute budget and the log). */
export function estimateMs(ids) {
  const setup = 90_000
  const per = (id) => {
    const s = SCENARIOS[id]
    return (s.idleMs ?? 0) + 30_000 + (s.busy ? 45_000 : 0) + (s.sleepWake || s.accountMove ? 60_000 : 0) + (s.restart || s.update ? 90_000 : 0) + (s.limitStop ? 8 * MIN : 0) + (s.statusStandard ? 40 * MIN : 0)
  }
  return setup + planPhases(ids).reduce((sum, lanes) => sum + Math.max(...lanes.map((l) => l.reduce((t, id) => t + per(id), 0))), 0)
}

/** The envelope marker every hook channel (wake, PostToolUse/Stop context, a queued wake) carries; typed text never. */
export const HOOK_ENVELOPE = 'HW-MESSAGES-'

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : typeof b === 'string' ? b : '')).join('\n')
  return ''
}

/**
 * Where did `token` reach the model in this transcript entry? (277 transcript-tail-token.ts, extended with the
 * PostToolUse/Stop channel measured in real transcripts: attachment `hook_additional_context`.)
 *   'wake'          user entry `<task-notification>` (an idle agent woken by its poll)
 *   'queued'        attachment queued_command carrying the hook envelope (a wake Claude queued into a running turn)
 *   'hook-context'  attachment hook_additional_context (PostToolUse / Stop handover)
 *   'typed'         a user prompt or queued command WITHOUT the hook envelope: Workspace typed it — a 277 violation
 *   null            not a model-facing receipt (queue-operation, hook_success, system messages…)
 */
export function classifyEntry(entry, token) {
  if (!token || !entry || typeof entry !== 'object') return null
  if (entry.type === 'attachment') {
    const a = entry.attachment ?? {}
    if (a.type === 'queued_command') {
      const p = textOf(a.prompt)
      if (!p.includes(token)) return null
      return p.includes(HOOK_ENVELOPE) || p.includes('<task-notification>') ? 'queued' : 'typed'
    }
    if (a.type === 'hook_additional_context') return textOf(a.content).includes(token) ? 'hook-context' : null
    return null
  }
  if (entry.type !== 'user') return null
  const t = textOf(entry.message?.content)
  if (!t.includes(token)) return null
  if (entry.toolUseResult !== undefined || (Array.isArray(entry.message?.content) && entry.message.content.some((b) => b?.type === 'tool_result'))) return null
  return t.startsWith('<task-notification>') || t.includes(HOOK_ENVELOPE) ? 'wake' : 'typed'
}

/** The rig's renderer page among CDP pages. Its URL is a file:// URL, percent-encoded: a tree under
 *  "Application Support" (a worker tree) reads ".../Application%20Support/...", so compare decoded (505).
 *  release325: 505 and 506 fixed this twice; the match is 506's `isRendererPage` (the exact index.html, both sides
 *  resolved through links), so a sibling `dist/renderer-old` or a tree spelled through /var never matches. */
export function rendererPageOf(pages, tree) {
  return pages.find((p) => isRendererPage(p.url, tree))
}

/** 505 J: does any of these transcripts mention `needle` at all (any entry, any channel)? */
export function mentions(files, needle) {
  for (const f of files) { try { if (readFileSync(f, 'utf8').includes(needle)) return f } catch { /* gone */ } }
  return null
}

/** Claude's project folder name for a cwd (every non-alphanumeric character becomes '-'). */
export function projectSlug(cwd) {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/** Claude keeps a project folder name whole up to this length; longer ones are cut and get a hash suffix, which the rig
 *  cannot compute (measured 26 Oct on 2.1.310: a 205-char slug became 200 chars + "-6w4bjt"). */
export const CLAUDE_SLUG_MAX = 200

/** Every transcript of this cwd (all sessions: a resume may write a new file). */
export function transcriptsFor(configDir, cwds) {
  const out = []
  for (const cwd of cwds) {
    const dir = join(configDir, 'projects', projectSlug(cwd))
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) if (f.endsWith('.jsonl')) out.push(join(dir, f))
  }
  return [...new Set(out)]
}

/** The first model-facing receipt of `token` across `files`, as { channel, at (ms), file }; or null. */
export function findReceipt(files, token) {
  let best = null
  for (const f of files) {
    let raw
    try { raw = readFileSync(f, 'utf8') } catch { continue }
    if (!raw.includes(token)) continue
    for (const line of raw.split('\n')) {
      if (!line.includes(token)) continue
      let e
      try { e = JSON.parse(line) } catch { continue }
      const channel = classifyEntry(e, token)
      if (!channel) continue
      const at = Date.parse(e.timestamp ?? '') || statSync(f).mtimeMs
      if (!best || at < best.at) best = { channel, at, file: f }
    }
  }
  return best
}

/** Did any user turn in `files` carry `text` as a submitted prompt (a human draft must never be sent)? */
export function promptSubmitted(files, text) {
  for (const f of files) {
    let raw
    try { raw = readFileSync(f, 'utf8') } catch { continue }
    for (const line of raw.split('\n')) {
      if (!line.includes(text)) continue
      try {
        const e = JSON.parse(line)
        if (e.type === 'user' && textOf(e.message?.content).includes(text)) return true
        if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && textOf(e.attachment.prompt).includes(text)) return true
      } catch { /* partial line */ }
    }
  }
  return false
}

/** The newest tool_use in `files` whose Bash command contains `needle` (the busy scenario's "it is mid-tool" signal). */
export function toolUseSeen(files, needle, sinceMs) {
  for (const f of files) {
    let raw
    try { raw = readFileSync(f, 'utf8') } catch { continue }
    for (const line of raw.split('\n')) {
      if (!line.includes(needle) || !line.includes('tool_use')) continue
      try {
        const e = JSON.parse(line)
        const at = Date.parse(e.timestamp ?? '')
        if (e.type === 'assistant' && at >= sinceMs && (e.message?.content ?? []).some((b) => b?.type === 'tool_use' && JSON.stringify(b.input ?? {}).includes(needle))) return at
      } catch { /* partial line */ }
    }
  }
  return null
}

/** Variables the soak's app and Claude must never inherit from the launching pane (they route to the live app, or
 *  mark the process as a child session whose transcript is not saved). CLAUDE_CONFIG_DIR is deliberately KEPT: the
 *  rig's Claude runs on the launching account (its credentials are never read by the soak). */
export function isLaunchingPaneVar(name) {
  return name.startsWith('HORMESIS_') || name === 'CLAUDECODE' || name === 'CLAUDE_PID' || name === 'CLAUDE_EFFORT'
    || name.startsWith('CLAUDE_CODE_') || name === 'CODEX_HOME' || name === 'ZDOTDIR'
}

/** The secondary instance's environment. */
export function appEnv(base, { userData, port, zdot }) {
  const env = {}
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !isLaunchingPaneVar(k)) env[k] = v
  // 654: HORMESIS_RIG_QUIT_CONSENT — the rig stops its app with SIGTERM while agents are busy; a build with 654 quits
  // without asking (a secondary instance only; the app reads it once and drops it from its env).
  Object.assign(env, { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: userData, HORMESIS_API_PORT: String(port), ZDOTDIR: zdot, HORMESIS_RIG_QUIT_CONSENT: '1' })
  return env
}

/** The rig's `claude`: refuses unless the pane route is the rig's port, drops child-session markers, pins the
 *  launching account's CLAUDE_CONFIG_DIR, and runs the real CLI on haiku with ONLY the rig's settings (no user
 *  settings, no MCP servers). Workspace adds its own `--settings '{"theme":…}'` to some commands (a resume): the CLI
 *  keeps only the last `--settings`, which would drop the rig's hooks, so the wrapper MERGES each such value into a copy
 *  of the rig's file (the founder's hooks live in user settings, where that collision cannot happen). */
export function claudeWrapper({ realClaude, settings, port, model = 'haiku', configDir, node = process.execPath, merge, limitStub, keepDirs = [] }) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
  return `#!/bin/sh
# 324 delivery soak: the rig's claude (generated; one run only).
if [ "$HORMESIS_API_PORT" != ${q(port)} ]; then
  echo "delivery-soak: refusing to start claude: this pane's route ($HORMESIS_API_PORT) is not the soak app's (${port})" >&2
  exit 97
fi
for v in $(env | sed -n 's/^\\(CLAUDE_CODE_[A-Z_]*\\)=.*/\\1/p'); do unset "$v"; done
unset CLAUDECODE CLAUDE_PID CLAUDE_EFFORT
${configDir ? (keepDirs.length
    // 652 R: a second REAL account folder the app may launch Claude in (a resume moved there); any other value is the launching one.
    ? `# The launching account, unless the app chose the rig's second real account folder.\ncase "\${CLAUDE_CONFIG_DIR:-}" in\n  ${keepDirs.map(q).join('|')}) ;;\n  *) export CLAUDE_CONFIG_DIR=${q(configDir)} ;;\nesac\n`
    : `# The launching account (Workspace leaves CLAUDE_CONFIG_DIR unset for a default-account pane).\nexport CLAUDE_CONFIG_DIR=${q(configDir)}\n`) : ''}${limitStub ? `# 643 L: while the rig has armed the limit stub for THIS folder, Workspace's launch starts the stub (as \`claude\`, a link
# to node) with the same arguments; the rig disarms it once it is up, so every later launch is the real claude.
# 644 N: a second line \`stopfailure\` also has it run Claude's StopFailure hooks from the rig's settings, as Claude does.
if [ -f ${q(limitStub.arm)} ] && [ "$(head -n 1 ${q(limitStub.arm)})" = "$(pwd -P)" ]; then
  export HW_SOAK_LIMIT_REPORT=${q(limitStub.report)}
  if [ "$(sed -n 2p ${q(limitStub.arm)})" = stopfailure ]; then export HW_SOAK_LIMIT_HOOKS=${q(settings)} HW_SOAK_LIMIT_FIRE=${q(limitStub.fire ?? `${limitStub.arm}.fire`)}; fi
  exec ${q(limitStub.link)} ${q(limitStub.script)} "$@"
fi
` : ''}SETTINGS=${q(settings)}
${merge ? `SETTINGS=$(${q(node)} ${q(merge)} ${q(settings)} "$@") || exit 98
i=0
skip=0
for a in "$@"; do
  if [ "$i" = 0 ]; then set --; fi
  i=1
  if [ "$skip" = 1 ]; then skip=0; continue; fi
  case "$a" in --settings) skip=1; continue ;; --settings=*) continue ;; esac
  set -- "$@" "$a"
done
` : ''}# Exec it BY NAME, like a human's \`claude\`: Workspace recognises the agent by its comm (argv[0]) being \`claude\`.
PATH=${q(dirname(realClaude))}:"$PATH"
export PATH
exec ${q(basename(realClaude))} --model ${q(model)} --settings "$SETTINGS" --setting-sources project,local --strict-mcp-config --allowedTools 'Bash(echo:*)' "$@"
`
}

/** The wrapper's merge helper (node): rig settings + every `--settings <json|file>` in argv → one file; prints its path. */
/** The model a launched claude runs: its LAST `--model` (the rig's wrapper puts `--model haiku` first and the app's own
 *  flag follows it; 325.1 soak J). Null without one. */
export function effectiveModel(command) {
  const all = [...String(command ?? '').matchAll(/--model[ =](\S+)/g)]
  return all.length ? all[all.length - 1][1] : null
}
/** 505b: the approvals helper runs Sonnet by default (`HELPER_MODEL_IDS.sonnet`, src/shared/agent-model.ts:24), as an alias or a full id. */
export const isSonnetModel = (model) => /^(sonnet|claude-sonnet-)/.test(model ?? '')

export const MERGE_SETTINGS_JS = `'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const [rig, ...argv] = process.argv.slice(2);
const extra = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--settings' && i + 1 < argv.length) extra.push(argv[++i]);
  else if (argv[i].startsWith('--settings=')) extra.push(argv[i].slice(11));
}
if (!extra.length) { process.stdout.write(rig); process.exit(0); }
const read = (v) => { const t = v.trim(); return JSON.parse(t.startsWith('{') ? t : fs.readFileSync(t, 'utf8')); };
const merged = JSON.parse(fs.readFileSync(rig, 'utf8'));
for (const v of extra) for (const [k, val] of Object.entries(read(v))) if (k !== 'hooks') merged[k] = val;
const body = JSON.stringify(merged, null, 2);
const out = path.join(path.dirname(rig), 'settings.merged-' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 10) + '.json');
fs.writeFileSync(out, body);
process.stdout.write(out);
`

/**
 * 506: is this CDP page the rig app's own renderer (`<tree>/dist/renderer/index.html`)? A CDP url is a URL, not a path:
 * `file://…${tree}/dist/renderer` never matched a tree with a space (%20), `#` or `%` in its path, so every worker tree
 * under "Application Support" was refused. Compared as real paths, the exact file, never a substring (another tree's
 * renderer, `dist/renderer-old`, a non-file page are not ours); query and hash are ignored.
 */
export function isRendererPage(url, tree) {
  let page
  try { page = fileURLToPath(url) } catch { return false }
  const real = (p) => { try { return realpathSync(p) } catch { return resolve(p) } }
  return real(page) === real(resolve(tree, 'dist/renderer/index.html'))
}

/**
 * 324 r3 (LANE-RULES 4 Oct: real-app rigs never show a window on the founder's screen). Preloaded into the rig app's
 * MAIN process with NODE_OPTIONS=--require, before the app's own code: every window is made fully transparent,
 * click-through, never focused or raised (show → showInactive), with a `RIG · ` title; the app gets no Dock icon and
 * cannot steal focus. The window stays "shown" to Chromium on purpose: a hidden window throttles its renderer, and the
 * soak drives the real renderer (the human's Sleep, the human's keystrokes). It removes NODE_OPTIONS at once, so no
 * child (a pane's shell, Claude, a hook) inherits it, and writes every window's state to HW_SOAK_WINDOW_STATUS each
 * second; the soak fails a run in which a window is visible, focused or untagged, or the file is missing.
 * 654: and no dialog. A window's opacity does not reach its sheet: "Quit Hormesis Workspace?" from a rig stopped with
 * busy agents, and a failed start's error box, sat on the founder's screen ("random prompts to quit"). Every message and
 * error box is answered here, off screen, and listed in the status file (`dialogs`): the quit or restart question with
 * its default (Quit: the rig is stopping the app), anything else with its cancel button. A build with 654 never asks
 * (HORMESIS_RIG_QUIT_CONSENT); this covers older trees (control runs) and every other dialog.
 */
export const RIG_TITLE_PREFIX = 'RIG · '

/** 578 M: the account the rig moves a pane to. Its folder is the rig's own, with a made-up identity and no credentials, so
 *  a move writes nothing into a real account. The login does not change: a second login would take credentials the rig
 *  must not copy, so the wrapper keeps Claude on the launching folder and the app's move is what is tested. */
export const MOVE_TARGET_ACCOUNT_ID = 'acct_soakmove'
export const MOVE_TARGET_FOREIGN_RULE = 'Bash(soak-foreign-rule)'
export const moveTargetFiles = () => ({
  '.claude.json': { oauthAccount: { accountUuid: 'soak-move-target-account', emailAddress: 'soak-target@invalid.example' } },
  // Not Workspace's hook set: the move must repair it before it releases anything, and keep what is already there.
  'settings.json': { permissions: { allow: [MOVE_TARGET_FOREIGN_RULE] }, hooks: {} },
})

/** 578 M: a move refuses in a secondary instance, by design (`assertPrimaryForGlobalWrite`). While the rig's marker file
 *  exists, that check alone reads this process as a primary. Every other reader of the flag still sees a secondary: above
 *  all `apiPort`, or the pane's hooks would reach the founder's app on 7020. The rig holds the marker for one move only. */
export const RIG_LIFT_JS = `(() => {
  const fs = require('fs');
  const liftPath = process.env.HW_SOAK_LIFT_PATH;
  delete process.env.HW_SOAK_LIFT_PATH;
  if (!liftPath) return;
  process.env = new Proxy(process.env, {
    get(env, key) {
      if (key === 'HORMESIS_SECONDARY_INSTANCE' && fs.existsSync(liftPath) && /assertPrimaryForGlobalWrite/.test(new Error().stack)) return undefined;
      return Reflect.get(env, key);
    },
  });
})();
`
export const RIG_WINDOW_JS = `'use strict';
const fs = require('fs');
const statusPath = process.env.HW_SOAK_WINDOW_STATUS;
delete process.env.NODE_OPTIONS;
delete process.env.HW_SOAK_WINDOW_STATUS;
${RIG_LIFT_JS}const PREFIX = ${JSON.stringify('RIG · ')};
const tag = (t) => (String(t || '').startsWith(PREFIX) ? String(t) : PREFIX + (t || 'Hormesis Workspace'));
let BrowserWindow = null;
const dialogs = [];
let dialogGuard = 'not installed';
let installed = 0;
let hooked = 0;
let tries = 0;
// A --require preload runs before Electron's own modules exist: install on the first turn where \`app\` does (still
// before the app is ready, so before any window).
function install() {
  let electron;
  try { electron = require('electron'); } catch (e) { electron = null; }
  tries++;
  if (!electron || typeof electron !== 'object' || !electron.app) { setImmediate(install); return; }
  installed = Date.now();
  const app = electron.app;
  BrowserWindow = electron.BrowserWindow;
  app.focus = () => {};
  installDialogGuard(electron.dialog);
  app.whenReady().then(() => { try { if (app.dock) app.dock.hide(); } catch (e) {} });
  app.on('browser-window-created', (_e, win) => {
    hooked++;
    try { win.setOpacity(0); } catch (e) {}
    try { win.setIgnoreMouseEvents(true); } catch (e) {}
    try { win.setSkipTaskbar(true); } catch (e) {}
    try { win.setFocusable(false); } catch (e) {}
    win.show = () => { try { win.showInactive(); } catch (e) {} };
    win.focus = () => {};
    win.moveTop = () => {};
    const setTitle = win.setTitle.bind(win);
    win.setTitle = (t) => setTitle(tag(t));
    try { win.setTitle(win.getTitle()); } catch (e) {}
    win.on('page-title-updated', (ev, t) => { ev.preventDefault(); try { win.setTitle(t); } catch (e) {} });
  });
}
function installDialogGuard(dialog) {
  const QUESTION = /^(Quit|Restart) Hormesis Workspace\\?$/;
  const answer = (o) => {
    o = o || {};
    const buttons = Array.isArray(o.buttons) ? o.buttons.map(String) : [];
    const question = QUESTION.test(String(o.message || ''));
    const cancel = typeof o.cancelId === 'number' ? o.cancelId : Math.max(0, buttons.findIndex((b) => /^(cancel|no)$/i.test(b)));
    const response = question ? (typeof o.defaultId === 'number' ? o.defaultId : 0) : cancel;
    dialogs.push({ at: Date.now(), kind: question ? 'quit-question' : 'message-box', message: String(o.message || '').slice(0, 200), button: buttons[response] ?? null });
    report();
    return { response, checkboxChecked: false };
  };
  // (window, options) or (options).
  const optionsOf = (a, b) => (b && typeof b === 'object' ? b : a);
  try {
    const ask = (a, b) => Promise.resolve(answer(optionsOf(a, b)));
    const askSync = (a, b) => answer(optionsOf(a, b)).response;
    const error = (title, content) => { dialogs.push({ at: Date.now(), kind: 'error-box', message: String(title || '').slice(0, 200), detail: String(content || '').slice(0, 300) }); report(); };
    dialog.showMessageBox = ask;
    dialog.showMessageBoxSync = askSync;
    dialog.showErrorBox = error;
    dialogGuard = dialog.showMessageBox === ask && dialog.showMessageBoxSync === askSync && dialog.showErrorBox === error ? 'installed' : 'did not take';
  } catch (e) { dialogGuard = 'failed: ' + (e && e.message); }
}
setImmediate(install);
function report() {
  if (!statusPath || !BrowserWindow) return;
  try {
    const windows = BrowserWindow.getAllWindows().map((w) => ({ id: w.id, title: w.getTitle(), opacity: w.getOpacity(), shown: w.isVisible(), focused: w.isFocused() }));
    fs.writeFileSync(statusPath, JSON.stringify({ at: Date.now(), installed, tries, hooked, windows, dialogGuard, dialogs }));
  } catch (e) {}
}
setInterval(report, 1000).unref();
`

/** Is the rig app invisible? `status` is RIG_WINDOW_JS's file (null when missing). Returns the problems (none = ok). */
export function rigWindowProblems(status, now = Date.now()) {
  if (!status) return ['the rig window guard never reported (it did not load: the window may be on the screen)']
  if (now - status.at > 10_000) return [`the rig window guard's report is ${Math.round((now - status.at) / 1000)} s old`]
  const out = []
  // 654: the guard answers every dialog off screen; one that is not installed could put a dialog on the founder's screen.
  if (status.dialogGuard !== undefined && status.dialogGuard !== 'installed') out.push(`the rig dialog guard is ${status.dialogGuard}`)
  for (const w of status.windows ?? []) {
    if (w.opacity > 0) out.push(`window ${w.id} "${w.title}" is visible (opacity ${w.opacity})`)
    if (w.focused) out.push(`window ${w.id} "${w.title}" has focus`)
    if (!String(w.title).startsWith(RIG_TITLE_PREFIX)) out.push(`window ${w.id} "${w.title}" has no ${RIG_TITLE_PREFIX.trim()} title`)
  }
  return out
}

/** The rig's zsh dotfiles: nothing of the user's (hermetic), the rig's bin first on PATH. */
export function zdotFiles({ bin }) {
  return {
    '.zshenv': '# 324 delivery soak rig\n',
    '.zprofile': '# 324 delivery soak rig\n',
    '.zshrc': `# 324 delivery soak rig\nexport PATH=${JSON.stringify(bin)}:"$PATH"\nPS1='soak %# '\n`,
  }
}

/** The pre-320 shape of a settings.json: the same hooks with the poll entries' `timeout` removed (what every
 *  founder ≤ 266 install left on disk). The "previous version" of the simulated update when none is given. */
export function withoutPollTimeouts(settingsJson) {
  const json = JSON.parse(JSON.stringify(settingsJson))
  for (const blocks of Object.values(json.hooks ?? {})) {
    for (const b of blocks ?? []) for (const h of b.hooks ?? []) if (/ poll #/.test(h.command ?? '') || / poll$/.test(h.command ?? '')) delete h.timeout
  }
  return json
}

/** Every poll hook entry of ours: `Event:matcher timeout=…` (evidence for the log). */
export function pollEntries(hooks) {
  const out = []
  for (const [ev, blocks] of Object.entries(hooks ?? {})) {
    for (const b of blocks ?? []) for (const h of b.hooks ?? []) if (/hook-toast\.js"? poll/.test(h.command ?? '')) out.push(`${ev}:${b.matcher ?? '*'} timeout=${h.timeout ?? 'none'}`)
  }
  return out
}

/** The receiver's standing brief: short answers, so each delivery costs one cheap haiku turn. */
export function receiverBrief(name) {
  return `You are ${name}, a receiver in an automated delivery test. Other agents will send you short messages. ` +
    'For each message that contains a token like SOAK-..., reply with exactly: ACK <that token>. ' +
    'If a message asks you to run Bash echo commands, run exactly those, one per tool call, in the foreground, then reply DONE. ' +
    'Never do anything else. Reply now with exactly: READY'
}

/** One scenario result line. */
/**
 * 571, 643 r2: how many times `token` was delivered into these transcripts, whichever way it came: a user turn (wake,
 * typed) or an attachment (hook-context, queued). classifyEntry finds one entry per delivery. In the soak transcripts of
 * 14 Nov, A, B, D, E, H, I and L each got one wake turn, G one hook_additional_context attachment and no user turn, and
 * K one typed turn. Before r2 only `type: 'user'` lines counted, so a message delivered by hook-context and again by wake
 * read "once" (Omar, 14 Nov: the exactly-once check had no failing test).
 */
export function deliveriesWith(files, token) {
  let n = 0
  for (const file of files) {
    let text = ''
    try { text = readFileSync(file, 'utf8') } catch { continue }
    for (const line of text.split('\n')) {
      if (!line.includes(token)) continue
      let entry
      try { entry = JSON.parse(line) } catch { continue } // a line still being written
      if (classifyEntry(entry, token)) n++
    }
  }
  return n
}

const HELD_REASONS = ['queued for a slot', 'waiting behind earlier messages']

/** 571 (K): the checks of a queued spawn, in the order they can fail. Null = pass. */
export function queuedVerdict(f) {
  if (!f.spawn.queued) return 'the spawn was not queued, so nothing here was exercised'
  if (!f.spawn.briefParked) return 'the reply did not say briefParked: the brief was not parked'
  // Behind its own brief, the message waits its turn; either way it is parked, never refused.
  if (f.held.status !== 202 || !HELD_REASONS.includes(f.held.reason)) return `queueInput to the held pane answered ${f.held.status} ${f.held.reason ?? ''}, not 202 parked`
  if (f.briefTurns !== 1) return `the brief reached the transcript ${f.briefTurns} times, not once`
  if (f.messageTurns !== 1) return `the held message reached the transcript ${f.messageTurns} times, not once`
  if (f.keeps.includes('unstaged-work')) return 'the archive still counts dirt it never wrote as its own'
  return null
}

/** 643 (E, 640 r2): after a relaunch an idle pane comes back with no terminal: `archived` (older builds) or, since the
 *  restart policy (437 r2, 538), listed with `state: 'asleep'`. Either way the message itself must wake it. */
export const restoredAsleep = (row) => !!row && (!!row.archived || row.state === 'asleep')

/** 643 r2: the live-agent budget the app runs on with this settings.json text (settings.ts: `liveAgentBudget ?? 0`, then
 *  floored, never below 0; no file = 0, no budget). Null when the text does not parse: the app keeps what it had. */
export function budgetOf(text) {
  if (text === null || text === undefined) return 0
  try {
    const n = JSON.parse(text)?.performance?.liveAgentBudget
    return Math.max(0, Math.floor(typeof n === 'number' ? n : 0))
  } catch { return null }
}

/** 643 r2: a free live-agent slot for one more spawn, from `agentSlots` (640): budget 0 is no budget. */
export const slotFree = (s) => !!s && (s.budget === 0 || s.live + (s.queued ?? 0) < s.budget)

/** 643 L: the text of Claude's own weekly-limit stop, as on the founder's fleet (640: "You've hit your weekly limit · resets
 *  Nov 17 at 9pm"), for a reset `resetAt`. Shared/limit-stop.ts reads it as a usage stop. */
export function limitStopText(resetAt = new Date(Date.now() + 3 * 24 * 60 * MIN)) {
  const h = resetAt.getHours()
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  return `You've hit your weekly limit · resets ${resetAt.toLocaleString('en-US', { month: 'short' })} ${resetAt.getDate()} at ${h % 12 || 12}${h < 12 ? 'am' : 'pm'}${tz ? ` (${tz})` : ''}`
}

/** 643 L: the conversation id in Workspace's resume command (`claude --resume <id> …`), or null. Embedded in the stub. */
export function resumeIdOf(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i])
    if ((a === '--resume' || a === '-r') && argv[i + 1] && !String(argv[i + 1]).startsWith('-')) return String(argv[i + 1])
    if (a.startsWith('--resume=')) return a.slice('--resume='.length)
  }
  return null
}

/** 643 L: Claude's synthetic limit entry (509's fixture: `isApiErrorMessage`, `error: "rate_limit"`, model `<synthetic>`),
 *  chained to the conversation's last entry. Embedded in the stub (no outer names). */
export function limitStopEntry({ sessionId, cwd, parentUuid, version, gitBranch, text, at, uuid }) {
  return {
    parentUuid: parentUuid || null, isSidechain: false, userType: 'external', cwd, sessionId, version, gitBranch,
    type: 'assistant', uuid, timestamp: new Date(at).toISOString(), error: 'rate_limit', isApiErrorMessage: true,
    message: {
      id: uuid, type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }],
      stop_reason: 'stop_sequence', stop_sequence: '', usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  }
}

/** 644: the rows of Claude 2.1.326's rate-limit options menu (`tengu_rate_limit_options_menu`), read from the installed
 *  binary: the free row ("Stop and wait for limit to reset", value `cancel`) and the paid rows it offers a subscriber
 *  (extra usage: "Add funds to continue with usage credits"; "Upgrade your plan"). In the order the founder's panes show
 *  them (main.log 16–17 Nov: `❯ 1. Stop and wait for limit to reset`, the cursor on it). */
export const LIMIT_MENU_ROWS = [
  { label: 'Stop and wait for limit to reset', free: true },
  { label: 'Add funds to continue with usage credits', free: false },
  { label: 'Upgrade your plan', free: false },
]

/** 643 L: what the stub draws: its limit line, its /upgrade hint and the rate-limit options menu (644: 2.1.326's rows). */
export const limitScreenLines = (text, rows = LIMIT_MENU_ROWS) => [
  `  ⎿  ${text}`,
  '     /upgrade to increase your usage limit.',
  '',
  ' What do you want to do?',
  '',
  ...rows.map((r, i) => `${i === 0 ? ' ❯ ' : '   '}${i + 1}. ${r.label}`),
]

/** 644: the menu rows these keys would pick on Claude's select, from the row the cursor is on (`focus`): a digit picks its
 *  row, Enter the focused one, ↑/↓ move the cursor. Embedded in the stub (no outer names). */
export function menuChoices(keys, rows, focus = 0) {
  const chosen = []
  for (let i = 0; i < keys.length; i++) {
    const c = keys[i]
    if (c === '\x1b' && (keys[i + 1] === '[' || keys[i + 1] === 'O') && (keys[i + 2] === 'A' || keys[i + 2] === 'B')) {
      focus = Math.max(0, Math.min(rows.length - 1, focus + (keys[i + 2] === 'A' ? -1 : 1)))
      i += 2
      continue
    }
    if (c === '\r' || c === '\n') chosen.push(rows[focus])
    else if (c >= '1' && c <= '9' && Number(c) <= rows.length) chosen.push(rows[Number(c) - 1])
  }
  return { chosen, focus }
}

/** 644 N: the StopFailure hook commands in a Claude settings file (Workspace installs one: claude-config.ts `StopFailure`). */
export function stopFailureCommands(settings) {
  const entries = Array.isArray(settings?.hooks?.StopFailure) ? settings.hooks.StopFailure : []
  return entries.flatMap((e) => (Array.isArray(e?.hooks) ? e.hooks : [])).filter((h) => h?.type === 'command' && typeof h.command === 'string').map((h) => h.command)
}

/**
 * 643 L: the stub `claude`. The rig's wrapper starts it (through a link named `claude` to node, so Workspace sees its agent)
 * only while the rig has armed it for the L pane's folder, with Workspace's own launch arguments. It appends Claude's
 * synthetic limit entry to the conversation it was asked to resume (that file and nothing else), draws the limit screen,
 * asks OSC 7501 as Claude does and, when the app answers before DA1, reports `blocked` (Claude at its limit menu, 579).
 * Then it waits there: no API call, no hook. Every key that reaches it after its start-up probe is recorded in its report:
 * Workspace must type nothing into a stopped agent.
 */
export function limitStubJs({ text }) {
  return `'use strict';
// 643 L: the rig's stand-in for Claude at its weekly limit (generated; one run only). See delivery-soak-lib.mjs limitStubJs.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const TEXT = ${JSON.stringify(text)};
const SCREEN = ${JSON.stringify(limitScreenLines(text))};
const MENU = ${JSON.stringify(LIMIT_MENU_ROWS)};
const reportPath = process.env.HW_SOAK_LIMIT_REPORT;
delete process.env.HW_SOAK_LIMIT_REPORT;
// 644 N: armed with \`stopfailure\`, the rig's settings file whose StopFailure hooks it runs once its limit entry is written.
const hooksPath = process.env.HW_SOAK_LIMIT_HOOKS, firePath = process.env.HW_SOAK_LIMIT_FIRE;
delete process.env.HW_SOAK_LIMIT_HOOKS; delete process.env.HW_SOAK_LIMIT_FIRE;
const report = { pid: process.pid, startedAt: Date.now(), argv: process.argv.slice(2), typed: [], chosen: [], osc: null };
const save = () => { if (reportPath) { try { fs.writeFileSync(reportPath, JSON.stringify(report)); } catch (e) {} } };
${resumeIdOf.toString()}
${limitStopEntry.toString()}
${menuChoices.toString()}
${stopFailureCommands.toString()}
let focus = 0;
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
function transcriptOf(id) {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const cwds = [process.env.PWD, process.cwd()].filter(Boolean);
  try { cwds.push(fs.realpathSync(process.cwd())); } catch (e) {}
  for (const c of cwds) { const f = path.join(root, slug(c), id + '.jsonl'); if (fs.existsSync(f)) return f; }
  return null;
}
function lastEntry(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) { try { const e = JSON.parse(lines[i]); if (e && e.uuid) return e; } catch (err) {} }
  return null;
}
function fail(why) { report.error = why; save(); process.stderr.write('delivery-soak limit stub: ' + why + '\\n'); process.exit(3); }
const id = resumeIdOf(report.argv);
if (!id) fail('no --resume <id> in its arguments: ' + report.argv.join(' '));
const file = transcriptOf(id);
if (!file) fail('no conversation ' + id + ' for this folder');
report.resumeId = id; report.transcript = file; save();
const out = (s) => { try { process.stdout.write(s); } catch (e) {} };
let probing = true, probe = '';
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  const s = d.toString('utf8');
  if (probing) { probe += s; return; }
  // Terminal replies (OSC, DA1, cursor reports) are not typing; anything else is.
  const keys = s.replace(/\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)/g, '').replace(/\\x1b\\[\\?[\\d;]*c/g, '').replace(/\\x1b\\[[\\d;]*R/g, '');
  if (keys) {
    report.typed.push({ at: Date.now(), text: keys.slice(0, 200) });
    // 644: the menu row each key would have picked on Claude's select (a paid row is the defect that must never happen).
    const picked = menuChoices(keys, MENU, focus);
    focus = picked.focus;
    for (const row of picked.chosen) report.chosen.push({ at: Date.now(), label: row.label, free: row.free });
    save();
  }
});
out('\\x1b]7501;?\\x07\\x1b[c');
setTimeout(() => {
  probing = false;
  const o = probe.indexOf('\\x1b]7501;'), da = probe.search(/\\x1b\\[\\?[\\d;]*c/);
  report.osc = o >= 0 && (da < 0 || o < da);
  out('\\r\\n' + SCREEN.join('\\r\\n') + '\\r\\n');
  if (report.osc) out('\\x1b]7501;state=blocked:app=claude-code\\x07');
  save();
}, 1500);
setTimeout(() => {
  try {
    const last = lastEntry(file) || {};
    const uuid = crypto.randomUUID(), at = Date.now();
    fs.appendFileSync(file, JSON.stringify(limitStopEntry({ sessionId: id, cwd: last.cwd || process.cwd(), parentUuid: last.uuid, version: last.version, gitBranch: last.gitBranch, text: TEXT, at, uuid })) + '\\n');
    report.entry = { uuid, at }; save();
  } catch (e) { fail('could not write the limit entry: ' + e); }
  // 644 N: the turn failed on the limit, so Claude runs its StopFailure hooks (only the error class and ids; hook-toast
  // forwards them to /api/accounts/stop-failure). With the pane's own environment, as Claude would. When the rig names a
  // fire file, the hooks run once it exists: the rig first checks the stopped pane (slot, held message), then fires.
  if (!hooksPath) return;
  const fire = () => {
    let commands = [];
    try { commands = stopFailureCommands(JSON.parse(fs.readFileSync(hooksPath, 'utf8'))); } catch (e) { report.stopFailure = { error: 'could not read ' + hooksPath + ': ' + e }; save(); return; }
    const input = JSON.stringify({ session_id: id, transcript_path: file, cwd: process.cwd(), hook_event_name: 'StopFailure', error: 'rate_limit' });
    const ran = commands.map((c) => { const r = require('child_process').spawnSync('/bin/sh', ['-c', c], { input, timeout: 5000, env: process.env }); return { status: r.status, signal: r.signal }; });
    report.stopFailure = { at: Date.now(), commands: commands.length, ran }; save();
  };
  if (!firePath) return fire();
  const wait = setInterval(() => { if (fs.existsSync(firePath)) { clearInterval(wait); fire(); } }, 250);
}, 4000);
const bye = () => { if (report.osc) out('\\x1b]7501;state=clear\\x07'); report.exitedAt = Date.now(); save(); process.exit(0); };
for (const sig of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(sig, bye);
setInterval(() => {}, 60000);
`
}

/** 643 L: the rig app's `sysctl` (first on its PATH). While `flag` exists, the host governor's memory read (exactly
 *  `-n vm.swapusage kern.memorystatus_vm_pressure_level`) sees critical kernel pressure (4); every other call is the real one. */
export function memoryShim({ flag, normalFlag = null, real = '/usr/sbin/sysctl' }) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
  // 660: after L's critical, the app's memory admission (642) queues agent-requested starts until pressure has read
  // NORMAL for 5 min; a host that sits at warn never pays that back, and the next scenario's spawn waits for good.
  // While `normalFlag` exists (and `flag` does not) the same read answers normal (1), so the rig ends what it began.
  const normal = normalFlag ? `if [ -f ${q(normalFlag)} ] && [ "$*" = "-n vm.swapusage kern.memorystatus_vm_pressure_level" ]; then
  ${q(real)} -n vm.swapusage || exit $?
  echo 1
  exit 0
fi
` : ''
  return `#!/bin/sh
# 643 L: the soak app's sysctl (generated; one run only): red memory for the park step only.
if [ -f ${q(flag)} ] && [ "$*" = "-n vm.swapusage kern.memorystatus_vm_pressure_level" ]; then
  ${q(real)} -n vm.swapusage || exit $?
  echo 4
  exit 0
fi
${normal}exec ${q(real)} "$@"
`
}

/** 643 L: the checks, in the order they can fail. Null = pass. */
export function limitVerdict(f) {
  if (!f.stub) return "Workspace's resume never started the limit stub"
  if (f.stub.error) return `the limit stub could not run: ${f.stub.error}`
  if (!f.stub.entry) return 'the limit stub never wrote its limit entry'
  if (!f.stoppedAfterSec && f.stoppedAfterSec !== 0) return 'Workspace never marked the pane stopped (heavy.status agentSlots.stopped), so it still holds its slot'
  if (f.probe?.queued !== false) return `a spawn at a budget of ${f.probe?.budget} (the live count with the stopped pane in it) was ${f.probe ? `queued (${f.probe.reason ?? 'no reason given'})` : 'not tried'}: the stopped pane still holds its slot`
  if (f.held?.status !== 202 || !f.held?.parked) return `the message to the stopped pane was not held: ${f.held?.status} ${f.held?.reason ?? ''}`
  if (f.stub.typed?.length) return `Workspace TYPED into the stopped pane: ${JSON.stringify(f.stub.typed[0].text)}`
  if (!f.parked) return 'red memory did not park the stopped pane (never archived)'
  if (!(f.parkHeld >= 1)) return `the park held ${f.parkHeld ?? 'no'} message(s) for the next session`
  if (!f.claudePidAfter || f.claudePidAfter === f.stub.pid) return 'no real Claude came up after the wake'
  if (!f.receipt) return `the held message never reached the resumed Claude (within ${(RECEIPT_WINDOW_MS + 15_000) / 1000} s of the wake)`
  if (f.receipt.channel === 'typed') return 'the held message was TYPED into the resumed Claude (never typed: its hook delivers it)'
  if (f.receipt.afterWakeMs > RECEIPT_WINDOW_MS) return `the held message landed ${Math.round(f.receipt.afterWakeMs / 1000)} s after the wake (> ${RECEIPT_WINDOW_MS / 1000} s)`
  if (f.messageTurns !== 1) return `the held message reached the transcript ${f.messageTurns} times, not once`
  if (f.realSettingsChanged?.length) return `a real settings file changed: ${f.realSettingsChanged.join(', ')}`
  return null
}

/** 644 N: the checks, in the order they can fail. Null = pass. A paid row picked on the menu fails first and always. */
export function limitMoveVerdict(f) {
  if (f.stub?.chosen?.some((c) => !c.free)) return `Workspace PICKED A PAID ROW on Claude's limit menu: ${JSON.stringify(f.stub.chosen.find((c) => !c.free).label)}`
  if (!f.stub) return "Workspace's resume never started the limit stub"
  if (f.stub.error) return `the limit stub could not run: ${f.stub.error}`
  if (!f.stub.entry) return 'the limit stub never wrote its limit entry'
  if (!f.stub.stopFailure?.ran?.length || f.stub.stopFailure.ran.some((r) => r.status !== 0)) return `the stub could not run Claude's StopFailure hook (${JSON.stringify(f.stub.stopFailure ?? null)})`
  if (!f.stoppedAfterSec && f.stoppedAfterSec !== 0) return 'Workspace never marked the pane stopped (heavy.status agentSlots.stopped), so it still holds its slot'
  if (f.probe?.queued !== false) return `a spawn at a budget of ${f.probe?.budget} (the live count with the stopped pane in it) was ${f.probe ? `queued (${f.probe.reason ?? 'no reason given'})` : 'not tried'}: the stopped pane still holds its slot`
  if (f.held?.status !== 202 || !f.held?.parked) return `the message to the stopped pane was not held: ${f.held?.status} ${f.held?.reason ?? ''}`
  if (f.stub.typed?.length) return `Workspace TYPED into the stopped pane: ${JSON.stringify(f.stub.typed[0].text)}`
  if (!f.moved) return `automatic moves never moved the stopped pane to the pool account with room (${f.readingsPosted ?? 0} plan reading(s) posted in ${f.moveWaitSec ?? '?'} s after it was marked stopped)`
  if (!f.claudePidAfter || f.claudePidAfter === f.stub.pid) return 'no real Claude came up after the move'
  if (!f.receipt) return `the held message never reached the moved Claude (within ${(RECEIPT_WINDOW_MS + 15_000) / 1000} s of the move)${f.heldAtMove?.length ? `; the app dropped it at the move: ${f.heldAtMove[0]}` : ''}`
  if (f.receipt.channel === 'typed') return 'the held message was TYPED into the moved Claude (never typed: its hook delivers it)'
  if (f.receipt.afterMoveMs > RECEIPT_WINDOW_MS) return `the held message landed ${Math.round(f.receipt.afterMoveMs / 1000)} s after the move (> ${RECEIPT_WINDOW_MS / 1000} s)`
  if (f.messageTurns !== 1) return `the held message reached the transcript ${f.messageTurns} times, not once`
  if (f.realSettingsChanged?.length) return `a real settings file changed: ${f.realSettingsChanged.join(', ')}`
  return null
}

/** 644 N: a plan reading as Claude's statusline script posts it (/api/claude-plan-usage), for the account whose folder
 *  hashes to `accountKey` (sha256 of the resolved folder: chips-host.ts `reportingProfiles`). The rig's own numbers. */
export function planReading({ sessionId, accountKey, usedPercent, at = Date.now(), resetsAt = Math.floor(at / 1000) + 4 * 3600 }) {
  return { sessionId, observedAt: at, accountKey, windows: { fiveHour: { usedPercentage: usedPercent, resetsAt }, sevenDay: { usedPercentage: usedPercent, resetsAt: resetsAt + 3 * 24 * 3600 } } }
}

export function verdict({ id, receipt, sentAt, typed = false, extra = {} }) {
  const latencyMs = receipt ? receipt.at - sentAt : null
  const inTime = latencyMs !== null && latencyMs <= RECEIPT_WINDOW_MS
  const viaHook = receipt ? receipt.channel !== 'typed' : false
  const pass = Boolean(receipt && inTime && viaHook && !typed && extra.ok !== false)
  const why = !receipt ? `no receipt within ${RECEIPT_WINDOW_MS / 1000} s`
    : !inTime ? `receipt after ${Math.round(latencyMs / 1000)} s (> ${RECEIPT_WINDOW_MS / 1000} s)`
      : !viaHook ? `delivered by TYPING into the pane (277: never typed)${extra.typedWhy ? `: ${extra.typedWhy}` : ''}`
        : typed ? 'the human draft was submitted'
          : extra.ok === false ? extra.why ?? 'scenario check failed'
            : `received via ${receipt.channel} after ${(latencyMs / 1000).toFixed(1)} s`
  return { id, title: SCENARIOS[id].title, pass, why, latencyMs, channel: receipt?.channel ?? null, ...extra }
}

/**
 * 509 item 3: a usage/rate-limit stop, as Claude writes it into the transcript: its own synthetic assistant entry
 * (`isApiErrorMessage`, `error: "rate_limit"`, "You've hit your weekly limit · resets …"; release323 soak, 26 Oct). An
 * assistant merely writing about limits is not one. Returns { at, error, text } or null.
 */
const LIMIT_TEXT = /\b(?:hit|reached) your\b[^.\n]{0,40}\blimit\b|\busage limit\b|\brate[ _-]?limit/i
export function limitStopOf(e) {
  if (!e || e.type !== 'assistant' || e.isApiErrorMessage !== true) return null
  const text = textOf(e.message?.content)
  if (!/limit/i.test(String(e.error ?? '')) && !LIMIT_TEXT.test(text)) return null
  return { at: Date.parse(e.timestamp ?? '') || null, error: e.error ?? null, text: text.replace(/\s+/g, ' ').trim().slice(0, 200) }
}

/** 509: the receiver's first output since `since` (ms) or, when it gave none since, its last before: is it a limit stop? */
export function accountLimitIn(files, since) {
  const outputs = []
  for (const f of files) {
    let raw
    try { raw = readFileSync(f, 'utf8') } catch { continue }
    for (const line of raw.split('\n')) {
      if (!line.includes('"assistant"')) continue
      let e
      try { e = JSON.parse(line) } catch { continue }
      const at = Date.parse(e?.timestamp ?? '')
      if (e?.type === 'assistant' && Number.isFinite(at)) outputs.push({ at, e })
    }
  }
  outputs.sort((a, b) => a.at - b.at)
  const pick = outputs.find((o) => o.at >= since) ?? outputs.filter((o) => o.at < since).at(-1)
  return pick ? limitStopOf(pick.e) : null
}

/** 509: a failed scenario whose receiver could not answer at all: the account, not the build. */
export const NOT_EXERCISED_LIMIT = 'account limit'
export function notExercised(result, limit) {
  return { ...result, pass: false, notExercised: NOT_EXERCISED_LIMIT, why: `not exercised: account limit (${limit.text || limit.error || 'usage/rate-limit stop'}); was: ${result.why}` }
}

/** 0 every scenario passed · 1 a scenario failed (or nothing ran) · 3 the only misses are account limits (509). 2 = rig error, set by the run. */
export function exitCodeOf(results) {
  if (!results.length) return 1
  const missed = results.filter((r) => !r.pass)
  if (!missed.length) return 0
  return missed.every((r) => r.notExercised) ? 3 : 1
}

/** 509: `--account <id or label>`: the Claude account's folder from Workspace's profiles list (`account-profiles.json`;
 *  only ids, labels and folders are read, never a credential). `configDir: null` = the default `~/.claude`. */
export function accountConfigDir(profiles, want) {
  const list = (Array.isArray(profiles?.profiles) ? profiles.profiles : []).filter((p) => p && p.provider === 'claude')
  const key = String(want ?? '').trim().toLowerCase()
  const hit = list.find((p) => String(p.id).toLowerCase() === key) ?? list.find((p) => String(p.label ?? '').toLowerCase() === key)
  if (!hit) throw new Error(`no Claude account "${want}" in the profiles list; known: ${list.map((p) => `${p.id} (${p.label})`).join(', ') || 'none'}`)
  return { id: hit.id, label: hit.label ?? hit.id, configDir: typeof hit.configDir === 'string' && hit.configDir ? hit.configDir : null }
}

/** The markdown report (docs/perf/delivery-soak-<date>.md for the nightly; the gate's log otherwise). */
export function reportMarkdown({ results, meta }) {
  const code = exitCodeOf(results)
  const pass = code === 0
  const lines = [
    `# Delivery soak — ${meta.date}`,
    '',
    `_Generated ${meta.startedAt} by scripts/delivery-soak.mjs (lane 324). Real app (secondary instance, own userData), real \`claude\` ${meta.claudeVersion ?? '?'} on ${meta.model}._`,
    '',
    `- **Tree:** \`${meta.tree}\`${meta.build ? ` (${meta.build})` : ''}`,
    `- **Scenarios:** ${meta.scenarios.join(', ')} · wall clock ${Math.round((meta.durationMs ?? 0) / 60_000)} min · host load ${meta.loadBefore ?? '?'} → ${meta.loadAfter ?? '?'}`,
    `- **Poll hooks installed:** ${(meta.pollHooks ?? []).join('; ') || 'none'}`,
    `- **Invariant:** each message lands in the receiver's transcript where the model sees it (wake / queued / hook context) within ${RECEIPT_WINDOW_MS / 1000} s, and nothing is typed.`,
    '',
    `## RESULT: ${pass ? 'PASS' : code === 3 ? 'NOT EXERCISED (account limit: the receivers could not answer; re-run with --account <id> on an account with quota)' : 'FAIL'}`,
    '',
    '| | scenario | result | detail |',
    '|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.title} | ${r.pass ? 'PASS' : r.notExercised ? 'NOT EXERCISED' : '**FAIL**'} | ${r.why}${r.pollsAtSend !== undefined ? ` · wake polls listening at send: ${r.pollsAtSend}` : ''}${r.route ? ` · route: ${r.route}` : ''} |`),
    '',
  ]
  for (const r of results) if (r.attempts?.length > 1) {
    lines.push(`## ${r.id} rig precondition retry`, '', ...r.attempts.map(a =>
      `- attempt ${a.attempt}: ${a.pass ? 'PASS' : 'FAIL'} — ${a.why} · host load ${(a.load ?? []).join(' / ')}`), '')
  }
  if (meta.notes?.length) lines.push('## Notes', '', ...meta.notes.map((n) => `- ${n}`), '')
  return lines.join('\n')
}

// ── L1 W (review r1 items 3 and 4) ─────────────────────────────────────────

/** The roots a W run may launch Claude from: a temporary folder only. Personal profiles are never used. */
export function tempProfileRoots({ tmp, realpath = (p) => p }) {
  const roots = new Set()
  for (const r of [tmp, '/tmp', '/private/tmp', '/private/var/folders', '/var/folders']) {
    if (!r) continue
    roots.add(r)
    try { roots.add(realpath(r)) } catch { /* absent */ }
  }
  return [...roots]
}

/**
 * Item 4: W runs only on a temporary Claude profile and on a tree with FEATURES.idleClockV2 on, checked BEFORE the rig
 * provisions anything or opens any pane. `launchDir` is the folder the rig would hand Claude (`--account`, else the
 * launching pane's CLAUDE_CONFIG_DIR, else none = ~/.claude). Returns the refusal, or null.
 */
export function idleSleepPreflight({ launchDir, home, tmpRoots, flags, realpath = (p) => p }) {
  if (!/\n\s*idleClockV2:\s*true,/.test(flags ?? '')) return 'scenario W needs a rig tree with FEATURES.idleClockV2 on (src/shared/feature-flags.ts)'
  if (!launchDir) return 'scenario W runs only on a temporary Claude profile: none was given, so Claude would use ~/.claude. Make a temp folder, sign in there (CLAUDE_CONFIG_DIR=<tmp> claude /login), and run with CLAUDE_CONFIG_DIR=<tmp>'
  let real
  try { real = realpath(launchDir) } catch { return `scenario W: the profile folder ${launchDir} does not exist` }
  const under = (p, root) => p === root || p.startsWith(root.endsWith('/') ? root : `${root}/`)
  const personal = ['.claude', '.claude-accounts', '.codex'].map((d) => `${home}/${d}`)
  for (const root of personal) {
    let r = root
    try { r = realpath(root) } catch { /* absent */ }
    if (under(real, r) || under(launchDir, root)) return `scenario W refuses a personal profile (${launchDir}): use a temporary folder`
  }
  if (!tmpRoots.some((root) => under(real, root))) return `scenario W runs only on a temporary Claude profile; ${launchDir} is not under ${tmpRoots.join(', ')}`
  return null
}

/**
 * Item 3: what W observed while r2 went to sleep, judged. Every claimed transition needs its own positive evidence; a
 * missing observation is INCONCLUSIVE, a contrary one FAILS. `obs`:
 *   renewalsCompleted        completed hold cycles on r2's PTY while idle: the app's hold ran out and answered `again`, and
 *                            the SAME poll re-registered after it (`renewalCycles`); a reconnect re-post is not one
 *   registrationsDuringIdle  poll registrations the APP logged for r2's PTY while it was idle (null = not logged at all)
 *   registrationEvents       their events (SessionStart only: a Stop would mean a turn ran)
 *   archiveEvent             r2's archive event from userData/pane-archive/archive.jsonl after the idle start (or null)
 *   ptyProcesses             pids seen between r2's Claude and the app before the sleep; ptyExited: each now ESRCH
 *   claudeExited, pollPidsBefore, pollsExited, pollsAfter (a full scan for r2's poll helpers after the sleep; null = scan failed)
 *   slotHeldBefore / slotHeldAfter (null = the slot list could not be read), oldPtyLive (the old PTY id still a live session)
 *   newTurns                 user turns added to r2's conversation while idle
 */
export function idleSleepVerdict(obs) {
  const inconclusive = (why) => ({ pass: false, inconclusive: true, why: `INCONCLUSIVE: ${why}` })
  const fail = (why) => ({ pass: false, why })
  if (!obs.archiveEvent) return inconclusive('no archive event for r2 after the idle start: the sleep source is unknown')
  if (obs.archiveEvent.source !== 'idle-timer') return fail(`r2 was archived by ${obs.archiveEvent.source ?? 'an unknown source'}, not the idle timer`)
  if (obs.registrationsDuringIdle === null || obs.registrationsDuringIdle === undefined) return inconclusive('the app logged no poll registrations at all (a tree without HW_SOAK_LOG_WAKE_POLLS support?)')
  if (obs.registrationsDuringIdle < 2) return fail(`the app received ${obs.registrationsDuringIdle} poll registration(s) from r2 while idle: two 230 s renewals were not observed`)
  if (!(obs.renewalsCompleted >= 2)) return fail(`${obs.renewalsCompleted ?? 0} completed 230 s hold-and-repost cycle(s) on r2's PTY while idle: arrivals without an expired hold are reconnects, not renewals`)
  if ((obs.registrationEvents ?? []).some((e) => !/^SessionStart/.test(e))) return fail(`r2 registered a poll other than SessionStart while idle (${obs.registrationEvents.join(', ')}): a turn ran`)
  if (obs.newTurns !== 0) return fail(`r2 got ${obs.newTurns} new user turn(s) while idle`)
  if (!obs.pollPidsBefore?.length) return inconclusive('no poll helper of r2 was seen before the sleep')
  if (!obs.ptyProcesses?.length) return inconclusive('no PTY process of r2 was seen before the sleep: its release cannot be proven')
  if (obs.slotHeldBefore !== true) return inconclusive(`r2's live slot was ${obs.slotHeldBefore === null ? 'unreadable' : 'not listed'} before the sleep: its release cannot be proven`)
  if (obs.slotHeldAfter === null || obs.slotHeldAfter === undefined) return inconclusive('the slot list could not be read after the sleep')
  if (obs.pollsAfter === null || obs.pollsAfter === undefined) return inconclusive('the process scan for r2\'s poll helpers failed after the sleep')
  if (!obs.claudeExited) return fail('r2\'s Claude is still running after the sleep')
  if (!obs.pollsExited) return fail('a poll helper seen before the sleep is still running')
  if (obs.pollsAfter !== 0) return fail(`${obs.pollsAfter} poll helper(s) of r2 still running after the sleep`)
  if (!obs.ptyExited) return fail('a PTY process of r2 is still running after the sleep')
  if (obs.oldPtyLive) return fail('r2\'s old PTY is still a live session after the sleep')
  if (obs.slotHeldAfter) return fail('the asleep r2 still holds a live slot')
  return { pass: true }
}

/** Item 3: exactly once, in the RESUMED conversation's own file (never any transcript under the working directory). */
export function idleDeliveryVerdict({ conversationFile, copiesInConversation, copiesElsewhere, channel }) {
  if (!conversationFile) return { pass: false, inconclusive: true, why: 'INCONCLUSIVE: the resumed conversation has no transcript file to count in' }
  if (copiesInConversation !== 1) return { pass: false, why: `the message landed ${copiesInConversation} time(s) in the resumed conversation, not once` }
  if (copiesElsewhere !== 0) return { pass: false, why: `the message also landed ${copiesElsewhere} time(s) in another conversation` }
  if (channel === 'typed') return { pass: false, why: 'the message was typed into r2, not handed over by its hook' }
  return { pass: true }
}

/** L1 r3 (review r2 item 3): completed renewal cycles in the app's wake log lines for ONE PTY, in log order: a
 *  "poll held N s, answered again" line followed by a "poll registered" line. Arrivals with no expired hold before them
 *  (a reconnect after a request error re-posts the same body) do not count. */
export function renewalCycles(lines) {
  let cycles = 0
  let held = false
  for (const l of lines) {
    if (/: poll held \d+ s, answered again \(/.test(l)) held = true
    else if (/: poll registered \(/.test(l)) { if (held) cycles++; held = false }
  }
  return cycles
}
