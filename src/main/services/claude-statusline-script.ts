/**
 * Source for the opt-in Claude Code statusLine transport, written to
 * <userData>/claude-statusline.js and run by Claude Code as
 *
 *   "<abs>/node" "<userData>/claude-statusline.js" # hormesis-workspace-statusline
 *
 * It has two independent jobs, started together as soon as stdin closes:
 *
 *   1. REPORT: forward only the numeric `rate_limits.five_hour` /
 *      `rate_limits.seven_day` fields, the session id, a timestamp and a hash
 *      of the reporting process's config directory to the
 *      local API — and, separately, the numeric `context_window.context_window_size`
 *      and `used_percentage` (191: context caps are a share of the window the
 *      harness reports, never an estimate). Nothing else from the input
 *      (prompt, cwd, model, cost, transcript path) ever leaves the process.
 *      Bounded by a short timeout so a down or wedged Workspace never holds
 *      the status line.
 *   2. DISPLAY: when the user had a statusLine before opting in, run that exact
 *      command with the exact stdin bytes and pass its stdout/stderr and exit
 *      code through untouched. Otherwise print nothing.
 *
 * Claude Code cancels an in-flight statusLine when the next update arrives
 * (300 ms debounce), which is why reporting starts before the chained command
 * rather than after it.
 */
import { paneRouteJs } from './pane-route'

export const STATUSLINE_POST_TIMEOUT_MS = 300
export const STATUSLINE_PATH = '/api/claude-plan-usage'
export const STATUSLINE_CONTEXT_PATH = '/api/claude-context-window'

/**
 * How the script stops the chained command when Claude Code cancels it.
 *
 * Everywhere: signal the `sh -c` child. That is enough where the shell execs a lone simple command in place (macOS
 * /bin/sh is bash, which does). On Linux, /bin/sh is often dash (Debian, Ubuntu), which forks the command instead,
 * and bash forks too for a compound command; signalling only the shell then orphans the command, which keeps
 * running and holds Claude Code's stderr pipe open (#41). So on Linux the script also signals every descendant of
 * the child, read from one `ps` snapshot taken before any signal is sent. macOS and Windows keep the plain kill.
 */
function killChainedJs(platform: NodeJS.Platform): string {
  if (platform !== 'linux') {
    return `function killChained(child, sig) { try { child.kill(sig); } catch (e) {} }`
  }
  return `\
function killTree(root, sig) {
  var kids = {};
  try {
    var out = require('child_process').spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 1000 }).stdout || '';
    out.split('\\n').forEach(function (line) {
      var m = line.trim().match(/^(\\d+)\\s+(\\d+)$/);
      if (m) (kids[m[2]] = kids[m[2]] || []).push(Number(m[1]));
    });
  } catch (e) {}
  var all = [];
  var queue = [root];
  while (queue.length) {
    var pid = queue.shift();
    all.push(pid);
    (kids[pid] || []).forEach(function (k) { if (all.indexOf(k) < 0 && queue.indexOf(k) < 0) queue.push(k); });
  }
  all.forEach(function (pid) { try { process.kill(pid, sig); } catch (e) {} });
}
function killChained(child, sig) {
  if (typeof child.pid === 'number') killTree(child.pid, sig);
  else { try { child.kill(sig); } catch (e) {} }
}`
}

