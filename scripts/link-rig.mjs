#!/usr/bin/env node
// Workspace link rig (529): two link "machines" as two OS processes on this computer, linked the way two real
// machines are, minus sshd: each has its own userData, link key, records, mailbox and REAL gateway (a unix socket
// here; a named pipe on Windows), and the dialling side runs the SHIPPED hormesis-link helper, so the bytes on the
// wire are the bytes an SSH hop carries. Scenarios: pair (code + six words), message, reply, park → typed,
// stale-target, unreachable (kill one machine), resync (restart it: no duplicate typing, the queued message goes),
// revoke (the other side clears at its next connect).
//
//   node scripts/link-rig.mjs [--out <dir>] [--only pair,message,...]
//
// Writes timeline.jsonl and report.md to --out (default: a temp folder, printed). Light: two node processes, no
// Electron, no real agents. Run it from your own copy (it bundles src/main/services/link with esbuild).

import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs, result, reportMarkdown, exitCode, SCENARIOS } from './link-rig-lib.mjs'

const args = parseArgs(process.argv.slice(2))
const out = resolve(args.out ?? mkdtempSync(join(tmpdir(), 'hw-link-rig-')))
mkdirSync(out, { recursive: true })
const timeline = join(out, 'timeline.jsonl')
writeFileSync(timeline, '')
const mark = (event, data = {}) => appendFileSync(timeline, `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`)
const want = (id) => !args.only || args.only.includes(id)
const helper = resolve('resources/link/hormesis-link.mjs')

async function bundle() {
  const { build } = await import('esbuild')
  const entry = resolve('src/main/services/link/rig-machine.fixtures.ts')
  const file = join(out, 'rig-machine.mjs')
  await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: file, logLevel: 'error', banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" } })
  return file
}

function machine(script, name, userData) {
  const child = spawn(process.execPath, [script, userData, name, helper], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '', HW_SILENT: '1' } })
  const waiting = new Map()
  let seq = 0
  let readyResolve
  const ready = new Promise((r) => { readyResolve = r })
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += d.toString().slice(0, 2000) })
  createInterface({ input: child.stdout }).on('line', (line) => {
    let m
    try { m = JSON.parse(line) } catch { return }
    if (m.ready) return readyResolve(m)
    const w = waiting.get(m.id)
    if (w) { waiting.delete(m.id); w(m) }
  })
  const call = (op, extra = {}) => new Promise((resolveCall, reject) => {
    const id = ++seq
    const t = setTimeout(() => { waiting.delete(id); reject(new Error(`${name} ${op} timed out`)) }, 30_000)
    waiting.set(id, (m) => { clearTimeout(t); m.ok ? resolveCall(m) : reject(Object.assign(new Error(m.error), { code: m.code })) })
    child.stdin.write(`${JSON.stringify({ id, op, ...extra })}\n`)
  })
  const exited = new Promise((r) => child.on('exit', r))
  return { name, child, call, ready, exited, stderr: () => stderr, pid: child.pid }
}

const until = async (fn, timeoutMs, stepMs = 50) => {
  const start = Date.now()
  for (;;) {
    const v = await fn().catch(() => null)
    if (v) return { v, ms: Date.now() - start }
    if (Date.now() - start > timeoutMs) return { v: null, ms: Date.now() - start }
    await new Promise((r) => setTimeout(r, stepMs))
  }
}

