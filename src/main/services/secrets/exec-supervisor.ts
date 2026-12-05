/** 533: this inert process owns the future command's group, but receives no
 * command or secret until main has recorded its PID and acknowledged ownership.
 * Losing the watchdog closes IPC and kills the group, even before registration. */
const EXEC_COMMAND_GATE = String.raw`
const { spawn, spawnSync } = require('node:child_process');
let started = false;
function stop() {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(process.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-process.pid, 'SIGKILL');
  } catch {}
  process.exit(1);
}
function report(code, signal, reason) {
  if (!process.connected) { stop(); return; }
  process.send({ type: 'done', code, signal, reason }, error => { if (error) stop(); });
}
process.on('disconnect', stop);
process.on('uncaughtException', stop);
process.on('message', m => {
  if (m.type !== 'exec' || started || !process.connected) return;
  started = true;
  const windows = process.platform === 'win32';
  let command;
  try {
    command = spawn(windows ? (m.env.ComSpec || 'cmd.exe') : '/bin/sh', windows ? ['/d', '/s', '/c', m.command] : ['-c', m.command], {
      cwd: m.cwd, env: m.env, detached: false, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit']
    });
  } catch { report(null, null, 'start-error'); return; }
  command.on('error', () => report(null, null, 'start-error'));
  // The watchdog kills this whole known group after receiving the real outcome.
  // Directly inherited output pipes drain there after all group members exit.
  command.on('exit', (code, signal) => report(code, signal, null));
});
if (!process.connected) stop();
`

/** IPC watchdog: starts only an inert, secret-free group leader until main
 * acknowledges its PID. Neither command nor secrets are interpolated in argv.
 * 587: `cleanup` names the run's folder of file-secret copies (secret-files.ts);
 * the watchdog removes it once the group is dead and on any exit of its own, so
 * a Workspace crash cannot leave a key on disk (main removes it too). r2: the
 * folder arrives in its own message, BEFORE main writes into it; main writes
 * only after `cleanup-owned`, so main's SIGKILL at any point leaves nothing. */
export const EXEC_SUPERVISOR = 'const COMMAND_GATE = ' + JSON.stringify(EXEC_COMMAND_GATE) + ';\n' + String.raw`
const { spawn, spawnSync } = require('node:child_process');
let child, timer, payload, childOutcome, ending = false, reason = null, cleanup = null;
function removeFiles() {
  if (!cleanup) return;
  try { require('node:fs').rmSync(cleanup, { recursive: true, force: true }); cleanup = null; } catch {}
}
process.on('exit', removeFiles);
function killGroup() {
  if (!child || !child.pid) return true;
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
      return r.status === 0;
    }
    process.kill(-child.pid, 'SIGKILL');
    return true;
  } catch (e) { return e.code === 'ESRCH'; }
}
function stop(why) {
  reason = reason || why;
  payload = undefined;
  const killed = killGroup();
  if (!killed) reason = 'kill-unconfirmed';
  if (!child) finish(null, 'SIGKILL', reason);
}
process.stdout.on('error', () => stop('owner-disconnected'));
process.stderr.on('error', () => stop('owner-disconnected'));
process.on('uncaughtException', () => { killGroup(); process.exit(1); });
process.on('disconnect', () => { stop('owner-disconnected'); setTimeout(() => process.exit(0), 1000).unref(); });
process.on('SIGTERM', () => stop('owner-stopped'));
process.on('SIGINT', () => stop('owner-stopped'));
process.on('message', (m) => {
  if (m.type === 'kill') { stop(m.reason || 'owner-stopped'); return; }
  if (m.type === 'commit' && child && payload && !ending && !reason) {
    const execution = payload;
    payload = undefined;
    child.send(execution, error => { if (error) stop('start-error'); });
    return;
  }
  if (m.type === 'cleanup') {
    // r2: take the run's folder BEFORE main writes a file into it; main writes only on this acknowledgement.
    if (child || ending || reason || cleanup || typeof m.cleanup !== 'string' || !/[\\/]run-[^\\/]+$/.test(m.cleanup)) { stop('start-error'); return; }
    cleanup = m.cleanup;
    if (!process.connected) { stop('owner-disconnected'); return; }
    process.send({ type: 'cleanup-owned' }, error => { if (error) stop('owner-disconnected'); });
    return;
  }
  if (m.type !== 'start' || child || ending) return;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_CHANNEL_FD;
  delete env.NODE_CHANNEL_SERIALIZATION_MODE;
  payload = { type: 'exec', command: m.command, cwd: m.cwd, env };
  try {
    child = spawn(process.execPath, ['-e', COMMAND_GATE], {
      cwd: m.cwd, env: { ELECTRON_RUN_AS_NODE: '1' }, detached: process.platform !== 'win32',
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    });
  } catch { finish(null, null, 'start-error'); return; }
  if (process.connected) process.send({ type: 'pid', pid: child.pid });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  timer = setTimeout(() => stop('timeout'), m.timeoutMs);
  child.on('message', result => {
    if (result.type !== 'done' || childOutcome) return;
    childOutcome = result;
    if (!killGroup()) reason = 'kill-unconfirmed';
  });
  child.on('error', () => finish(null, null, 'start-error'));
  child.on('exit', () => { if (!killGroup()) reason = 'kill-unconfirmed'; });
  child.on('close', (code, signal) => finish(childOutcome ? childOutcome.code : code, childOutcome ? childOutcome.signal : signal, reason || (childOutcome ? childOutcome.reason : 'command-gate-lost')));
});
function finish(code, signal, why) {
  if (ending) return;
  ending = true;
  payload = undefined;
  clearTimeout(timer);
  removeFiles();
  if (process.connected) process.send({ type: 'done', code, signal, reason: why }, () => process.disconnect());
  else process.exit(0);
}
`