export function claudeStatusLineScript(apiKeyPath: string, port: number, statePath: string, platform: NodeJS.Platform = process.platform): string {
  return `\
'use strict';
var fs = require('fs');
var http = require('http');
var spawn = require('child_process').spawn;

${paneRouteJs(apiKeyPath, port)}
var STATE_PATH = ${JSON.stringify(statePath)};
var POST_TIMEOUT_MS = ${STATUSLINE_POST_TIMEOUT_MS};
var MARKER = 'hormesis-workspace-statusline';
var MAX_PARSE_BYTES = 1048576;

var chunks = [];
var started = false;
if (process.stdin.isTTY) start();
else {
  process.stdin.on('data', function (c) { chunks.push(c); });
  process.stdin.on('end', start);
  process.stdin.on('error', start);
}

function start() {
  if (started) return;
  started = true;
  var raw = Buffer.concat(chunks);
  var pending = 3;
  var code = 0;
  function settle() { if (--pending === 0) process.exitCode = code; }
  var input = parse(raw);
  post(${JSON.stringify(STATUSLINE_PATH)}, readings(input), settle);
  post(${JSON.stringify(STATUSLINE_CONTEXT_PATH)}, contextReading(input), settle);
  display(raw, function (c) { code = c; settle(); });
}

function num(x) { return typeof x === 'number' && isFinite(x); }

function parse(raw) {
  if (raw.length > MAX_PARSE_BYTES) return null;
  var input;
  try { input = JSON.parse(raw.toString('utf8')); } catch (e) { return null; }
  return input && typeof input === 'object' ? input : null;
}

function sessionOf(input) {
  var session = input && input.session_id;
  return typeof session === 'string' && session && session.length <= 512 ? session : null;
}

function contextReading(input) {
  var session = sessionOf(input);
  var cw = input && input.context_window;
  if (!session || !cw || typeof cw !== 'object') return null;
  var size = cw.context_window_size;
  if (!num(size) || size <= 0 || Math.floor(size) !== size) return null;
  var body = { sessionId: session, contextWindowSize: size };
  if (num(cw.used_percentage) && cw.used_percentage >= 0 && cw.used_percentage <= 100) body.usedPercentage = cw.used_percentage;
  return body;
}

function readings(input) {
  if (!input) return null;
  var session = sessionOf(input);
  if (!session) return null;
  var limits = input.rate_limits;
  if (!limits || typeof limits !== 'object') return null;
  var windows = {};
  var any = false;
  [['five_hour', 'fiveHour'], ['seven_day', 'sevenDay']].forEach(function (pair) {
    var w = limits[pair[0]];
    if (!w || typeof w !== 'object' || !num(w.used_percentage) || w.used_percentage < 0 || w.used_percentage > 100) return;
    windows[pair[1]] = {
      usedPercentage: w.used_percentage,
      resetsAt: num(w.resets_at) && w.resets_at > 0 && Math.floor(w.resets_at) === w.resets_at ? w.resets_at : null
    };
    any = true;
  });
  // Account provenance belongs to the reporting process, never the mutable pane pin.
  // Hash the resolved config directory so no filesystem path rides with the reading.
  var path = require('path');
  var dir = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(require('os').homedir(), '.claude'));
  var accountKey = require('crypto').createHash('sha256').update(dir).digest('hex');
  return any ? { sessionId: session, observedAt: Date.now(), windows: windows, accountKey: accountKey } : null;
}

function post(path, body, done) {
  var finished = false;
  var timer = null;
  function finish() { if (finished) return; finished = true; if (timer) clearTimeout(timer); done(); }
  if (!body) return finish();
  var key;
  try { key = fs.readFileSync(KEY_PATH, 'utf8').trim(); } catch (e) { return finish(); }
  if (!key) return finish();
  var payload = JSON.stringify(body);
  var req;
  try {
    req = http.request({
      hostname: '127.0.0.1', port: PORT, path: path, method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload),
        'Authorization': 'Bearer ' + key, 'Connection': 'close' }
    }, function (res) { res.on('error', finish); res.on('end', finish); res.resume(); });
  } catch (e) { return finish(); }
  timer = setTimeout(function () { try { req.destroy(); } catch (e) {} finish(); }, POST_TIMEOUT_MS);
  req.on('error', finish);
  req.end(payload);
}

function chainedCommand() {
  try {
    var state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    var cmd = state && state.chainCommand;
    // Never chain to ourselves: that would fork until Claude Code cancels us.
    return typeof cmd === 'string' && cmd.trim() && cmd.indexOf(MARKER) < 0 ? cmd : null;
  } catch (e) { return null; }
}

${killChainedJs(platform)}

function display(raw, done) {
  var cmd = chainedCommand();
  if (!cmd) return done(0);
  var child;
  try {
    child = spawn(cmd, { shell: true, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  } catch (e) { return done(1); }
  var ended = false;
  function end(c) { if (ended) return; ended = true; done(c); }
  ['SIGTERM', 'SIGINT', 'SIGHUP'].forEach(function (sig) {
    process.on(sig, function () { killChained(child, sig); process.exit(1); });
  });
  process.stdout.on('error', function () {});
  child.stdout.pipe(process.stdout, { end: false });
  child.stdin.on('error', function () {});
  child.stdin.end(raw);
  child.on('error', function () { end(1); });
  child.on('close', function (c) { end(typeof c === 'number' ? c : 1); });
}
`
}
