/**
 * Returns the source code for a small Node.js script that POSTs a toast
 * notification to the workspace API. Written to disk by installIntoClaude()
 * and invoked by Claude Code's Notification/Stop hooks via an absolute Node
 * executable (resolveNodeCommand picks it — never a bare `node`, which isn't on
 * PATH in a standalone claude.exe install):
 *
 *   "<abs>/node" "<appData>/hook-toast.js" notification
 *   "<abs>/node" "<appData>/hook-toast.js" stop
 *
 * Using a Node script instead of shell-specific commands (bash curl,
 * PowerShell Invoke-RestMethod) makes hooks work on every platform and
 * shell without escaping issues.
 */
import { FINAL_MESSAGE_TAIL_CHARS } from '../../shared/agent-question'
import { paneRouteJs } from './pane-route'
import { FEATURES } from '../../shared/feature-flags'
import { SUBAGENT_DENY_REASON } from '../../shared/subagent-guard'
import { BASH_REFUSAL_ACTIONS, REFUSAL_LABEL_SOURCE, REFUSAL_LABELS } from '../../shared/permission-refusal'

/** The permission hook's own `timeout` (seconds) in settings.json: both approval
 *  stages at their 30-min max plus slack. It exits itself well before, at the
 *  self-exit below, and normally as soon as Workspace answers or closes. */
export const PERMISSION_HOOK_TIMEOUT_SEC = (30 + 30) * 60 + 120
export const PERMISSION_HOOK_SELF_EXIT_MS = (PERMISSION_HOOK_TIMEOUT_SEC - 60) * 1000

/** 277 wake poll timing. 320: the poll is the ONLY way Workspace can wake an idle Claude without typing, and only
 *  Claude can start one (at a Stop, SessionStart or idle_prompt), so once it exits an idle agent has none until its next
 *  turn. It therefore never gives up while the Claude that started it lives: a late hold reply (a Mac sleep, a stalled
 *  main thread), a refused connection (Workspace restarting) or a non-200 is retried, with backoff, and the key is
 *  re-read each time. It exits only when Workspace says so (a release, a replacement, a foreign session, a bad request)
 *  or its Claude is gone. Measured on release265 (tmp/next191/320-deliver-now): 21 of 26 live Claude panes had no poll
 *  after a night; one late hold reply ended a poll for good (probe-base.txt). */
export interface PollTiming {
  /** A poll request outlives Workspace's hold (hook-wake WAKE.pollHoldMs, 230 s) by a margin. */
  requestTimeoutMs: number
  /** First retry delay after a failure; doubles per failure in a row, up to retryMaxMs. */
  retryMs: number
  retryMaxMs: number
  /** Only when there is no parent Claude to watch: give up after this long of failures in a row. */
  giveUpMs: number
  /** How often it checks that the Claude that started it still lives. */
  ownerCheckMs: number
}
/** 320: the wake poll's hook `timeout` (seconds) in settings.json. Claude kills an async hook at its timeout, 600 s when
 *  none is set (measured on 2.1.289: every idle agent's poll died 10 min after its turn ended). A week: an idle agent
 *  stays wakeable that long after its last turn (well under a JS timer's 2^31 ms limit). */
export const POLL_HOOK_TIMEOUT_SEC = 7 * 24 * 60 * 60
export const POLL_TIMING: PollTiming = { requestTimeoutMs: 245_000, retryMs: 1_000, retryMaxMs: 30_000, giveUpMs: 60_000, ownerCheckMs: 15_000 }
export const POLL_REQUEST_TIMEOUT_MS = POLL_TIMING.requestTimeoutMs
/** 366: the subagent guard's hook `timeout` (seconds) and its own request budget: it decides before the tool runs. */
export const SUBAGENT_HOOK_TIMEOUT_SEC = 10
/** 725: the SessionStart(clear) hand-off hook; Claude waits for it before the new conversation takes input. */
export const FRESH_HOOK_TIMEOUT_SEC = 10
export const SUBAGENT_REQUEST_TIMEOUT_MS = 3000

