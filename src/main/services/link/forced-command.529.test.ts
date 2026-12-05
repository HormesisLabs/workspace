import { describe, expect, it } from 'vitest'
import { forcedCommandLines } from './forced-command'
import { hostKeyAlgorithmsFor, sshArgs } from './dial'
import { parseHostKeyLines } from './host-keys'

describe('529 the forced command and the ssh dial', () => {
  it('macOS: restrict + the app as Node on the shipped helper, paths with spaces quoted for the login shell', () => {
    const [l] = forcedCommandLines({ platform: 'darwin', execPath: '/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace', helperPath: '/Applications/Hormesis Workspace.app/Contents/Resources/link/hormesis-link.mjs' })
    expect(l.file).toBe('~/.ssh/authorized_keys')
    expect(l.line).toMatch(/^restrict,command="ELECTRON_RUN_AS_NODE=1 '\/Applications\/Hormesis Workspace\.app\/Contents\/MacOS\/Hormesis Workspace' '\/Applications\/Hormesis Workspace\.app\/Contents\/Resources\/link\/hormesis-link\.mjs'" </)
  })

  it('Windows: the .cmd wrapper for cmd.exe, `& \'…\'` for PowerShell, the administrators file named', () => {
    const lines = forcedCommandLines({ platform: 'win32', execPath: 'C:\\P\\Hormesis Workspace\\Hormesis Workspace.exe', helperPath: 'C:\\P\\Hormesis Workspace\\resources\\link\\hormesis-link.mjs' })
    expect(lines).toHaveLength(2)
    expect(lines[0].line).toBe('restrict,command="\\"C:\\P\\Hormesis Workspace\\resources\\link\\hormesis-link.cmd\\"" <the other machine\'s ssh public key, e.g. ssh-ed25519 AAAA… you@mac>')
    expect(lines[1].line).toContain('command="& \'C:\\P\\Hormesis Workspace\\resources\\link\\hormesis-link.cmd\'"')
    expect(lines[0].file).toContain('administrators_authorized_keys')
  })

  it('ssh: no agent or X11 forwarding, batch mode, our own known_hosts under a fixed alias, the pinned key\'s algorithm, no option injection', () => {
    const a = sshArgs({ target: 'alexis@pc.tail', knownHosts: '/k/link-1', emptyKnownHosts: '/k/empty', pairing: false, pinnedHostKey: 'ssh-ed25519 AAAA' })
    for (const want of ['-T', '-a', '-x', 'BatchMode=yes', 'StrictHostKeyChecking=yes', 'UserKnownHostsFile=/k/link-1', 'GlobalKnownHostsFile=/k/empty', 'HostKeyAlias=hormesis-link-peer', 'HostKeyAlgorithms=ssh-ed25519', 'ForwardAgent=no', 'ClearAllForwardings=yes', 'ControlMaster=no', 'ControlPath=none']) expect(a).toContain(want)
    expect(a.slice(-3)).toEqual(['--', 'alexis@pc.tail', 'hormesis-link'])
    expect(sshArgs({ target: 'pc', knownHosts: 'k', emptyKnownHosts: 'e', pairing: true })).toContain('StrictHostKeyChecking=accept-new')
    expect(() => sshArgs({ target: '-oProxyCommand=evil', knownHosts: 'k', emptyKnownHosts: 'e', pairing: true })).toThrow()
    expect(() => sshArgs({ target: 'a b', knownHosts: 'k', emptyKnownHosts: 'e', pairing: true })).toThrow()
    expect(hostKeyAlgorithmsFor('ssh-rsa AAAA')).toBe('rsa-sha2-512,rsa-sha2-256,ssh-rsa')
  })

  it('host keys parse from .pub files and from ssh-keyscan alike; comments and junk are skipped', () => {
    expect(parseHostKeyLines('ssh-ed25519 AAAAC3Nz root@mac\n# c\n127.0.0.1 ecdsa-sha2-nistp256 AAAAE2Vj\r\nnonsense\n')).toEqual(['ssh-ed25519 AAAAC3Nz', 'ecdsa-sha2-nistp256 AAAAE2Vj'])
  })
})
