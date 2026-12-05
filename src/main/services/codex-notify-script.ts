import { paneRouteJs } from './pane-route'

/**
 * Returns the source for a small Node.js script wired into Codex's `notify`
 * config key (~/.codex/config.toml). Codex invokes the program with a single
 * JSON event as the LAST argv (unlike Claude's hooks, which deliver JSON on
 * stdin) — currently the only documented event is `agent-turn-complete`.
 *
 *   notify = ["<abs>/node", "<appData>/codex-notify.js"]
 *
 * The script maps the event to the same /api/toast POST the Claude hooks
 * use, so a finishing Codex turn surfaces exactly like "Claude done".
 * Best-effort by design: any parse/read failure exits 0 silently — a broken
 * notifier must never break Codex itself.
 */
export function codexNotifyScript(apiKeyPath: string, port: number): string {
  return `\
'use strict';
var fs = require('fs');
var http = require('http');

${paneRouteJs(apiKeyPath, port)}
// PTY session id of the pane this notify fired in — set by pty-manager as
// HORMESIS_PANE_ID. Lets the server attribute the toast to the exact pane.
var paneId = process.env.HORMESIS_PANE_ID || '';

var key;
try { key = fs.readFileSync(KEY_PATH, 'utf8').trim(); } catch (e) { process.exit(0); }
if (!key) process.exit(0);

// Codex appends the JSON event as the last argument.
var event = {};
try { event = JSON.parse(process.argv[process.argv.length - 1] || '{}'); } catch (e) {}
var type = (event.type || '').toString();
// Only agent-turn-complete is defined today; pass anything unknown through
// as a generic "Codex" toast rather than dropping it — future event types
// should still surface somehow.
var lastMessage = (event['last-assistant-message'] || '').toString().trim();
var detail = lastMessage;
if (detail.length > 200) detail = detail.slice(0, 200) + '…';

var body = JSON.stringify({
  title: type === 'agent-turn-complete' || !type ? 'Codex done' : 'Codex: ' + type,
  detail: detail || undefined,
  severity: 'info',
  ttlMs: 5000,
  cwd: process.cwd(),
  agent: 'codex',
  kind: type === 'agent-turn-complete' ? 'stop' : undefined,
  lastMessage: lastMessage || undefined,
  paneId: paneId || undefined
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
}, function () { process.exit(0); });
req.on('error', function () { process.exit(0); });
req.end(body);
`
}