export function hookToastScript(apiKeyPath: string, port: number, opts: { pollTiming?: PollTiming; sendPrompt?: boolean } = {}): string {
  const pt = opts.pollTiming ?? POLL_TIMING
  // ALIGN r2 (REVIEW-ALIGN-MERGE-CODEX 2; founder 5 Dec: "make sure it is disabled or even gone"): the verified founder
  // relay is founder-only. A public build's installed hook has no prompt-reading code at all: its turn-start request
  // still signals the turn (session id, pid) and never reads or sends the prompt's text.
  const sendPrompt = opts.sendPrompt ?? FEATURES.founderTools
  return `\
'use strict';
var fs = require('fs');
var http = require('http');

${paneRouteJs(apiKeyPath, port)}
var kind = process.argv[2] || 'stop';
// PTY session id of the pane this hook fired in — set by pty-manager as
// HORMESIS_PANE_ID. Lets the server flip authoritative agent-busy state
// (notification = blocked/working, stop = idle) keyed by pane, not just toast.
var paneId = process.env.HORMESIS_PANE_ID || '';
// 277 r2: the Claude process that ran this hook (Claude sets CLAUDE_PID for its hooks; measured on 2.1.287). With the
// payload's session_id it tells Workspace whose hook this is: a nested \`claude -p\` inherits HORMESIS_PANE_ID too.
var CLAUDE_PID = /^[0-9]+$/.test(process.env.CLAUDE_PID || '') ? Number(process.env.CLAUDE_PID) : undefined;

// 366: the subagent guard's no-pane exit comes first (outside Workspace nothing is read or printed).
if (kind === 'subagent' && !paneId) process.exit(0);

var key;
try { key = fs.readFileSync(KEY_PATH, 'utf8').trim(); } catch (e) { key = ''; }
if (!key) {
  // 366 r2: inside a pane the subagent guard fails CLOSED here too — a missing, unreadable or empty key (Workspace's
  // key write failed, or it is starting) must not let a hidden subagent run. Every other kind stays silent, as before.
  if (kind !== 'subagent') process.exit(0);
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny',
    permissionDecisionReason: ${JSON.stringify(SUBAGENT_DENY_REASON)} } }), function () { process.exit(0); });
  return;
}

// ── WS-027 r7: out-of-band delivery at a hook boundary ───────────────────
// When a message waits for this pane (its composer was touched, so nothing is
// typed), the server's reply carries it as additionalContext. Printing it as
// hookSpecificOutput hands it to Claude at this boundary; the composer is
// never touched. Nothing is printed otherwise, so the hook stays silent.
// 277: with it a systemMessage (one line the human sees in the pane: who the message is from), and at a Stop the
// reminder for messages handed over mid-turn (decision: block + reason). Only these fields are ever printed.
function emitContext(event, raw) {
  try {
    var reply = JSON.parse(raw);
    if (!reply) return;
    var out = {};
    if (typeof reply.additionalContext === 'string' && reply.additionalContext) {
      out.hookSpecificOutput = { hookEventName: event, additionalContext: reply.additionalContext };
    }
    if (typeof reply.systemMessage === 'string' && reply.systemMessage) out.systemMessage = reply.systemMessage;
    if (event === 'Stop' && reply.decision === 'block' && typeof reply.reason === 'string' && reply.reason) {
      out.decision = 'block';
      out.reason = reply.reason;
    }
    if (Object.keys(out).length) process.stdout.write(JSON.stringify(out));
  } catch (e) { /* no reply body: nothing to hand over */ }
}

function readReply(res, done) {
  var raw = '';
  try { res.setEncoding('utf8'); } catch (e) {}
  res.on('data', function (c) { if (raw.length < 1048576) raw += c; });
  res.on('end', function () { done(raw); });
  res.on('error', function () { done(''); });
}

// ── 421: a tool call refused by the permission check (PermissionDenied, auto mode) ──
// Claude Code draws no prompt for it: the agent gets a tool error and nobody else hears. Workspace is told WHICH call
// by a hash of it, never by its text: the command, paths and contents stay here. What is sent: the tool's name, the
// hash, for Bash the id of a fixed action class, and the classifier's rule label when it is one of the KNOWN rule
// names (r3: the bracketed text is looked up in a fixed list and the list's own spelling is sent; free text never is).
var REFUSAL_ACTIONS = ${JSON.stringify(BASH_REFUSAL_ACTIONS.map((a) => [a.id, a.re]))};
var REFUSAL_LABEL = new RegExp(${JSON.stringify(REFUSAL_LABEL_SOURCE)});
var REFUSAL_LABELS = ${JSON.stringify(Object.fromEntries(REFUSAL_LABELS.map((l) => [l.toLowerCase(), l])))};
function refusalLabelOf(text) {
  var m = typeof text === 'string' ? REFUSAL_LABEL.exec(text) : null;
  if (!m) return undefined;
  var name = m[1].trim().replace(/\\s+/g, ' ').toLowerCase();
  return Object.prototype.hasOwnProperty.call(REFUSAL_LABELS, name) ? REFUSAL_LABELS[name] : undefined;
}
// r3: the call's identity is its EXACT command. Collapsing whitespace made "printf 'a  b'" and "printf 'a b'" one
// call, so an unrelated success could close a refused action. A retry spelled differently is simply another call.
function toolCallKey(tool, toolInput) {
  var text = '';
  if (tool === 'Bash' && toolInput && typeof toolInput.command === 'string') text = toolInput.command;
  else { try { text = JSON.stringify(toolInput || {}); } catch (e) { text = ''; } }
  try { return require('crypto').createHash('sha256').update(tool + '\\n' + text).digest('hex').slice(0, 24); } catch (e) { return ''; }
}
function bashRefusalAction(toolInput) {
  var command = toolInput && typeof toolInput.command === 'string' ? toolInput.command.slice(0, 20000) : '';
  if (!command) return undefined;
  for (var i = 0; i < REFUSAL_ACTIONS.length; i++) {
    try { if (new RegExp(REFUSAL_ACTIONS[i][1], 'i').test(command)) return REFUSAL_ACTIONS[i][0]; } catch (e) {}
  }
  return undefined;
}
if (kind === 'denied') {
  if (!paneId) process.exit(0);
  var deniedInput = '';
  var deniedSent = false;
  function sendDenied() {
    if (deniedSent) return;
    deniedSent = true;
    var ev; try { ev = JSON.parse(deniedInput); } catch (e) { return process.exit(0); }
    if (!ev || ev.hook_event_name !== 'PermissionDenied' || typeof ev.tool_name !== 'string' || !ev.tool_name || ev.tool_name.length > 200) return process.exit(0);
    var callKey = toolCallKey(ev.tool_name, ev.tool_input);
    if (!callKey) return process.exit(0);
    var dr = http.request({ hostname: '127.0.0.1', port: PORT, path: '/api/agent-permission-denied', method: 'POST', timeout: 2000,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }
    }, function (res) { res.resume(); res.on('end', function () { process.exit(0); }); res.on('error', function () { process.exit(0); }); });
    dr.on('timeout', function () { dr.destroy(); process.exit(0); });
    dr.on('error', function () { process.exit(0); });
    dr.end(JSON.stringify({ paneId: paneId, tool: ev.tool_name, key: callKey,
      action: ev.tool_name === 'Bash' ? bashRefusalAction(ev.tool_input) : undefined,
      label: refusalLabelOf(ev.reason), callId: refusalCallId(ev.tool_use_id) || undefined, subagent: ev.agent_id ? true : undefined,
      sessionId: typeof ev.session_id === 'string' ? ev.session_id : undefined, claudePid: CLAUDE_PID }));
  }
  try { process.stdin.setEncoding('utf8'); } catch (e) {}
  process.stdin.on('data', function (c) { if (deniedInput.length < 1048576) deniedInput += c; });
  process.stdin.on('end', sendDenied);
  process.stdin.on('error', function () { process.exit(0); });
  setTimeout(sendDenied, 1000);
  setTimeout(function () { process.exit(0); }, 3000);
  return;
}

// StopFailure (accounts-auto): a turn ended on an API error. Only the error
// CLASS (e.g. rate_limit) and ids are forwarded — never messages or content —
// so automatic account moves can react to a hit limit. No toast.
if (kind === 'stopfailure') {
  if (!paneId) process.exit(0);
  var failInput = '';
  setTimeout(function () { process.exit(0); }, 1500);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (chunk) {
    failInput += chunk;
    if (failInput.length > 1048576) process.exit(0);
  });
  process.stdin.on('end', function () {
    try {
      var ev = JSON.parse(failInput);
      var err = ev.error;
      var errClass = typeof err === 'string' ? err : (err && typeof err.type === 'string' ? err.type : '');
      if (!errClass || errClass.length > 64 || typeof ev.session_id !== 'string' || ev.session_id.length > 512) return process.exit(0);
      var failReq = http.request({ hostname: '127.0.0.1', port: PORT, path: '/api/accounts/stop-failure', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }
      }, function () { process.exit(0); });
      failReq.on('error', function () { process.exit(0); });
      failReq.end(JSON.stringify({ paneId: paneId, sessionId: ev.session_id, error: errClass }));
    } catch (e) { process.exit(0); }
  });
  process.stdin.on('error', function () { process.exit(0); });
  return;
}

// Compaction uses this existing observer script, only twice per compaction.
// Bounded stdin; never forwards summary/instructions, blocks, or emits decisions.
if (kind === 'compact') {
  if (!paneId) process.exit(0);
  var compactInput = '';
  setTimeout(function () { process.exit(0); }, 1500);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (chunk) {
    compactInput += chunk;
    if (compactInput.length > 1048576) process.exit(0);
  });
  process.stdin.on('end', function () {
    try {
      var event = JSON.parse(compactInput);
      if (['PreCompact', 'PostCompact'].indexOf(event.hook_event_name) < 0 ||
          typeof event.session_id !== 'string' || !event.session_id || event.session_id.length > 512) return process.exit(0);
      var compactReq = http.request({ hostname: '127.0.0.1', port: PORT, path: '/api/agent-compaction', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }
      }, function () { process.exit(0); });
      compactReq.on('error', function () { process.exit(0); });
      compactReq.end(JSON.stringify({ paneId: paneId, sessionId: event.session_id, event: event.hook_event_name }));
    } catch (e) { process.exit(0); }
  });
  process.stdin.on('error', function () { process.exit(0); });
  return;
}

// ── 725: SessionStart(clear), synchronous: print the hand-off Workspace holds for this pane as the new conversation's
// context. No answer (no Workspace, nothing waiting, the human's own /clear) prints nothing.
if (kind === 'fresh') {
  if (!paneId) process.exit(0);
  var freshInput = '';
  setTimeout(function () { process.exit(0); }, 8000);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', function (chunk) { if (freshInput.length < 1048576) freshInput += chunk; });
  process.stdin.on('error', function () { process.exit(0); });
  process.stdin.on('end', function () {
    var ev; try { ev = JSON.parse(freshInput); } catch (e) { return process.exit(0); }
    if (!ev || ev.hook_event_name !== 'SessionStart' || ev.source !== 'clear' || typeof ev.session_id !== 'string') return process.exit(0);
    var fr = http.request({ hostname: '127.0.0.1', port: PORT, path: '/api/agent-fresh-start', method: 'POST', timeout: 6000,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }
    }, function (res) {
      readReply(res, function (raw) {
        if (res.statusCode === 200) emitContext('SessionStart', raw);
        process.exitCode = 0;
        process.stdout.write('', function () { process.exit(0); });
      });
    });
    fr.on('timeout', function () { fr.destroy(); process.exit(0); });
    fr.on('error', function () { process.exit(0); });
    fr.end(JSON.stringify({ paneId: paneId, sessionId: ev.session_id, claudePid: CLAUDE_PID, source: ev.source }));
  });
  return;
}

// ── 277: wake poll (async + asyncRewake on Stop, SessionStart, idle_prompt) ─
// Claude Code runs this in the background and does not wait for it. It long-polls Workspace; when a message is
// waiting for this idle agent, Workspace answers release and the script prints the message envelope to STDERR and
// exits 2: Claude wakes and shows it to the agent as a system reminder. Nothing is ever typed. Workspace's "no" (a
// newer poll replaced it, another session's poll) or a bad request ends it quietly (exit 0).
// 320: it never gives up while the Claude that started it (its parent) lives — a poll that exits leaves an idle agent
// with no way to be woken until its next turn. A late hold reply (a Mac sleep, a stalled main thread), a refused
// connection (Workspace restarting) or a non-200 is retried with backoff, re-reading the key; it exits when its Claude
// is gone (Claude also kills it then).
if (kind === 'poll') {
  if (!paneId) process.exit(0);
  var pollInput = '';
  var pollStarted = false;
  var pollOwner = process.ppid > 1 ? process.ppid : 0;
  var pollFailingSince = 0;
  var pollFailures = 0;
  function pollOwnerGone() {
    if (!pollOwner) return false;
    if (process.ppid !== pollOwner) return true; // re-parented: its Claude exited
    try { process.kill(pollOwner, 0); return false; } catch (e) { return !(e && e.code === 'EPERM'); }
  }
  if (pollOwner) setInterval(function () { if (pollOwnerGone()) process.exit(0); }, ${pt.ownerCheckMs}).unref();
  function pollKey() { try { return fs.readFileSync(KEY_PATH, 'utf8').trim() || key; } catch (e) { return key; } }
  function pollOnce(body, delayMs) {
    setTimeout(function () {
      var r = http.request({ hostname: '127.0.0.1', port: PORT, path: '/api/agent-inbox/poll', method: 'POST', timeout: ${pt.requestTimeoutMs},
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + pollKey() }
      }, function (res) {
        readReply(res, function (raw) {
          // A bad request never gets better; anything else non-200 (Workspace starting, a key being rewritten) may.
          if (res.statusCode === 400 || res.statusCode === 404) return process.exit(0);
          if (res.statusCode !== 200) return retry();
          var reply; try { reply = JSON.parse(raw); } catch (e) { return process.exit(0); }
          if (reply && reply.release === true && typeof reply.context === 'string' && reply.context) {
            process.stderr.write(reply.context, function () { process.exit(2); });
            return;
          }
          pollFailingSince = 0; pollFailures = 0;
          if (reply && reply.again === true) return pollOnce(body, 0);
          process.exit(0);
        });
      });
      var failed = false;
      function retry() {
        if (failed) return;
        failed = true;
        if (pollOwnerGone()) return process.exit(0);
        var now = Date.now();
        if (!pollFailingSince) pollFailingSince = now;
        // No Claude to watch (never measured, but possible): the old bounded retry.
        if (!pollOwner && now - pollFailingSince >= ${pt.giveUpMs}) return process.exit(0);
        pollFailures++;
        pollOnce(body, Math.min(${pt.retryMs} * Math.pow(2, pollFailures - 1), ${pt.retryMaxMs}));
      }
      r.on('timeout', function () { r.destroy(); });
      r.on('error', retry);
      r.end(JSON.stringify(body));
    }, delayMs);
  }
  function pollStart() {
    if (pollStarted) return;
    pollStarted = true;
    var ev; try { ev = JSON.parse(pollInput); } catch (e) { return process.exit(0); }
    if (!ev || typeof ev.hook_event_name !== 'string') return process.exit(0);
    // Only Claude's idle prompt among the Notifications (the install matcher says so too); never a subagent's stop.
    if (ev.hook_event_name === 'Notification' && ev.notification_type !== 'idle_prompt') return process.exit(0);
    if (ev.agent_id) return process.exit(0);
    pollOnce({ paneId: paneId, sessionId: typeof ev.session_id === 'string' ? ev.session_id : undefined, claudePid: CLAUDE_PID,
      event: ev.hook_event_name, source: typeof ev.source === 'string' ? ev.source : undefined,
      notificationType: typeof ev.notification_type === 'string' ? ev.notification_type : undefined,
      transcriptPath: typeof ev.transcript_path === 'string' ? ev.transcript_path : undefined }, 0);
  }
  try { process.stdin.setEncoding('utf8'); } catch (e) {}
  process.stdin.on('data', function (c) { if (pollInput.length < 1048576) pollInput += c; else process.exit(0); });
  process.stdin.on('end', pollStart);
  process.stdin.on('error', function () { process.exit(0); });
  setTimeout(function () { if (!pollStarted) process.exit(0); }, 3000);
  return;
}

// ── 277: UserPromptSubmit — a turn starts. Plain stdout on this event becomes Claude's CONTEXT, so the only thing ever
// printed is Workspace's one-line notice for the human, as JSON {"systemMessage"} (r2 F4: a woken turn shows who wrote).
if (kind === 'prompt') {
  if (!paneId) process.exit(0);
  var promptInput = '';
  var promptSent = false;
  function sendTurnStart() {
    if (promptSent) return;
    promptSent = true;
${sendPrompt ? `    // Who ran the hook, and the prompt text for Workspace's in-memory record of what the human typed (verified founder
    // relay: main keeps it only when it is bound to the human's own Enter). A prompt over 32,000 characters is not sent at
    // all: a cut one would be evidence of words the human did not submit as such. It crosses loopback only (127.0.0.1).
    var promptSession; var promptText;
    try { var promptEv = JSON.parse(promptInput); promptSession = promptEv.session_id; promptText = promptEv.prompt; } catch (e) {}
` : `    // Who ran the hook: its session id, nothing else from the event.
    var promptSession;
    try { promptSession = JSON.parse(promptInput).session_id; } catch (e) {}
`}    var tr = http.request({ hostname: '127.0.0.1', port: PORT, path: '/api/agent-turn-start', method: 'POST', timeout: 2000,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }
    }, function (res) {
      readReply(res, function (raw) {
        var reply; try { reply = JSON.parse(raw); } catch (e) {}
        if (res.statusCode === 200 && reply && typeof reply.systemMessage === 'string' && reply.systemMessage) {
          process.stdout.write(JSON.stringify({ systemMessage: reply.systemMessage }), function () { process.exit(0); });
          return;
        }
        process.exit(0);
      });
    });
    tr.on('timeout', function () { tr.destroy(); process.exit(0); });
    tr.on('error', function () { process.exit(0); });
    tr.end(JSON.stringify({ paneId: paneId, sessionId: typeof promptSession === 'string' ? promptSession : undefined, claudePid: CLAUDE_PID${sendPrompt ? `,
      prompt: typeof promptText === 'string' && promptText && promptText.length <= 32000 ? promptText : undefined` : ''} }));
  }
  try { process.stdin.setEncoding('utf8'); } catch (e) {}
  process.stdin.on('data', function (c) { if (promptInput.length < 1048576) promptInput += c; });
  process.stdin.on('end', sendTurnStart);
  process.stdin.on('error', sendTurnStart);
  setTimeout(sendTurnStart, 300);
  setTimeout(function () { process.exit(0); }, 3000);
  return;
}

// ── 366: PreToolUse on the built-in subagent tools (matcher Agent|Task) ────
// Inside a Workspace pane a subagent runs where the human cannot see it, so Workspace answers whether this project
// allows them (default: no) and the script prints Claude's deny with the reason the model reads. An allow prints
// nothing. Workspace unreachable, a bad reply or a timeout: deny (a pane is never left unguarded by a restart). Outside
// Workspace (no pane id) nothing is read or printed.
if (kind === 'subagent') {
  if (!paneId) process.exit(0);
  var subInput = '';
  var subStarted = false;
  var SUB_REASON = ${JSON.stringify(SUBAGENT_DENY_REASON)};
  function subDeny(reason) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny',
      permissionDecisionReason: typeof reason === 'string' && reason ? reason : SUB_REASON } }), function () { process.exit(0); });
  }
  function subStart() {
    if (subStarted) return;
    subStarted = true;
    var ev; try { ev = JSON.parse(subInput); } catch (e) { return subDeny(); }
    if (!ev || typeof ev.tool_name !== 'string') return subDeny();
    var desc = ev.tool_input && typeof ev.tool_input.description === 'string' ? ev.tool_input.description : undefined;
    var sr = http.request({ hostname: '127.0.0.1', port: PORT, path: '/api/agent-subagent', method: 'POST', timeout: ${SUBAGENT_REQUEST_TIMEOUT_MS},
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }
    }, function (res) {
      readReply(res, function (raw) {
        var reply; try { reply = JSON.parse(raw); } catch (e) {}
        if (res.statusCode === 200 && reply && reply.decision === 'allow') return process.exit(0);
        subDeny(reply && reply.decision === 'deny' ? reply.reason : undefined);
      });
    });
    sr.on('timeout', function () { sr.destroy(); });
    sr.on('error', function () { subDeny(); });
    sr.end(JSON.stringify({ paneId: paneId, tool: ev.tool_name, description: desc,
      sessionId: typeof ev.session_id === 'string' ? ev.session_id : undefined, claudePid: CLAUDE_PID }));
  }
  try { process.stdin.setEncoding('utf8'); } catch (e) {}
  process.stdin.on('data', function (c) { if (subInput.length < 1048576) subInput += c; });
  process.stdin.on('end', subStart);
  process.stdin.on('error', subStart);
  setTimeout(subStart, 1000);
  return;
}

// ── PermissionRequest: approve from map (193) ─────────────────────────────
// Claude Code runs this hook BESIDE its in-pane permission dialog (measured on
// 2.1.281): the dialog is already on screen, the first answer wins, and a hook
// that prints NOTHING leaves the dialog exactly as it is today. So every
// failure below — no pane id, Workspace down, a bad reply, the card closing —
// exits silently and the prompt stays in the pane. Only a real decision from
// Workspace is printed. On an in-pane No/Esc Claude kills this process; the
// server reads the dropped long-poll as that signal.
if (kind === 'permission') {
  if (!paneId) process.exit(0);
  var permInput = '';
  var permStarted = false;
  setTimeout(function () { process.exit(0); }, ${PERMISSION_HOOK_SELF_EXIT_MS});
  function permPost(path, payload, timeoutMs, done) {
    var r = http.request({ hostname: '127.0.0.1', port: PORT, path: path, method: 'POST', timeout: timeoutMs,
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }
    }, function (res) {
      readReply(res, function (raw) {
        if (res.statusCode !== 200) return process.exit(0);
        var reply; try { reply = JSON.parse(raw); } catch (e) { return process.exit(0); }
        done(reply || {});
      });
    });
    r.on('timeout', function () { r.destroy(); process.exit(0); });
    r.on('error', function () { process.exit(0); });
    r.end(JSON.stringify(payload));
  }
  function permAwait(id) {
    permPost(['', 'api', 'permission-requests', encodeURIComponent(id), 'await'].join('/'), { timeoutSec: 230 }, 245000, function (reply) {
      if (reply.status === 'pending') return permAwait(id);
      if (reply.status === 'decided' && (reply.behavior === 'allow' || reply.behavior === 'deny')) {
        // 441 r2: an allow may carry Claude permission updates ("Allow for this agent": the rule for this session).
        var decision = reply.behavior === 'allow'
          ? (Array.isArray(reply.updatedPermissions) && reply.updatedPermissions.length ? { behavior: 'allow', updatedPermissions: reply.updatedPermissions } : { behavior: 'allow' })
          : { behavior: 'deny', message: typeof reply.message === 'string' && reply.message ? reply.message : 'Denied from Workspace' };
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: decision } }), function () { process.exit(0); });
        return;
      }
      process.exit(0);
    });
  }
  function permStart() {
    if (permStarted) return;
    permStarted = true;
    var ev; try { ev = JSON.parse(permInput); } catch (e) { return process.exit(0); }
    if (!ev || ev.hook_event_name !== 'PermissionRequest' || typeof ev.tool_name !== 'string') return process.exit(0);
    permPost('/api/permission-requests', { paneId: paneId, tool: ev.tool_name, input: ev.tool_input || {},
      cwd: typeof ev.cwd === 'string' ? ev.cwd : undefined, transcriptPath: typeof ev.transcript_path === 'string' ? ev.transcript_path : undefined,
      // 441 r2: who ran this hook (the 437 identity check) and Claude's own suggestions (a rule's pattern).
      sessionId: typeof ev.session_id === 'string' ? ev.session_id : undefined, claudePid: CLAUDE_PID,
      suggestions: Array.isArray(ev.permission_suggestions) ? ev.permission_suggestions : undefined
    }, 5000, function (reply) {
      // 441 r2: a standing "Allow for this agent" rule answered at once.
      if (reply.decision && reply.decision.behavior === 'allow') {
        var standing = Array.isArray(reply.decision.updatedPermissions) && reply.decision.updatedPermissions.length
          ? { behavior: 'allow', updatedPermissions: reply.decision.updatedPermissions } : { behavior: 'allow' };
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: standing } }), function () { process.exit(0); });
        return;
      }
      if (typeof reply.id !== 'string' || !reply.id) return process.exit(0);
      permAwait(reply.id);
    });
  }
  try { process.stdin.setEncoding('utf8'); } catch (e) {}
  process.stdin.on('data', function (c) { if (permInput.length < 1048576) permInput += c; else process.exit(0); });
  process.stdin.on('end', permStart);
  process.stdin.on('error', function () { process.exit(0); });
  setTimeout(function () { if (!permStarted) process.exit(0); }, 3000);
  return;
}

// ── PostToolUse: clear the blocked latch, no toast (#100) ────────────────
// Answering a permission prompt fires NO hook — only ENDING the turn does —
// so a pane whose prompt was answered stayed 'blocked' while it streamed. A
// tool cannot execute while its own prompt is still up, so PostToolUse is the
// fact that the pane is working again. This runs on EVERY tool call, so it
// does the least possible: stdin only for the subagent flag (WS-027 r7), no
// transcript read, no toast, and an immediate exit outside a workspace pane.
if (kind === 'tooldone') {
  if (!paneId) process.exit(0);
  // The payload says whether this tool ran inside a SUBAGENT (agent_id is
  // present only there): a waiting message belongs to the pane's main agent,
  // so the server hands nothing over for a subagent's tool.
  var toolInput = '';
  var toolSent = false;
  function sendToolDone() {
    if (toolSent) return;
    toolSent = true;
    var subagent = false;
    var toolSession, toolTranscript, toolKey;
    try {
      var toolEv = JSON.parse(toolInput); subagent = !!toolEv.agent_id; toolSession = toolEv.session_id; toolTranscript = toolEv.transcript_path;
      // 421: which call ran, as the hash a refusal of the same call carries (a retry that worked closes its item).
      if (typeof toolEv.tool_name === 'string' && toolEv.tool_name) toolKey = toolCallKey(toolEv.tool_name, toolEv.tool_input) || undefined;
    } catch (e) {}
    var doneReq = http.request({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/agent-tool-done',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key }
    }, function (res) {
      readReply(res, function (raw) { emitContext('PostToolUse', raw); process.exit(0); });
    });
    doneReq.on('error', function () { process.exit(0); });
    doneReq.end(JSON.stringify({ paneId: paneId, subagent: subagent || undefined, toolKey: toolKey,
      sessionId: typeof toolSession === 'string' ? toolSession : undefined, claudePid: CLAUDE_PID,
      // 327: where the server reads the receipt of any messages this reply hands over.
      transcriptPath: typeof toolTranscript === 'string' ? toolTranscript : undefined }));
  }
  try { process.stdin.setEncoding('utf8'); } catch (e) {}
  process.stdin.on('data', function (c) { if (toolInput.length < 1048576) toolInput += c; });
  process.stdin.on('end', sendToolDone);
  process.stdin.on('error', sendToolDone);
  setTimeout(sendToolDone, 300);
  return;
}

// Claude Code delivers the hook payload as JSON on STDIN — it does NOT set a
// CLAUDE_NOTIFICATION_MESSAGE env var (that var is never populated). Read stdin
// to pull the Notification 'message'. We still post the toast even when the
// message is empty: an idle "Claude needs you" with no text is the headline
// signal, and flooding is already handled by the workspace's toast dedup +
// native throttle — so there's no need to suppress here.
var input = '';
var done = false;
try { process.stdin.setEncoding('utf8'); } catch (e) {}
process.stdin.on('data', function (c) { input += c; });
process.stdin.on('end', function () { post(parseMessage(input)); });
process.stdin.on('error', function () { post(''); });
// If no stdin is piped (e.g. a manual run), don't hang — post after a beat.
setTimeout(function () { post(parseMessage(input)); }, 500);

function parseMessage(raw) {
  try { return (JSON.parse(raw).message || '').toString().trim(); } catch (e) { return ''; }
}

// Claude's own conversation id from the hook payload — the reliable per-agent
// key the server uses to attribute this toast to the EXACT pane, even when
// several agents share one project folder (cwd can't disambiguate them).
// 277: this Stop ends a turn that a Stop hook (or a wake) continued: no second reminder, and a wake's receipt.
function parseStopHookActive(raw) {
  try { return JSON.parse(raw).stop_hook_active === true; } catch (e) { return false; }
}

function parseClaudeSession(raw) {
  try { return (JSON.parse(raw).session_id || '').toString().trim(); } catch (e) { return ''; }
}

// ── The turn's final assistant text (#93) ────────────────────────────────
// A Stop hook means "the turn ended" — it does NOT mean "the work is done".
// The most common real blocked case is an agent that ends its turn asking you
// something, which used to look exactly like a clean completion. Claude Code's
// Stop payload carries the answer directly:
//   { ..., hook_event_name: "Stop", last_assistant_message: "<final text>" }
// Verified against claude 2.1.220: full markdown, untruncated. We ship only
// its TAIL — the server classifies (shared/agent-question), never this script,
// so the heuristic stays testable TypeScript in one place.
var TAIL = ${FINAL_MESSAGE_TAIL_CHARS};

function tail(s) {
  if (typeof s !== 'string') return '';
  return s.length > TAIL ? s.slice(s.length - TAIL) : s;
}

function parseLastMessage(raw) {
  var payload;
  try { payload = JSON.parse(raw); } catch (e) { return ''; }
  var direct = payload && payload.last_assistant_message;
  if (typeof direct === 'string' && direct.trim()) return tail(direct);
  // Builds predating last_assistant_message still pass transcript_path. Read
  // the tail of the .jsonl and walk back to the newest assistant text block.
  return tail(lastAssistantFromTranscript(payload && payload.transcript_path));
}

// Transcripts run to megabytes, so read only the last chunk and scan backwards.
// The first line of that chunk is usually a fragment — JSON.parse throws and we
// skip it, which is exactly right.
var TRANSCRIPT_TAIL_BYTES = 262144;
var TRANSCRIPT_MAX_LINES = 400;

function transcriptTailLines(p) {
  if (typeof p !== 'string' || !p) return [];
  var fd = -1;
  try {
    var size = fs.statSync(p).size;
    var start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    var len = size - start;
    if (len <= 0) return [];
    var buf = Buffer.alloc(len);
    fd = fs.openSync(p, 'r');
    fs.readSync(fd, buf, 0, len, start);
    return buf.toString('utf8').split('\\n');
  } catch (err) {
    return []; /* unreadable transcript — stay silent, same as no signal */
  } finally {
    if (fd >= 0) { try { fs.closeSync(fd); } catch (e) {} }
  }
}

function lastAssistantFromTranscript(p) {
  var lines = transcriptTailLines(p);
  try {
    var scanned = 0;
    for (var i = lines.length - 1; i >= 0 && scanned < TRANSCRIPT_MAX_LINES; i--) {
      if (!lines[i]) continue;
      scanned++;
      var e;
      try { e = JSON.parse(lines[i]); } catch (err) { continue; }
      // Sub-agent turns land in the same file; only the MAIN thread's last
      // word is the one the human is being asked to answer.
      if (!e || e.type !== 'assistant' || e.isSidechain === true) continue;
      var content = e.message && e.message.content;
      if (!Array.isArray(content)) continue;
      var text = [];
      for (var c = 0; c < content.length; c++) {
        if (content[c] && content[c].type === 'text' && content[c].text) text.push(content[c].text);
      }
      if (text.length) return text.join('\\n');
    }
  } catch (err) {
    /* unparseable transcript — stay silent, same as no signal */
  }
  return '';
}

// ── A refusal in THIS turn (192) ────────────────────────────────────────
// An agent refused by the auto-mode classifier (or a deny rule) stops and
// says so in prose — often with no question mark — and nothing else marks it.
// The refusal itself is only in the transcript, as an is_error tool_result.
// Walk back to the turn's start (the last real user message) and return the
// newest refusal text; the server decides what it means.
var DENIAL_RE = /denied by the Claude Code auto mode classifier|auto mode classifier judged this action|Permission to use [^\\n]{1,80} has been denied/;

function turnDenialFromTranscript(p) {
  var lines = transcriptTailLines(p);
  var scanned = 0;
  for (var i = lines.length - 1; i >= 0 && scanned < TRANSCRIPT_MAX_LINES; i--) {
    if (!lines[i]) continue;
    scanned++;
    var e;
    try { e = JSON.parse(lines[i]); } catch (err) { continue; }
    if (!e || e.type !== 'user' || e.isSidechain === true) continue;
    var content = e.message && e.message.content;
    if (typeof content === 'string') { if (!e.isMeta) return ''; continue; }
    if (!Array.isArray(content)) continue;
    for (var c = 0; c < content.length; c++) {
      var part = content[c];
      if (!part) continue;
      // A human's own words start the turn: nothing before them is this turn's.
      if (part.type === 'text' && !e.isMeta) return '';
      if (part.type !== 'tool_result' || part.is_error !== true) continue;
      var body = typeof part.content === 'string' ? part.content : JSON.stringify(part.content || '');
      if (DENIAL_RE.test(body)) return body.slice(0, 400);
    }
  }
  return '';
}

function parseTurnDenial(raw) {
  try { return turnDenialFromTranscript(JSON.parse(raw).transcript_path); } catch (e) { return ''; }
}

// ── 421 r2: the SAME refusals, as ids, when the PermissionDenied hook never said so ──
// That hook exists only in newer Claude Code and fires only in auto mode. The transcript always has the refusal: an
// is_error tool_result with the classifier's own sentence, answering a tool_use that names the tool and its input.
// For each call of THIS turn the classifier refused and that did not run later in the turn, send what the hook
// would have sent: tool name, call hash, Bash action class, rule label, and a hash of each refusal's tool_use id (so
// one refusal heard twice, by the hook and here, or at two Stops of one turn, counts once). Never any text.
var CLASSIFIER_DENIAL_RE = /denied by the Claude Code auto mode classifier|auto mode classifier judged this action/;
var TURN_REFUSALS_MAX = 5;

function refusalCallId(id) {
  try { return typeof id === 'string' && id ? require('crypto').createHash('sha256').update(id).digest('hex').slice(0, 16) : ''; } catch (e) { return ''; }
}

function turnRefusalsFromTranscript(p) {
  var lines = transcriptTailLines(p);
  var uses = {};      // tool_use id → { tool, key, action }
  var results = [];   // newest first: { id, denied, error, label }
  var scanned = 0;
  walk: for (var i = lines.length - 1; i >= 0 && scanned < TRANSCRIPT_MAX_LINES; i--) {
    if (!lines[i]) continue;
    scanned++;
    var e;
    try { e = JSON.parse(lines[i]); } catch (err) { continue; }
    if (!e || e.isSidechain === true) continue;
    var content = e.message && e.message.content;
    if (e.type === 'assistant' && Array.isArray(content)) {
      for (var a = 0; a < content.length; a++) {
        var use = content[a];
        if (!use || use.type !== 'tool_use' || typeof use.id !== 'string' || typeof use.name !== 'string' || !use.name || use.name.length > 200) continue;
        uses[use.id] = { tool: use.name, key: toolCallKey(use.name, use.input), action: use.name === 'Bash' ? bashRefusalAction(use.input) : undefined };
      }
      continue;
    }
    if (e.type !== 'user') continue;
    if (typeof content === 'string') { if (!e.isMeta) break; continue; }
    if (!Array.isArray(content)) continue;
    // Newest first within the entry too (parallel calls answer in one entry, in order).
    for (var c = content.length - 1; c >= 0; c--) {
      var part = content[c];
      if (!part) continue;
      // A human's own words start the turn: nothing before them is this turn's.
      if (part.type === 'text' && !e.isMeta) break walk;
      if (part.type !== 'tool_result' || typeof part.tool_use_id !== 'string') continue;
      var body = part.is_error === true ? (typeof part.content === 'string' ? part.content : JSON.stringify(part.content || '')) : '';
      var denied = part.is_error === true && CLASSIFIER_DENIAL_RE.test(body);
      var reason = denied ? /Reason:\\s*(\\[[^\\]\\n]{1,60}\\])/.exec(body) : null;
      results.push({ id: part.tool_use_id, denied: denied, error: part.is_error === true, label: reason ? refusalLabelOf(reason[1]) : undefined });
    }
  }
  // r3: ORDER decides. Only a success AFTER a refusal means the agent got round it; a success before it says nothing
  // about the later attempt, which is the one that stands. "results" is newest first, so "ranLater" holds exactly the
  // calls that succeeded later in the turn than the result being looked at.
  var ranLater = {};
  var byKey = {}, order = [];
  for (var d = 0; d < results.length; d++) {
    var res = results[d];
    var call = uses[res.id];
    if (!call || !call.key) continue;
    if (!res.error) { ranLater[call.key] = true; continue; }
    if (!res.denied || ranLater[call.key]) continue;
    var callId = refusalCallId(res.id);
    if (!callId) continue;
    var entry = byKey[call.key];
    if (!entry) {
      if (order.length >= TURN_REFUSALS_MAX) continue;
      entry = byKey[call.key] = { tool: call.tool, key: call.key, action: call.action, label: res.label, callIds: [] };
      order.push(entry);
    }
    if (entry.callIds.length < 20) entry.callIds.push(callId);
  }
  // Oldest first, so the newest refusal is the last one the server notes (it raises the newest).
  return order.reverse();
}

function parseTurnRefusals(raw) {
  try { return turnRefusalsFromTranscript(JSON.parse(raw).transcript_path); } catch (e) { return []; }
}

function post(msg) {
  var claudeSessionId = parseClaudeSession(input);
  if (done) return;
  done = true;
  var title, detail, severity, ttlMs;
  if (kind === 'notification') {
    title = 'Claude needs you';
    detail = msg;
    severity = 'warn';
    ttlMs = 0;
  } else {
    // "Claude done" is the DEFAULT for a Stop, not the verdict. The server
    // rewrites it to a sticky "Claude asked you something" when lastMessage
    // below turns out to end on a question — that judgement lives there so it
    // can be unit-tested and changed without reinstalling anyone's hooks.
    title = 'Claude done';
    detail = '';
    severity = 'info';
    ttlMs = 5000;
  }
  // Only Stop carries a final message worth classifying; a Notification's own
  // 'message' field already says what it wants.
  var lastMessage = kind === 'stop' ? parseLastMessage(input) : '';
  var turnDenial = kind === 'stop' ? parseTurnDenial(input) : '';
  var turnRefusals = kind === 'stop' && paneId ? parseTurnRefusals(input) : [];
  var body = JSON.stringify({
    title: title,
    detail: detail || undefined,
    severity: severity,
    ttlMs: ttlMs,
    cwd: process.cwd(),
    kind: kind,
    notificationType: (function () { try { return JSON.parse(input).notification_type; } catch (_) { return undefined; } })(),
    paneId: paneId || undefined,
    claudeSessionId: claudeSessionId || undefined,
    lastMessage: lastMessage || undefined,
    turnDenial: turnDenial || undefined,
    turnRefusals: turnRefusals.length ? turnRefusals : undefined,
    stopHookActive: kind === 'stop' ? parseStopHookActive(input) || undefined : undefined,
    // 327: where the server reads the receipt of any messages a Stop reply hands over.
    transcriptPath: kind === 'stop' ? (function () { try { var t = JSON.parse(input).transcript_path; return typeof t === 'string' ? t : undefined; } catch (_) { return undefined; } })() : undefined,
    // 277 r3 G2: a Notification names its Claude too, so a nested Claude's never moves the pane's state.
    claudePid: kind === 'stop' || kind === 'notification' ? CLAUDE_PID : undefined
  });
  var req = http.request({
    hostname: '127.0.0.1',
    port: PORT,
    path: '/api/toast',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + key
    }
  }, function (res) {
    if (kind !== 'stop') return process.exit(0);
    readReply(res, function (raw) { emitContext('Stop', raw); process.exit(0); });
  });
  req.on('error', function () { process.exit(0); });
  req.end(body);
}
`
}
