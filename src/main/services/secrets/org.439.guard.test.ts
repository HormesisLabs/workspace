import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 439 guard: who decides on a shared key. Sharing, promoting, allowing, rotating and revoking a shared key are the
 * human's, over renderer IPC from the app's top frame only; no HTTP route reaches them, so an agent holding the API key
 * cannot approve its own ask. A future edit that wires one into routes.ts, or registers an Org channel without the
 * top-frame guard, fails here.
 */
const ROOT = resolve(__dirname, '../../../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const code = (text: string) => text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
const DIR = 'src/main/services/secrets'

describe('439 shared keys guard', () => {
  it('no agent route calls a founder-only store method', () => {
    const routes = code(read(`${DIR}/routes.ts`))
    expect(routes).toMatch(/h\.store\.askOrg\(/) // the agents' one entry: an ask, answered by the human
    expect(routes).not.toMatch(/orgAllow|orgPromote|orgSetShare|orgRotate|orgSnapshot|orgUsage|orgUndoShare|setFounderOnly|ORG_PROJECT|SECRETS_ALLOW|ORG_/)
    // s2 (the founder's go, 18 Oct): the one agent route that shares is a LEAD's, checked before the store is touched;
    // with no lead check wired (h.isLead absent) nobody may share.
    expect(routes.match(/h\.store\.agentShare\(/g)).toHaveLength(1)
    const share = routes.slice(routes.indexOf("app.post('/api/secrets/share'"), routes.indexOf('h.store.agentShare('))
    expect(share).toMatch(/agentInProject\(/)
    expect(share).toMatch(/if \(!ctx\.caller\.paneId \|\| !h\.isLead\?\.\(ctx\.caller\.paneId\)\) \{/)
    const agentShare = code(read(`${DIR}/store.ts`)).slice(code(read(`${DIR}/store.ts`)).indexOf('agentShare(input'))
    expect(agentShare.slice(0, 2500)).toMatch(/s\?\.founderOnly \|\| o\?\.founderOnly/)
    expect(code(read('src/main/services/api-server.ts'))).not.toMatch(/orgAllow|orgPromote|orgSetShare|orgRotate|'\/api\/org/)
  })

  it('every Org channel goes through the top-frame guard; every Allow entry through the one guarded answerAllow', () => {
    const host = code(read(`${DIR}/host.ts`))
    // s2: [A-Z_]+ (the s1 pattern stopped at a second underscore, so a channel like ORG_UNDO_SHARE escaped it).
    const handles = [...host.matchAll(/ipcMain\.handle\(IPC\.(ORG_[A-Z_]+),\s*([a-z]+)\(/g)].map((m) => [m[1], m[2]])
    expect(handles.map(([ch]) => ch).sort()).toEqual(['ORG_FOUNDER_ONLY', 'ORG_KEYS', 'ORG_PROMOTE', 'ORG_REVOKE', 'ORG_ROTATE', 'ORG_SHARE', 'ORG_USAGE'])
    expect(handles.every(([, wrap]) => wrap === 'guard')).toBe(true)
    // s2: every ORG_ channel is one of those or the Undo, whose one function checks the frame first.
    expect([...host.matchAll(/ipcMain\.handle\(IPC\.(ORG_[A-Z_]+)/g)].map((m) => m[1]).sort()).toEqual(['ORG_FOUNDER_ONLY', 'ORG_KEYS', 'ORG_PROMOTE', 'ORG_REVOKE', 'ORG_ROTATE', 'ORG_SHARE', 'ORG_UNDO_SHARE', 'ORG_USAGE'])
    expect(host).toMatch(/ipcMain\.handle\(IPC\.ORG_UNDO_SHARE, \(e, p[^)]*\) => undoShare\(e, /)
    expect(host).toMatch(/registerSenderCheckedToastActionPrefix\(SECRET_UNDO_SHARE_ACTION, async \(action, _toastId, e\) => \{ await undoShare\(e, /)
    expect(host.match(/orgUndoShare\(/g)).toHaveLength(1)
    const undo = host.slice(host.indexOf('async function undoShare('), host.indexOf('orgUndoShare('))
    expect(undo).toMatch(/if \(!fromMainTopFrame\(e\)\) return/)
    const guard = host.slice(host.indexOf('const guard = '), host.indexOf('const no = '))
    expect(guard).toMatch(/if \(!fromMainTopFrame\(e\)\) return refused/)
    // r2 (Hana #1): Allow has exactly two entries (the dialog's IPC and the card's toast action), both into answerAllow,
    // which checks the frame and the live request before anything changes. No other code reaches orgAllow.
    expect(host).toMatch(/ipcMain\.handle\(IPC\.SECRETS_ALLOW, \(e, p[^)]*\) => answerAllow\(e, /)
    expect(host).toMatch(/registerSenderCheckedToastActionPrefix\(SECRET_ALLOW_ACTION, async \(action, toastId, e\) => \{ await answerAllow\(e, /)
    expect(host.match(/orgAllow\(/g)).toHaveLength(1)
    const answer = host.slice(host.indexOf('async function answerAllow('), host.indexOf('orgAllow('))
    expect(answer).toMatch(/if \(!fromMainTopFrame\(e\)\) return/)
    expect(answer).toMatch(/!surfaced\.has\(requestId\)/)
    // Every secrets toast action is sender-checked; none is a plain prefix any more.
    expect(host).not.toMatch(/registerToastActionPrefix\(/)
    expect((host.match(/registerSenderCheckedToastActionPrefix\(SECRET_[A-Z]+_ACTION/g) ?? []).length).toBe(3)
    // And the dispatcher hands the IPC event to them.
    expect(code(read('src/main/services/update-notifier.ts'))).toMatch(/runToastAction\(params\.action, params\.toastId, e\)/)
  })

  it('r2 (Hana #3): secrets know their caller by the pane token only, minted per PTY and passed through to MCP servers', () => {
    const api = code(read('src/main/services/api-server.ts'))
    expect(api).toMatch(/caller: \(req\) => secretsCaller\(req as Request\)/)
    const fn = api.slice(api.indexOf('function secretsCaller('), api.indexOf('function resolveCallerContext('))
    expect(fn).toMatch(/secretsCallerOf\(/)
    expect(fn).not.toMatch(/callerSession|x-hormesis-source|resolveAgentPane|cwd/)
    const caller = code(read(`${DIR}/caller.ts`))
    expect(caller).toMatch(/sessionForPaneToken\(header\(PANE_TOKEN_HEADER\)\)/)
    expect(caller).not.toMatch(/x-hormesis-source|callerSessionId/)
    const pty = code(read('src/main/services/pty-manager.ts'))
    // r3/r4 (Hana #1 twice): the PTY env carries NO token capability, value or file path (an inherited one is deleted);
    // only agent panes mint, and only the agent CLI's launch line names the file.
    expect(pty).toMatch(/delete childEnv\[PANE_TOKEN_FILE_ENV\]\n\s*const paneToken = !isSSH && process\.platform !== 'win32' && \(opts\.kind === 'claude' \|\| opts\.kind === 'codex'\) \? mintPaneToken\(id\) : null\n/)
    expect(pty).not.toMatch(/childEnv\[PANE_TOKEN_FILE_ENV\] =/)
    expect(pty).not.toMatch(/childEnv\[[^\]]*\] = paneToken/)
    expect(pty).not.toMatch(/HORMESIS_PANE_TOKEN['"]/)
    const trigger = pty.slice(pty.indexOf('  triggerDeferredAutoCommand(id: string'), pty.indexOf('  private typeLaunch('))
    expect(trigger).toMatch(/command = withPaneTokenFile\(session, command\)\n\s*command = withAccountPrefix\(session, command\)/)
    // r3 (Hana #3): retired at the logical kill (release goes through kill), with the generation check; again at exit.
    const kill = pty.slice(pty.indexOf('  kill(id: string): void {'), pty.indexOf('  release(id: string): void {'))
    expect(kill).toMatch(/if \(session\.paneToken\) dropPaneToken\(id, session\.paneToken\)/)
    expect(pty).toMatch(/const handleExit = [^\n]*\n[^\n]*\n\s*if \(paneToken\) dropPaneToken\(id, paneToken\.token\)/)
    // r4 (Hana #2 twice): no token is ever unregistered from the redactor before quit; a retired one joins `retired`.
    expect(pty).not.toMatch(/releasePaneTokenRedaction|removeSecretForRedaction/)
    expect(code(read('src/main/services/pane-token.ts'))).not.toMatch(/releasePaneTokenRedaction|removeSecretForRedaction/)
    expect(code(read(`${DIR}/redactor.ts`))).not.toMatch(/removeSecretForRedaction/)
    expect(code(read('src/main/services/pane-token.ts'))).toMatch(/sessionByToken\.delete\(token\)\n\s*retired\.add\(token\)/)
    // r5: the zsh history hook matches the launch sentinel exactly (no parsing of the VAR=value prefixes), and every
    // agent launch line is typed with it.
    expect(read('src/main/services/shell-integration.ts')).toContain(`_hw_skip_launch() { [[ "$1" != ' true hormesis-launch; '* ]] }`)
    expect(read('src/shared/launch-sentinel.ts')).toContain("export const LAUNCH_SENTINEL = 'true hormesis-launch; '")
    expect(read('src/main/services/pty-manager.ts')).toContain('LAUNCH_LEADING_SPACE + LAUNCH_SENTINEL}${command}')
    // …and the pane title zsh's preexec shows for that line is skipped like the old prefixes were.
    expect(read('src/renderer/components/terminal/TerminalGrid.tsx')).toContain('if (trimmed.startsWith(LAUNCH_SENTINEL.trim())) return')
    expect(code(read('src/main/services/pane-route.ts'))).toMatch(/PANE_ROUTE_ENV_VARS = \[[^\]]*'HORMESIS_PANE_TOKEN_FILE'\]/)
    const mcp = code(read('mcp-server/server.ts'))
    expect(mcp).toMatch(/readFileSync\(file, 'utf8'\)/)
    expect(mcp).toMatch(/\.\.\.paneTokenHeader\(\),/)
    expect(mcp).not.toMatch(/process\.env\.HORMESIS_PANE_TOKEN\b(?!_FILE)/)
    // r3 (Hana #2): every minted token is registered with the redactor before it is returned.
    const tok = code(read('src/main/services/pane-token.ts'))
    const mint = tok.slice(tok.indexOf('export function mintPaneToken('), tok.indexOf('export function sessionForPaneToken('))
    expect(mint.indexOf('addSecretForRedaction(')).toBeGreaterThan(-1)
    expect(mint.indexOf('addSecretForRedaction(')).toBeLessThan(mint.indexOf('writeFileSync('))
  })

  it('preload: the org bridge and Allow carry no value; the value still has exactly one way in', () => {
    const preload = read('src/preload/index.ts')
    const org = preload.slice(preload.indexOf('  org: {'), preload.indexOf('\n  },', preload.indexOf('  org: {')))
    expect(org).toMatch(/ORG_KEYS/)
    expect(org).not.toMatch(/value|SECRETS_SUBMIT/)
    const secrets = preload.slice(preload.indexOf('  secrets: {'), preload.indexOf('\n  },', preload.indexOf('  secrets: {')))
    expect(secrets).toMatch(/allow: \(params: \{ requestId: string; shareAll\?: boolean \}\)/)
    expect(secrets.match(/value/g)?.length).toBe(1)
  })

  it('the Org page holds no value: no secret input, no submit; a rotation goes through the masked dialog', () => {
    const view = code(read('src/renderer/views/Org.tsx'))
    expect(view).not.toMatch(/type="password"|secrets\.submit|console\./)
    expect(view).toMatch(/window\.workspace\.org\.rotate\(/)
    const prompt = code(read('src/renderer/components/shared/SecretPrompt.tsx'))
    const allow = prompt.slice(prompt.indexOf("if (current.kind === 'allow')"), prompt.indexOf('return (\n    <div className="secret-prompt-backdrop" onClick={close}>\n      <form className="secret-prompt" role="dialog" aria-modal="true" aria-labelledby="secret-prompt-title" onClick={(e) => e.stopPropagation()} onSubmit={submit}>'))
    expect(allow).toMatch(/secrets\.allow\(/)
    expect(allow).not.toMatch(/type="password"|secrets\.submit/)
  })
})
