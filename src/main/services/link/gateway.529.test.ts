import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'fs'
import { createServer, type Socket } from 'net'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { trackTempDir } from '../../test-support/temp-dirs'
import { gatewayAddress, LinkGateway, type GatewayConnection } from './gateway'
import { dialLocal } from './dial'

const HELPER = resolve('resources/link/hormesis-link.mjs')
const posix = process.platform !== 'win32'

function userData(): string {
  return trackTempDir(mkdtempSync(join(tmpdir(), 'hw-link-gw-')))
}

const gateways: LinkGateway[] = []
afterEach(async () => { for (const g of gateways.splice(0)) await g.stop() })

async function startGateway(ud: string, onConnection: (c: GatewayConnection) => void, refused: string[] = []) {
  const g = new LinkGateway({ userData: ud, workspaceId: 'ws-test', tmpdir: tmpdir(), onConnection, onRefused: (w) => refused.push(w) })
  gateways.push(g)
  await g.start()
  return g
}

function runHelper(args: string[], env: NodeJS.ProcessEnv = {}, input?: Buffer) {
  const child = spawn(process.execPath, [HELPER, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } })
  let out = Buffer.alloc(0)
  child.stdout.on('data', (d: Buffer) => { out = Buffer.concat([out, d]) })
  if (input) child.stdin.write(input)
  const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)))
  return { child, out: () => out, exited }
}

describe('529 gateway address: one interface, two transports', () => {
  it('Windows: a named pipe named for the workspace, with a random suffix', () => {
    const a = gatewayAddress({ platform: 'win32', userData: 'C:\\Users\\x\\AppData\\Roaming\\hormesis-workspace', workspaceId: 'ws-abc', tmpdir: 'C:\\T', random: '0123456789ab' })
    expect(a).toBe('\\\\.\\pipe\\hormesis-link-ws-abc-0123456789ab')
    const b = gatewayAddress({ platform: 'win32', userData: 'C:\\U', workspaceId: 'ws-abc', tmpdir: 'C:\\T' })
    expect(b).not.toBe(gatewayAddress({ platform: 'win32', userData: 'C:\\U', workspaceId: 'ws-abc', tmpdir: 'C:\\T' }))
  })

  it('macOS / Linux: the socket in userData, or a short private folder when that path is too long for sun_path', () => {
    expect(gatewayAddress({ platform: 'darwin', userData: '/u/x/hw', workspaceId: 'ws', tmpdir: '/t' })).toBe('/u/x/hw/link/run/gw.sock')
    const long = gatewayAddress({ platform: 'darwin', userData: `/u/${'x'.repeat(120)}`, workspaceId: 'ws', tmpdir: '/t' })
    expect(long).toMatch(/^\/t\/hwl-[0-9a-f]{10}\/gw\.sock$/)
  })
})

