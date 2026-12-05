/**
 * The authorized_keys line that lets the OTHER machine reach this Workspace's link, and nothing else (529, plan §4;
 * brief "Windows" item 1). `restrict` turns off every forwarding, the pty and ~/.ssh/rc; `command=` runs the
 * helper whatever the client asked for. The key at the end is the other machine's own public key, which the human
 * pastes himself: Workspace never reads, copies or writes an SSH key or config.
 *
 *   macOS / Linux: sshd runs the command with the user's shell (`$SHELL -c`), so the env prefix and single quotes
 *                  work; ~/.ssh/authorized_keys.
 *   Windows:       Windows OpenSSH runs it with its DefaultShell: cmd.exe unless HKLM\SOFTWARE\OpenSSH\DefaultShell
 *                  names another (PowerShell needs `& '…'`). An administrator's keys live in
 *                  %ProgramData%\ssh\administrators_authorized_keys (only Administrators and SYSTEM may hold it);
 *                  anyone else's in %USERPROFILE%\.ssh\authorized_keys. Microsoft: "OpenSSH key management" and
 *                  "OpenSSH Server configuration for Windows" (learn.microsoft.com, windows-server/administration/openssh).
 */

export interface ForcedCommandLine { shell: string; file: string; line: string }

const KEY = '<the other machine\'s ssh public key, e.g. ssh-ed25519 AAAA… you@mac>'

export function forcedCommandLines(input: { platform: NodeJS.Platform; helperPath: string; execPath: string }): ForcedCommandLine[] {
  if (input.platform === 'win32') {
    const cmd = input.helperPath.replace(/\.mjs$/i, '.cmd')
    const esc = (s: string) => s.replace(/"/g, '\\"')
    return [
      { shell: 'cmd.exe (Windows OpenSSH default)', file: '%ProgramData%\\ssh\\administrators_authorized_keys (an administrator) or %USERPROFILE%\\.ssh\\authorized_keys', line: `restrict,command="${esc(`"${cmd}"`)}" ${KEY}` },
      { shell: 'PowerShell (DefaultShell set to powershell.exe)', file: 'the same file', line: `restrict,command="${esc(`& '${cmd}'`)}" ${KEY}` },
    ]
  }
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  return [{ shell: 'your login shell', file: '~/.ssh/authorized_keys', line: `restrict,command="ELECTRON_RUN_AS_NODE=1 ${q(input.execPath).replace(/"/g, '\\"')} ${q(input.helperPath).replace(/"/g, '\\"')}" ${KEY}` }]
}