async function main() {
  const script = await bundle()
  const dirs = { mac: join(out, 'mac'), pc: join(out, 'pc') }
  let mac = machine(script, 'Mac', dirs.mac)
  let pc = machine(script, 'PC', dirs.pc)
  const results = []
  const own = [mac, pc]
  try {
    const [macInfo, pcInfo] = await Promise.all([mac.ready, pc.ready])
    mark('ready', { mac: macInfo.workspaceId, pc: pcInfo.workspaceId, pids: [mac.pid, pc.pid] })
    const fleet = { projects: [{ id: 'p-win', name: 'WindowsDev' }, { id: 'p-private', name: 'Private' }], panes: [
      { paneId: 'pc-a', sessionId: 'pc-a-1', projectId: 'p-win', name: 'Wes A.', role: 'Backend', title: 'installer', state: 'working' },
      { paneId: 'pc-b', sessionId: 'pc-b-1', projectId: 'p-private', name: 'Pia A.', role: null, title: 'private', state: 'idle' },
    ] }
    await pc.call('fleet', fleet)
    await mac.call('fleet', { projects: [{ id: 'p-hw', name: 'HW' }], panes: [{ paneId: 'mac-lead', sessionId: 'mac-lead-1', projectId: 'p-hw', name: 'Lena T.', role: 'Lead', title: 'PM', state: 'working' }] })

    // pair
    const t0 = Date.now()
    const { offer } = await pc.call('offer')
    const { link: macLink } = await mac.call('pair', { descriptor: pcInfo.descriptor, code: offer.display })
    const conn = await until(async () => (await mac.call('list')).links.find((l) => l.id === macLink.id)?.state === 'connected', 10_000)
    const [ma, pa] = [(await mac.call('asks')).asks, (await pc.call('asks')).asks]
    const sameWords = ma[0]?.words?.join(' ') === pa[0]?.words?.join(' ') && ma[0]?.words?.length === 6
    results.push(result('pair', { ok: sameWords && !!conn.v, ms: Date.now() - t0, seen: `six words on both: ${ma[0]?.words?.join(' ')}` }))
    mark('pair', { words: ma[0]?.words, link: macLink.id })
    const pcLink = (await pc.call('list')).links[0].id
    await pc.call('share', { link: pcLink, projects: ['p-win'] })
    await mac.call('share', { link: macLink.id, projects: ['p-hw'] })

    if (want('message')) {
      const peers = (await until(async () => { const d = (await mac.call('peers', { host: 'PC' })).dir; return d.agents.length ? d : null }, 5000)).v
      const leaked = JSON.stringify(peers ?? {}).includes('Private') || JSON.stringify(peers ?? {}).includes('pc-b')
      const s = Date.now()
      const { receipt } = await mac.call('send', { host: 'PC', paneId: 'pc-a', text: 'Rig brief: build it.', fromPane: 'mac-lead', fromName: 'Lena T.' })
      const typed = await until(async () => (await pc.call('typed')).typed.find((x) => x.text.endsWith('Rig brief: build it.')), 5000)
      results.push(result('message', { ok: receipt.state === 'typed' && !!typed.v && !leaked && typed.v.text.includes('from Lena T. on Mac'), ms: Date.now() - s, boundMs: 5000, seen: `receipt ${receipt.state}; unshared project in directory: ${leaked}` }))
      mark('message', { receipt })
    }
    if (want('reply')) {
      await pc.call('peers', { host: 'Mac' })
      const s = Date.now()
      const { receipt } = await pc.call('send', { host: 'Mac', paneId: 'mac-lead', text: 'Rig reply: built.', fromPane: 'pc-a', fromName: 'Wes A.' })
      results.push(result('reply', { ok: receipt.state === 'typed', ms: Date.now() - s, boundMs: 5000, seen: `receipt ${receipt.state}` }))
    }
    if (want('park')) {
      await pc.call('park', { on: true })
      const { receipt } = await mac.call('send', { host: 'PC', paneId: 'pc-a', text: 'Rig: parked one.', fromName: 'Lena T.' })
      await pc.call('release')
      await pc.call('park', { on: false })
      const typed = await until(async () => (await mac.call('receipt', { opId: receipt.op })).receipt?.state === 'typed', 5000)
      results.push(result('park', { ok: receipt.state === 'parked' && !!typed.v, ms: typed.ms, seen: `first ${receipt.state}, then ${typed.v ? 'typed' : 'not typed'}` }))
    }
    if (want('stale')) {
      await pc.call('restart-pane', { paneId: 'pc-a' })
      const { receipt } = await mac.call('send', { host: 'PC', paneId: 'pc-a', text: 'Rig: to the old incarnation.', fromName: 'Lena T.' })
      results.push(result('stale', { ok: receipt.state === 'stale-target', seen: `receipt ${receipt.state}` }))
      await mac.call('peers', { host: 'PC' })
    }
    if (want('unreachable')) {
      const s = Date.now()
      pc.child.kill('SIGKILL')
      await pc.exited
      const down = await until(async () => (await mac.call('list')).links[0]?.state === 'unreachable', 15_000)
      results.push(result('unreachable', { ok: !!down.v, ms: Date.now() - s, boundMs: 15_000, seen: `state ${(await mac.call('list')).links[0]?.state}` }))
      mark('unreachable', { ms: down.ms })
    }
    if (want('resync')) {
      // Queued while the PC is down; the Mac redials on its own once the PC is back (5 s first back-off).
      const { receipt } = await mac.call('send', { host: 'PC', paneId: 'pc-a', text: 'Rig: sent while you were away.', fromName: 'Lena T.' }).catch((e) => ({ receipt: { state: `error ${e.code}` } }))
      pc = machine(script, 'PC', dirs.pc)
      own.push(pc)
      await pc.ready
      await pc.call('fleet', { ...fleet, panes: fleet.panes.map((p) => (p.paneId === 'pc-a' ? { ...p, sessionId: 'pc-a-1-r' } : p)) })
      const s = Date.now()
      const back = await until(async () => (await mac.call('list')).links[0]?.state === 'connected', 30_000)
      const delivered = await until(async () => (await pc.call('typed')).typed.filter((x) => x.text.endsWith('Rig: sent while you were away.')).length === 1, 10_000)
      const typedNow = (await pc.call('typed')).typed
      results.push(result('resync', { ok: !!back.v && !!delivered.v && typedNow.length === 1, ms: Date.now() - s, boundMs: 30_000, seen: `queued as ${receipt.state}; after restart the PC typed ${typedNow.length} message(s) (old ones are not replayed)` }))
    }
    if (want('revoke')) {
      const { link } = await pc.call('revoke', { link: pcLink })
      const cleared = await until(async () => (await mac.call('list')).links[0]?.state === 'revoked', 10_000)
      results.push(result('revoke', { ok: link.state === 'revoked' && !!cleared.v, ms: cleared.ms, seen: `PC ${link.state}; Mac ${(await mac.call('list')).links[0]?.state}` }))
    }
  } catch (e) {
    results.push(result('rig', { ok: false, seen: `${e.message} | mac: ${mac.stderr().slice(0, 200)} | pc: ${pc.stderr().slice(0, 200)}` }))
  } finally {
    for (const m of own) { try { await m.call('stop') } catch { /* gone */ } try { m.child.kill() } catch { /* gone */ } }
  }
  const meta = { at: new Date().toISOString(), transport: args.transport, host: `${hostname()} (${process.platform} ${process.arch}, node ${process.version})`, scenarios: SCENARIOS }
  writeFileSync(join(out, 'report.md'), reportMarkdown({ results, meta }))
  mark('done', { results })
  process.stdout.write(`${reportMarkdown({ results, meta })}\n${out}\n`)
  process.exit(exitCode(results))
}

void main()
