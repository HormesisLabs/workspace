#!/usr/bin/env node
// hormesis-link — the forced command of a Workspace link (529). Shipped in the app; Node >= 20, one file, no imports
// beyond Node's own. sshd runs it for the linked machine's key (authorized_keys `command=`), whatever command the
// client asked for. It connects to THIS machine's running Workspace (its link gateway: a unix socket, or a named
// pipe on Windows), proves both ends know the gateway token from the user-only descriptor file, then copies bytes
// both ways unchanged. It never parses link frames, never writes a file and never prints anything but the gateway's
// bytes on stdout (or one `err` frame when there is no Workspace to reach).
//
//   hormesis-link [--userdata <dir>] [--descriptor <file>]
//
// macOS / Linux:  ELECTRON_RUN_AS_NODE=1 "<app binary>" "<resources>/link/hormesis-link.mjs"
// Windows:        "<resources>\link\hormesis-link.cmd" (sets ELECTRON_RUN_AS_NODE and runs this file)

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

const GATEWAY_TIMEOUT_MS = 5000
const MAX_GATEWAY_LINE = 1024

function arg(name) {
  const i = process.argv.indexOf(name)
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null
}

/** The app's userData (src/main/index.ts sets `<appData>/hormesis-workspace`). */
function defaultUserData() {
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'hormesis-workspace')
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'hormesis-workspace')
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'hormesis-workspace')
}

/** One link `err` frame, the same shape the app's own frames have, then exit. */
let failed = false
function fail(code, exitCode) {
  if (failed) return
  failed = true
  process.stdout.write(`${JSON.stringify({ k: 'err', seq: 1, at: Date.now(), code })}\n`, () => process.exit(exitCode))
}

const mac = (token, label, ...parts) => {
  const h = createHmac('sha256', Buffer.from(token, 'base64url')).update(label).update('\0')
  for (const p of parts) h.update(p)
  return h.digest('base64url')
}

function same(a, b) {
  const x = Buffer.from(String(a), 'base64url'), y = Buffer.from(String(b), 'base64url')
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y)
}

let descriptor
try {
  const file = arg('--descriptor') || join(arg('--userdata') || defaultUserData(), 'link', 'gateway.json')
  descriptor = JSON.parse(readFileSync(file, 'utf8'))
  if (descriptor?.v !== 1 || typeof descriptor.address !== 'string' || typeof descriptor.token !== 'string') throw new Error('bad descriptor')
} catch {
  fail('not-running', 3)
}

if (descriptor) {
  // Over SSH sshd sets SSH_CONNECTION; anything else is a local dial (the rig). The gateway binds this into pairing.
  const via = process.env.SSH_CONNECTION || process.env.SSH_CLIENT ? 'ssh' : 'local'
  const sock = connect(descriptor.address)
  let phase = 'hello'
  let held = Buffer.alloc(0)
  let nonce = ''
  const cnonce = randomBytes(18).toString('base64url')
  const timer = setTimeout(() => { sock.destroy(); fail('gateway-timeout', 4) }, GATEWAY_TIMEOUT_MS)

  sock.on('error', () => { clearTimeout(timer); if (phase === 'hello') fail('not-running', 3); else if (phase !== 'open') fail('gateway-refused', 5); else process.exit(0) })
  // The gateway hangs up on a proof it does not accept.
  sock.on('close', () => { if (phase !== 'open') { clearTimeout(timer); fail(phase === 'hello' ? 'not-running' : 'gateway-refused', phase === 'hello' ? 3 : 5) } })

  const onData = (chunk) => {
    held = Buffer.concat([held, chunk])
    if (held.length > MAX_GATEWAY_LINE * 2) { sock.destroy(); fail('gateway-refused', 5); return }
    for (;;) {
      const nl = held.indexOf(0x0a)
      if (nl < 0) return
      const line = held.subarray(0, nl).toString('utf8')
      held = held.subarray(nl + 1)
      let msg
      try { msg = JSON.parse(line) } catch { sock.destroy(); fail('gateway-refused', 5); return }
      if (phase === 'hello') {
        if (msg?.gw !== 1 || typeof msg.nonce !== 'string') { sock.destroy(); fail('gateway-refused', 5); return }
        nonce = msg.nonce
        sock.write(`${JSON.stringify({ gw: 1, mac: mac(descriptor.token, 'helper', nonce), cnonce, via })}\n`)
        phase = 'proof'
      } else if (phase === 'proof') {
        // The gateway proves it knows the token too, so a pipe or socket squatted in its place gets nothing.
        if (msg?.gw !== 1 || msg.ok !== true || !same(msg.mac, mac(descriptor.token, 'gateway', nonce, cnonce))) { sock.destroy(); fail('gateway-refused', 5); return }
        clearTimeout(timer)
        phase = 'open'
        sock.off('data', onData)
        if (held.length) process.stdout.write(held)
        held = Buffer.alloc(0)
        sock.pipe(process.stdout)
        process.stdin.pipe(sock)
        process.stdin.on('end', () => sock.end())
        sock.on('end', () => process.exit(0))
        sock.on('close', () => process.exit(0))
        return
      }
    }
  }
  sock.on('data', onData)
}
