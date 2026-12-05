'use strict';
// 669 slot rig: the stand-in `claude` (run through a link named `claude` to node, so Workspace sees its agent).
// One behaviour per pane folder, from the folder name's prefix (limit-1, trust-1, picker-1, hung-1, idle-1, work-1):
//   limit  Claude at its weekly limit: a conversation whose last entry is Claude's synthetic rate_limit entry, the limit
//          menu on screen, OSC 7501 blocked (as 2.1.326 reports at its menu).
//   trust  Claude's "trust this folder" dialog (agent-dialogs.ts signature + footer); no conversation.
//   picker a screen with no composer and no conversation (the resume picker / the agent (3) on 20 Nov): stuck [no-session].
//   hung   OSC 7501 working, one transcript write, then silence (no output, no child process).
//   idle | work  a resting Claude: composer drawn, OSC idle, a conversation on disk. A typed line is recorded, answered
//          with one transcript turn (user + assistant), and the prompt redrawn.
// No network, no API call, no hook. Every key it receives is recorded in $SLOT_RIG_REPORTS/<folder>.json.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[i + 1] : null; };
const id = flag('--session-id') || flag('--resume') || flag('-r') || crypto.randomUUID();
const cwd = process.env.PWD || process.cwd();
const name = path.basename(cwd);
const cls = name.split('-')[0];
const reports = process.env.SLOT_RIG_REPORTS;
const report = { pid: process.pid, cls, name, startedAt: Date.now(), argv, id, typed: [], turns: 0 };
const save = () => { if (reports) { try { fs.writeFileSync(path.join(reports, name + '.json'), JSON.stringify(report)); } catch (e) {} } };
// Every key this pane ever received, across launches (a restart starts a new stub): `<folder>.typed.jsonl`.
const logTyped = (text) => { if (reports) { try { fs.appendFileSync(path.join(reports, name + '.typed.jsonl'), JSON.stringify({ at: Date.now(), pid: process.pid, text }) + '\n'); } catch (e) {} } };
const out = (s) => { try { process.stdout.write(s); } catch (e) {} };
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
const dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', slug(cwd));
const file = path.join(dir, id + '.jsonl');
let parent = null;
function entry(type, text, extra) {
  const uuid = crypto.randomUUID();
  const e = { parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: id, version: '2.1.326', gitBranch: '', type, uuid, timestamp: new Date().toISOString(),
    message: type === 'user' ? { role: 'user', content: text } : { id: uuid, type: 'message', role: 'assistant', model: (extra && extra.model) || 'claude-haiku-4-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }, ...(extra && extra.top) };
  parent = uuid;
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(file, JSON.stringify(e) + '\n');
}
// Claude 2.1's composer: a `❯` row at column 0 between two rules (claude-screen.ts findComposer), the cursor on that row.
const RULE_ROW = '─'.repeat(60);
const COMPOSER = ['', RULE_ROW, '❯ ', RULE_ROW, '  ? for shortcuts'];
const LIMIT = ["  ⎿  You've hit your weekly limit · resets Nov 22 at 5am (Europe/Bucharest)", '     /upgrade to increase your usage limit.', '', ' What do you want to do?', '', ' ❯ 1. Stop and wait for limit to reset', '   2. Add funds to continue with usage credits', '   3. Upgrade your plan'];
const TRUST = [' Do you trust the files in this folder?', '', ' ' + cwd, '', ' ❯ 1. Yes, I trust this folder', '   2. No, exit', '', ' Enter to confirm · Esc to cancel'];
let osc = false, probing = true, probe = '', line = '';
const report7501 = (state) => { if (osc) out(`\x1b]7501;state=${state}:app=claude-code\x07`); };
// The composer's cursor sits inside its box (Workspace types only into a composer it can see around the cursor).
const draw = (lines) => out('\r\n' + lines.join('\r\n') + '\r\n' + (lines === COMPOSER || lines[lines.length - 1] === COMPOSER[COMPOSER.length - 1] ? '\x1b[3A\x1b[3G' : ''));
if (process.stdin.isTTY) process.stdin.setRawMode(true);
// Claude's composer, as Workspace reads it: typed keys show as typed; a bracketed paste with line breaks shows as
// "[Pasted text #N +L lines]" (claude-screen.ts composerShowsOnlyPaste); line breaks inside a paste never submit; Enter
// outside one does, and the transcript gets the whole text (cover + paste), which Workspace's receipt watch confirms.
let inPaste = false, pasteBuf = '', pastes = 0, full = '', shown = '';
// Claude grows its composer box around what it holds (a long cover line wraps INSIDE the box): redraw the screen with the
// box sized to the text and the cursor at its end, so Workspace's composer reading sees one box holding the cursor.
const renderComposer = () => {
  const w = Math.max(40, (process.stdout.columns || 100) - 1);
  const text = '❯ ' + shown;
  const rows = [];
  for (let i = 0; i < text.length; i += w) rows.push(text.slice(i, i + w));
  const rule = '─'.repeat(Math.min(w, 120));
  out('\x1b[2J\x1b[H ✻ Welcome to Claude Code (slot rig stub: ' + cls + ')\r\n\r\n' + rule + '\r\n' + rows.join('\r\n') + '\r\n' + rule + '\r\n  ? for shortcuts');
  out(`\x1b[${3 + rows.length};${rows[rows.length - 1].length + 1}H`);
};
const submit = () => {
  const text = full.replace(/[\r\n]+$/, ''); full = ''; pastes = 0; shown = '';
  if (!text) return;
  report7501('working');
  setTimeout(() => {
    try { entry('user', text); entry('assistant', 'ok'); } catch (e) {}
    report.turns++; save();
    draw(['● ok', ...COMPOSER]);
    report7501('idle');
  }, 800);
};
process.stdin.on('data', (d) => {
  const s = d.toString('utf8');
  if (probing) { probe += s; return; }
  const keys = s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[\?[\d;]*c/g, '').replace(/\x1b\[[\d;]*R/g, '');
  if (!keys) return;
  const plain = keys.replace(/\x1b\[(?:200|201)~/g, '');
  if (plain) { report.typed.push({ at: Date.now(), text: plain.slice(0, 300) }); save(); logTyped(plain.slice(0, 300)); }
  if (cls !== 'idle' && cls !== 'work') return;
  for (let i = 0; i < keys.length;) {
    if (keys.startsWith('\x1b[200~', i)) { inPaste = true; pasteBuf = ''; i += 6; continue; }
    if (keys.startsWith('\x1b[201~', i)) {
      inPaste = false; i += 6;
      const breaks = (pasteBuf.replace(/[\r\n]+$/, '').match(/\r\n|\r|\n/g) || []).length;
      shown += breaks ? `[Pasted text #${++pastes} +${breaks} lines]` : pasteBuf.replace(/[\x00-\x1f\x7f]/g, '');
      full += pasteBuf;
      renderComposer();
      continue;
    }
    const ch = keys[i++];
    if (inPaste) { pasteBuf += ch; continue; }
    if (ch === '\r' || ch === '\n') { submit(); continue; }
    if (ch >= ' ' && ch !== '\x7f') { full += ch; shown += ch; }
  }
  if (shown && !inPaste) renderComposer();
});
out('\x1b]7501;?\x07\x1b[c');
setTimeout(() => {
  probing = false;
  const o = probe.indexOf('\x1b]7501;'), da = probe.search(/\x1b\[\?[\d;]*c/);
  osc = o >= 0 && (da < 0 || o < da);
  report.osc = osc;
  // Claude's TUI turns bracketed paste on at start: Workspace types only once that input layer is live (agentInputLive).
  out('\x1b[?2004h');
  out('\x1b[2J\x1b[H ✻ Welcome to Claude Code (slot rig stub: ' + cls + ')\r\n');
  if (cls === 'limit') {
    entry('user', 'continue'); entry('assistant', LIMIT[0].trim(), { model: '<synthetic>', top: { error: 'rate_limit', isApiErrorMessage: true } });
    draw(LIMIT); report7501('blocked');
  } else if (cls === 'trust') {
    draw(TRUST);
  } else if (cls === 'picker') {
    draw([' Resume Session', '', ' ❯ (no conversations found in this folder)', '', ' ↑/↓ to select · Esc to exit']);
  } else if (cls === 'hung') {
    entry('user', 'start a long task'); draw(['✻ Working… (esc to interrupt)']); report7501('working');
  } else {
    entry('user', 'hello'); entry('assistant', 'ready'); draw(COMPOSER); report7501('idle');
  }
  save();
}, 1500);
const bye = () => { if (osc) out('\x1b]7501;state=clear\x07'); report.exitedAt = Date.now(); save(); process.exit(0); };
for (const sig of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(sig, bye);
setInterval(() => {}, 60000);