describe.skipIf(!posix)('529 gateway + hormesis-link helper (real socket, real helper)', () => {
  it('the socket is 0600 in a 0700 folder; the descriptor is 0600', async () => {
    const ud = userData()
    const g = await startGateway(ud, () => {})
    expect(statSync(g.address).mode & 0o777).toBe(0o600)
    expect(statSync(join(g.address, '..')).mode & 0o777).toBe(0o700)
    expect(statSync(g.descriptorPath).mode & 0o777).toBe(0o600)
  })

  it('carries bytes both ways unchanged once both ends proved the token (CR/LF included)', async () => {
    const ud = userData()
    const got: GatewayConnection[] = []
    const g = await startGateway(ud, (c) => { got.push(c); c.socket.on('data', (d: Buffer) => c.socket.write(Buffer.concat([Buffer.from('echo:'), d]))) })
    const t = dialLocal({ descriptor: g.descriptorPath, helper: HELPER })
    let back = Buffer.alloc(0)
    t.stream.on('data', (d: Buffer) => { back = Buffer.concat([back, d]) })
    t.stream.write(Buffer.from('{"k":"x"}\r\nline2\n'))
    await expect.poll(() => back.toString('utf8'), { timeout: 5000 }).toContain('line2')
    expect(back.toString('utf8').startsWith('echo:')).toBe(true)
    expect(Buffer.concat(got.map((c) => c.head)).toString() + back.toString().replace(/echo:/g, '')).toContain('{"k":"x"}\r\nline2\n')
    expect(got[0].via).toBe('local')
    t.close()
  })

  it('says `via: ssh` only when sshd started it', async () => {
    const ud = userData()
    const got: GatewayConnection[] = []
    const g = await startGateway(ud, (c) => { got.push(c); c.socket.end() })
    const h = runHelper(['--descriptor', g.descriptorPath], { ELECTRON_RUN_AS_NODE: '1', SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' })
    await h.exited
    expect(got[0]?.via).toBe('ssh')
  })

  it('a descriptor with the wrong token is refused by the gateway; the helper prints one err frame', async () => {
    const ud = userData()
    const refused: string[] = []
    const got: GatewayConnection[] = []
    const g = await startGateway(ud, (c) => got.push(c), refused)
    const d = JSON.parse(readFileSync(g.descriptorPath, 'utf8'))
    const forged = join(ud, 'forged.json')
    writeFileSync(forged, JSON.stringify({ ...d, token: Buffer.alloc(32, 7).toString('base64url') }))
    const h = runHelper(['--descriptor', forged])
    const code = await h.exited
    expect(got).toHaveLength(0)
    expect(refused).toContain('bad-proof')
    expect(code).not.toBe(0)
    expect(JSON.parse(h.out().toString().trim())).toMatchObject({ k: 'err', code: expect.stringMatching(/gateway-refused|not-running/) })
  })

  it('a client without the token learns only the nonce and is dropped', async () => {
    const ud = userData()
    const refused: string[] = []
    const g = await startGateway(ud, () => { throw new Error('must not connect') }, refused)
    const { createConnection } = await import('net')
    const c: Socket = createConnection(g.address)
    let seen = ''
    c.on('data', (d) => { seen += d.toString() })
    c.write(`{"gw":1,"mac":"${'A'.repeat(43)}","cnonce":"bbbbbbbbbbbbbbbbbbbb","via":"local"}\n{"k":"hello"}\n`)
    await new Promise((r) => c.on('close', r))
    expect(seen.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(seen)).toMatchObject({ gw: 1, nonce: expect.any(String) })
    expect(refused).toEqual(['bad-proof'])
  })

  it('a squatter at the gateway address that does not know the token gets no link bytes from the helper', async () => {
    const ud = userData()
    const g = await startGateway(ud, () => {})
    const d = JSON.parse(readFileSync(g.descriptorPath, 'utf8'))
    await g.stop()
    gateways.length = 0
    const received: string[] = []
    const squat = createServer((s) => {
      s.write('{"gw":1,"nonce":"squatter-nonce-0123"}\n')
      s.on('data', (x) => {
        received.push(x.toString())
        s.write('{"gw":1,"ok":true,"mac":"bm90LXRoZS1tYWM"}\n')
      })
    })
    await new Promise<void>((r) => squat.listen(d.address, () => r()))
    const forged = join(ud, 'descriptor.json')
    writeFileSync(forged, JSON.stringify(d))
    const h = runHelper(['--descriptor', forged], {}, Buffer.from('{"k":"hello","secret":"link bytes"}\n'))
    const code = await h.exited
    squat.close()
    expect(code).toBe(5)
    expect(received.join('')).not.toContain('link bytes')
  })

  it('no Workspace running: the helper prints `not-running` and exits 3', async () => {
    const ud = userData()
    const h = runHelper(['--userdata', ud])
    expect(await h.exited).toBe(3)
    expect(JSON.parse(h.out().toString().trim())).toMatchObject({ k: 'err', code: 'not-running' })
  })

  it('a second gateway refuses to take a socket another live one answers on', async () => {
    const ud = userData()
    await startGateway(ud, () => {})
    const second = new LinkGateway({ userData: ud, workspaceId: 'ws-test', tmpdir: tmpdir(), onConnection: () => {} })
    await expect(second.start()).rejects.toThrow(/already answers/)
  })
})
