import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { chmodSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'fs'
import { join } from 'path'

/**
 * The boot-time installer's SCRIPT-REFRESH contract.
 *
 * installIntoClaude({ onlyInstallIfMissing: true }) deliberately leaves
 * ~/.claude/settings.json alone when both hooks already point at a working
 * node + script — that guard protects the absolute node path from being
 * downgraded to a bare `node` on a later boot.
 *
 * But the guard says nothing about hook-toast.js itself, and the two must not
 * be conflated: if a stale script survives on disk, any change to WHAT the
 * hook reports ships dead to every existing install while the log cheerfully
 * says "hooks=unchanged". That is exactly how #93's `lastMessage` — the field
 * the whole awaiting-state feature reads — would have reached nobody.
 */

// vi.hoisted: vi.mock factories are hoisted above ordinary const declarations,
// and every mock below needs these paths.
const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-claude-config-'))
  // $HOME, not just the vi.mock below: claude-config resolves
  // CLAUDE_SETTINGS at MODULE LOAD, and os.homedir() reads $HOME on POSIX
  // first. Without this the mock lost the race and installIntoClaude wrote
  // straight into the developer's real ~/.claude/settings.json — which it did,
  // replacing working hook paths with temp-dir ones (the June backup in that
  // directory shows the same accident from an earlier run).
  process.env.HOME = HOME
  return {
    HOME,
    USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-userdata-')),
  }
})
const SETTINGS = join(HOME, '.claude', 'settings.json')
const SCRIPT = join(USER_DATA, 'hook-toast.js')
/** A real file the fake hook command can point at, so existingHookWorks passes. */
const FAKE_NODE = join(USER_DATA, 'node')

vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('os')>()),
  homedir: () => HOME,
}))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA } }))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => '/tmp/hw-key' }))
vi.mock('./claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('./mcp-server-entry', () => ({
  resolveNodeCommand: () => FAKE_NODE,
  mcpServerCommand: () => ({ command: FAKE_NODE, args: [FAKE_NODE] }),
}))

import { installIntoClaude, buildHookCommand, applyWorkspaceHooks, hookKindsUnique, settingsHooksCurrent, workspaceHooksCurrent } from './claude-config'
import { _setClaudeVersionProbeForTests, parseClaudeVersion, PERMISSION_DENIED_MIN, supportsPermissionDenied } from './claude-capabilities'
import { hookToastScript, PERMISSION_HOOK_TIMEOUT_SEC, POLL_HOOK_TIMEOUT_SEC, SUBAGENT_HOOK_TIMEOUT_SEC, FRESH_HOOK_TIMEOUT_SEC } from './hook-toast-script'
import { SUBAGENT_HOOK_MATCHER } from '../../shared/subagent-guard'

/** 277: our wake poll as installed: in the background, allowed to wake Claude on exit 2. */
/** 725: the synchronous fresh-start hand-off, after a /clear. */
const FRESH_BLOCK = { matcher: 'clear', hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'fresh'), timeout: FRESH_HOOK_TIMEOUT_SEC }] }
const POLL_BLOCK = (matcher: string) => ({ matcher, hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'poll'), timeout: POLL_HOOK_TIMEOUT_SEC, async: true, asyncRewake: true }] })

/** settings.json with both hooks already wired to a node + script that EXIST —
 *  the "preserve working" case the short-circuit is built for. */
function writeWorkingSettings(): void {
  mkdirSync(join(HOME, '.claude'), { recursive: true })
  writeFileSync(FAKE_NODE, '#!/bin/sh\n')
  const entry = (kind: Parameters<typeof buildHookCommand>[2]) => [
    { matcher: '', hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, kind) }] },
  ]
  writeFileSync(
    SETTINGS,
    JSON.stringify(
      {
        hooks: {
          // 277: the idle_prompt wake poll beside the notification hook, and the Stop wake poll beside the stop hook.
          Notification: [...entry('notification'), POLL_BLOCK('idle_prompt')],
          Stop: [...entry('stop'), POLL_BLOCK('*')],
          UserPromptSubmit: entry('prompt'),
          SessionStart: [POLL_BLOCK('*'), FRESH_BLOCK],
          // PostToolUse is part of the REQUIRED set (#100), not an extra: it is
          // what retires the blocked latch when a permission prompt is
          // answered. An install without it is incomplete, not "working".
          PostToolUse: entry('tooldone'),
          PreCompact: entry('compact'),
          PostCompact: entry('compact'),
          StopFailure: entry('stopfailure'),
          // 193: approve from map. Required too: without it no prompt can be
          // answered from a card, so an install lacking it is upgraded.
          PermissionRequest: [{ matcher: '', hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'permission'), timeout: PERMISSION_HOOK_TIMEOUT_SEC }] }],
          // 366: the subagent guard on the built-in subagent tools. Required: an install without it is upgraded.
          PreToolUse: [{ matcher: SUBAGENT_HOOK_MATCHER, hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'subagent'), timeout: SUBAGENT_HOOK_TIMEOUT_SEC }] }],
        },
      },
      null,
      2,
    ),
  )
}

beforeEach(() => {
  writeWorkingSettings()
})
afterEach(() => {
  if (existsSync(SCRIPT)) rmSync(SCRIPT)
  _setClaudeVersionProbeForTests(null)
})

// Both mkdtemp roots, or every run of this suite strands two directories in
// the system temp dir forever. 65 had accumulated on the dev machine before
// anyone looked — harmless individually (they end up empty), but it is an
// unbounded leak that every developer and every CI run contributes to.
afterAll(() => {
  for (const dir of [HOME, USER_DATA]) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* already gone / not ours */
    }
  }
})

describe('installIntoClaude — hook script refresh', () => {
  it('rewrites a STALE hook-toast.js even when it preserves settings.json', async () => {
    // An install from an older build: the settings entry is fine, the script
    // on disk predates the payload change.
    writeFileSync(SCRIPT, '// old build: no lastMessage\n')

    const report = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })

    expect(report.hooks.status).toBe('unchanged') // settings untouched, as designed
    const onDisk = readFileSync(SCRIPT, 'utf8')
    expect(onDisk).toBe(hookToastScript('/tmp/hw-key', 7020))
    // The #93 payload field must actually be in the script users run.
    expect(onDisk).toContain('last_assistant_message')
    expect(onDisk).toContain('lastMessage')
  })

  it('writes the script when it is missing entirely', async () => {
    expect(existsSync(SCRIPT)).toBe(false)
    await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(readFileSync(SCRIPT, 'utf8')).toContain('last_assistant_message')
  })

  it('leaves an already-current script byte-identical (no mtime churn)', async () => {
    writeFileSync(SCRIPT, hookToastScript('/tmp/hw-key', 7020))
    const before = readFileSync(SCRIPT, 'utf8')
    await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(readFileSync(SCRIPT, 'utf8')).toBe(before)
  })

  it('still does NOT rewrite the settings entry it was told to preserve', async () => {
    const before = readFileSync(SETTINGS, 'utf8')
    await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(readFileSync(SETTINGS, 'utf8')).toBe(before)
  })

  // #100. The preserve-working short-circuit must not preserve an install that
  // is MISSING a hook we now depend on. Without PostToolUse the blocked latch
  // has nothing to clear it short of the turn ending, which is the bug — so an
  // older install has to be upgraded on the next boot, not left alone forever.
  it('UPGRADES an install that predates the PostToolUse hook', async () => {
    const entry = (kind: Parameters<typeof buildHookCommand>[2]) => [
      { matcher: '', hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, kind) }] },
    ]
    writeFileSync(
      SETTINGS,
      JSON.stringify({ hooks: { Notification: entry('notification'), Stop: entry('stop') } }, null, 2),
    )
    const report = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(report.hooks.status).not.toBe('unchanged')
    const after = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    expect(JSON.stringify(after.hooks.PostToolUse)).toContain('tooldone')
    expect(JSON.stringify(after.hooks.PreCompact)).toContain('compact')
    expect(JSON.stringify(after.hooks.PostCompact)).toContain('compact')
    // and it did not lose what was already there
    expect(JSON.stringify(after.hooks.Notification)).toContain('notification')
    expect(JSON.stringify(after.hooks.Stop)).toContain('stop')
  })

  // 193. An install from before approve-from-map gets the PermissionRequest
  // hook on its next boot, with the long timeout that bounds the card (the
  // default 10-min hook timeout would cut the founder's card short).
  it('UPGRADES an install that predates the PermissionRequest hook, with its timeout', async () => {
    const before = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    delete before.hooks.PermissionRequest
    writeFileSync(SETTINGS, JSON.stringify(before, null, 2))
    const report = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(report.hooks.status).not.toBe('unchanged')
    const after = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    const hook = after.hooks.PermissionRequest[0].hooks[0]
    expect(hook.command).toBe(buildHookCommand(FAKE_NODE, SCRIPT, 'permission'))
    expect(hook.timeout).toBe(PERMISSION_HOOK_TIMEOUT_SEC)
    expect(PERMISSION_HOOK_TIMEOUT_SEC).toBeGreaterThan((30 + 30) * 60) // both stages at their max
  })

  // 366: an install from before the subagent guard gets it on its next boot, under the Agent|Task matcher, beside a
  // PreToolUse hook of the user's own, and keeps every hook it had.
  it('UPGRADES an install that predates the subagent guard, keeping the user\'s own PreToolUse hook', async () => {
    const before = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-audit' }] }
    before.hooks.PreToolUse = [mine]
    writeFileSync(SETTINGS, JSON.stringify(before, null, 2))
    const report = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(report.hooks.status).toBe('updated')
    const after = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    expect(after.hooks.PreToolUse).toEqual([mine, { matcher: 'Agent|Task', hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'subagent'), timeout: SUBAGENT_HOOK_TIMEOUT_SEC }] }])
    expect(after.hooks.PermissionRequest).toEqual(before.hooks.PermissionRequest)
  })

  // 421 r3 (review: "a version/capability guard before PermissionDenied is merged into the user's settings"). The
  // event is written only for a Claude Code it was seen to load in; the Stop hook's transcript read covers the rest.
  const OURS = { matcher: '*', hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'denied') }] }
  const MINE = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-denial-log' }] }
  const claudeIs = (version: string | null) => _setClaudeVersionProbeForTests(async () => version)

  it('421 r3: a Claude Code known to accept it: an install that predates the PermissionDenied hook gets it, beside the user\'s own', async () => {
    claudeIs(`${PERMISSION_DENIED_MIN} (Claude Code)`)
    const before = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    before.hooks.PermissionDenied = [MINE]
    writeFileSync(SETTINGS, JSON.stringify(before, null, 2))
    const report = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(report.hooks.status).toBe('updated')
    const after = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    expect(after.hooks.PermissionDenied).toEqual([MINE, OURS])
    expect({ ...after.hooks, PermissionDenied: null }).toEqual({ ...before.hooks, PermissionDenied: null })
    // The next boot finds it there and working, and writes nothing.
    chmodSync(FAKE_NODE, 0o755)
    const settled = readFileSync(SETTINGS, 'utf8')
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
    expect(readFileSync(SETTINGS, 'utf8')).toBe(settled)
  })

  it.each([
    ['its version cannot be read', null],
    ['it prints something that is no version', 'claude: command not found'],
    ['it is older than the one the event was seen to load in', '2.1.295 (Claude Code)'],
    ['it is much older', '1.0.88 (Claude Code)'],
  ])('421 r3: when %s, PermissionDenied is NOT written: on a boot, on a forced install, and the user\'s own entry stays', async (_why, version) => {
    claudeIs(version)
    chmodSync(FAKE_NODE, 0o755)
    const untouched = readFileSync(SETTINGS, 'utf8')
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
    expect(readFileSync(SETTINGS, 'utf8')).toBe(untouched)
    await installIntoClaude({ withHooks: true })
    expect(JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks.PermissionDenied).toBeUndefined()
    const mine = JSON.parse(untouched)
    mine.hooks.PermissionDenied = [MINE]
    writeFileSync(SETTINGS, JSON.stringify(mine, null, 2))
    await installIntoClaude({ withHooks: true })
    expect(JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks.PermissionDenied).toEqual([MINE])
  })

  it('421 r3: a Claude Code KNOWN to be older loses ours on its next boot (a downgrade) and keeps the user\'s own; with the version unknown ours is left alone', async () => {
    chmodSync(FAKE_NODE, 0o755)
    const withOurs = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    withOurs.hooks.PermissionDenied = [MINE, OURS]
    writeFileSync(SETTINGS, JSON.stringify(withOurs, null, 2))
    claudeIs(null)
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
    expect(JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks.PermissionDenied).toEqual([MINE, OURS])
    claudeIs('2.1.120 (Claude Code)')
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('updated')
    const after = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    expect(after.hooks.PermissionDenied).toEqual([MINE])
    expect({ ...after.hooks, PermissionDenied: null }).toEqual({ ...withOurs.hooks, PermissionDenied: null })
    // Only ours there: the event's key goes with it.
    withOurs.hooks.PermissionDenied = [OURS]
    writeFileSync(SETTINGS, JSON.stringify(withOurs, null, 2))
    await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect('PermissionDenied' in JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks).toBe(false)
  })

  it('421 r3: the version rule fails closed, and the hook set written without a known version has no PermissionDenied', () => {
    expect(parseClaudeVersion('2.1.296 (Claude Code)')).toEqual([2, 1, 296])
    for (const bad of ['', 'Claude Code', '2.1', 'v2', '2.1.296.4', 'error: 2.1.296', undefined, null, 296]) expect(parseClaudeVersion(bad), String(bad)).toBeNull()
    for (const v of [PERMISSION_DENIED_MIN, '2.1.297', '2.2.0', '3.0.0 (Claude Code)', '2.10.1']) expect(supportsPermissionDenied(v), v).toBe(true)
    for (const v of ['2.1.295', '2.0.999', '1.9.999', '0.2.120']) expect(supportsPermissionDenied(v), v).toBe(false)
    for (const v of [null, undefined, '', 'latest', 'claude: command not found']) expect(supportsPermissionDenied(v), String(v)).toBeNull()
    expect('PermissionDenied' in applyWorkspaceHooks({}, FAKE_NODE, SCRIPT)).toBe(false)
    expect('PermissionDenied' in applyWorkspaceHooks({}, FAKE_NODE, SCRIPT, { permissionDenied: null })).toBe(false)
    expect('PermissionDenied' in applyWorkspaceHooks({}, FAKE_NODE, SCRIPT, { permissionDenied: false })).toBe(false)
    expect(applyWorkspaceHooks({}, FAKE_NODE, SCRIPT, { permissionDenied: true }).PermissionDenied).toEqual([OURS])
  })

  // 277: agent messages that are never typed need the turn-start hook and the wake polls; an older install is upgraded
  // on its next boot, keeps every hook it had, and gains them with the async + asyncRewake flags.
  it('UPGRADES an install that predates 277 (turn start + wake polls), keeping two of ours under Stop and Notification', async () => {
    const before = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    delete before.hooks.UserPromptSubmit
    delete before.hooks.SessionStart
    before.hooks.Stop = before.hooks.Stop.slice(0, 1)
    before.hooks.Notification = before.hooks.Notification.slice(0, 1)
    before.hooks.Stop.push({ matcher: '', hooks: [{ type: 'command', command: '/usr/bin/true # the user\'s own' }] })
    writeFileSync(SETTINGS, JSON.stringify(before, null, 2))
    const report = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(report.hooks.status).not.toBe('unchanged')
    const after = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    const cmds = (event: string) => (after.hooks[event] as Array<{ matcher: string; hooks: Array<Record<string, unknown>> }>).flatMap((b) => b.hooks.map((h) => ({ matcher: b.matcher, ...h })))
    expect(cmds('Stop')).toEqual([
      { matcher: '', type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'stop') },
      { matcher: '', type: 'command', command: '/usr/bin/true # the user\'s own' },
      { matcher: '*', type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'poll'), timeout: POLL_HOOK_TIMEOUT_SEC, async: true, asyncRewake: true },
    ])
    expect(cmds('Notification')).toEqual([
      { matcher: '', type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'notification') },
      { matcher: 'idle_prompt', type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'poll'), timeout: POLL_HOOK_TIMEOUT_SEC, async: true, asyncRewake: true },
    ])
    expect(cmds('SessionStart')).toEqual([{ matcher: '*', type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'poll'), timeout: POLL_HOOK_TIMEOUT_SEC, async: true, asyncRewake: true },
      { matcher: 'clear', type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'fresh'), timeout: FRESH_HOOK_TIMEOUT_SEC }])
    expect(cmds('UserPromptSubmit')).toEqual([{ matcher: '*', type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'prompt') }])
    // A second boot finds it working and leaves it alone; a forced reinstall writes the same hooks (no duplicates).
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
    await installIntoClaude({ withHooks: true })
    expect(JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks).toEqual(after.hooks)
  })

  // 320: Claude kills an async hook at its timeout, 600 s when none is set (measured on 2.1.289), so release265's wake
  // polls died 10 min after each turn and idle agents could not be woken. Such an install is upgraded on its next boot.
  it('UPGRADES an install whose wake polls have no timeout (release265): every poll gains POLL_HOOK_TIMEOUT_SEC, nothing else moves', async () => {
    // The boot's preserve-working short-circuit is live only when the recorded node is executable (existingHookWorks);
    // the shared fixture's is not, so every other case here re-applies. Here it must be live: that is the path that kept
    // release265's polls without a timeout.
    chmodSync(FAKE_NODE, 0o755)
    const untouched = readFileSync(SETTINGS, 'utf8')
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
    expect(readFileSync(SETTINGS, 'utf8')).toBe(untouched)
    const before = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    for (const event of ['Stop', 'SessionStart', 'Notification']) {
      for (const block of before.hooks[event]) for (const h of block.hooks) if (String(h.command).includes("'poll'") || / poll # /.test(String(h.command))) delete h.timeout
    }
    writeFileSync(SETTINGS, JSON.stringify(before, null, 2))
    const pollTimeouts = (hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>) => ['Stop', 'SessionStart', 'Notification']
      .flatMap((e) => hooks[e].flatMap((b) => b.hooks.filter((h) => / poll # /.test(String(h.command))).map((h) => h.timeout)))
    expect(pollTimeouts(before.hooks)).toEqual([undefined, undefined, undefined])
    const report = await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })
    expect(report.hooks.status).not.toBe('unchanged')
    const after = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    expect(pollTimeouts(after.hooks)).toEqual([POLL_HOOK_TIMEOUT_SEC, POLL_HOOK_TIMEOUT_SEC, POLL_HOOK_TIMEOUT_SEC])
    expect(POLL_HOOK_TIMEOUT_SEC).toBeGreaterThan(600) // past Claude's default …
    expect(POLL_HOOK_TIMEOUT_SEC * 1000).toBeLessThan(2 ** 31 - 1) // … and inside a JS timer's range (a larger one fires at once)
    for (const event of ['Stop', 'SessionStart', 'Notification']) {
      for (const block of after.hooks[event]) for (const h of block.hooks) if (/ poll # /.test(String(h.command))) delete h.timeout
    }
    expect(after.hooks).toEqual(before.hooks) // only the timeouts changed
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
  })
})

// J4 (port of an earlier contributor’s dddadf66d): a second copy of one of our hooks. Another build of Workspace (or a hand edit) can
// leave two `poll` or two `permission` hooks in one event. The installer rewrote both in place, left identical twins
// and reported "unchanged" for ever: two wake polls per turn end, session start and idle prompt, two permission requests
// per prompt. Measured on 75878475c: status=unchanged, 2 polls under Stop, 2 PermissionRequest blocks.
describe('installIntoClaude — a second copy of one of our hooks (J4)', () => {
  const kindsOf = (blocks: unknown): string[] => (blocks as Array<{ hooks: Array<Record<string, unknown>> }>).flatMap((b) => b.hooks).map((h) => {
    const m = / (\w+) # hormesis-workspace-toast$/.exec(String(h.command))
    return m ? m[1] : 'user'
  })
  const permissionBlock = { matcher: '', hooks: [{ type: 'command', command: buildHookCommand(FAKE_NODE, SCRIPT, 'permission'), timeout: PERMISSION_HOOK_TIMEOUT_SEC }] }
  const mine = { type: 'command', command: 'echo mine' }
  const withTwins = (): Record<string, unknown[]> => {
    const json = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    json.hooks.Stop.push(POLL_BLOCK('*'))
    // The copy shares its block with the user's own hook, under the user's own matcher.
    json.hooks.SessionStart.push({ matcher: 'startup', hooks: [POLL_BLOCK('*').hooks[0], mine] })
    json.hooks.Notification.push(POLL_BLOCK('idle_prompt'))
    json.hooks.PermissionRequest.push(permissionBlock)
    writeFileSync(SETTINGS, JSON.stringify(json, null, 2))
    return json.hooks
  }

  it('the boot-time "already current" path: twins are not current, the install is rewritten to one of each', async () => {
    chmodSync(FAKE_NODE, 0o755)
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
    const before = withTwins()
    expect(kindsOf(before.Stop)).toEqual(['stop', 'poll', 'poll'])
    expect(hookKindsUnique(before)).toBe(false)
    expect(workspaceHooksCurrent(before, null)).toBe(false)
    expect(settingsHooksCurrent(SETTINGS)).toBe(false)

    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('updated')
    const hooks = JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks
    expect(hookKindsUnique(hooks)).toBe(true)
    expect(kindsOf(hooks.Stop)).toEqual(['stop', 'poll'])
    expect(hooks.Stop).toHaveLength(2) // the block that held only the copy went with it
    expect(kindsOf(hooks.Notification)).toEqual(['notification', 'poll'])
    expect(hooks.PermissionRequest).toEqual([permissionBlock])
    // A block that also holds the user's own hook stays, with that hook alone, under the user's matcher.
    expect(kindsOf(hooks.SessionStart)).toEqual(['poll', 'fresh', 'user'])
    expect(hooks.SessionStart[2]).toEqual({ matcher: 'startup', hooks: [mine] })
    // Our own matchers are untouched: the fresh-start hook on `clear`, the idle poll on `idle_prompt`.
    expect(hooks.SessionStart[1]).toEqual(FRESH_BLOCK)
    expect(hooks.Notification[1]).toEqual(POLL_BLOCK('idle_prompt'))
    expect(settingsHooksCurrent(SETTINGS)).toBe(true)
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
  })

  it('a real rewrite (not "only if missing") drops the copies too, and keeps every hook that is not ours', async () => {
    chmodSync(FAKE_NODE, 0o755)
    const before = withTwins()
    before.Stop.push({ matcher: '*', hooks: [mine, mine] }) // the user's own duplicates are the user's business
    writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(readFileSync(SETTINGS, 'utf8')), hooks: before }, null, 2))
    expect((await installIntoClaude({ withHooks: true })).hooks.status).toBe('updated')
    const hooks = JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks
    expect(kindsOf(hooks.Stop)).toEqual(['stop', 'poll', 'user', 'user'])
    expect(kindsOf(hooks.PermissionRequest)).toEqual(['permission'])
    expect(hookKindsUnique(hooks)).toBe(true)
  })

  // J4 r2 (Codex review r1, required 2): each of ours belongs under ITS matcher. r1 kept the first copy wherever it
  // was: with a copy of the fresh-start hook under the user's `resume` block ahead of ours, it kept that one, dropped
  // the one under `clear`, and called the install current. A /clear then had no hook to hand the pending work over.
  const freshHook = FRESH_BLOCK.hooks[0]
  const pollHook = POLL_BLOCK('*').hooks[0]
  const setHooks = (edit: (hooks: Record<string, unknown[]>) => void): Record<string, unknown[]> => {
    const json = JSON.parse(readFileSync(SETTINGS, 'utf8'))
    edit(json.hooks)
    writeFileSync(SETTINGS, JSON.stringify(json, null, 2))
    return json.hooks
  }
  const readHooks = (): Record<string, Array<Record<string, unknown>>> => JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks

  it.each([
    ['only if missing (the boot-time check)', { withHooks: true, onlyInstallIfMissing: true }],
    ['a real rewrite (a repair)', { withHooks: true }],
  ] as const)('a copy under the wrong matcher AHEAD of ours: ours stays under its matcher, %s', async (_name, opts) => {
    chmodSync(FAKE_NODE, 0o755)
    const before = setHooks((h) => { h.SessionStart = [{ matcher: 'resume', hooks: [freshHook, mine] }, ...h.SessionStart] })
    expect(workspaceHooksCurrent(before, null)).toBe(false)
    expect(settingsHooksCurrent(SETTINGS)).toBe(false)
    expect((await installIntoClaude(opts)).hooks.status).toBe('updated')
    const hooks = readHooks()
    expect(hooks.SessionStart).toEqual([{ matcher: 'resume', hooks: [mine] }, POLL_BLOCK('*'), FRESH_BLOCK])
    expect(settingsHooksCurrent(SETTINGS)).toBe(true)
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
  })

  it.each([
    ['only if missing (the boot-time check)', { withHooks: true, onlyInstallIfMissing: true }],
    ['a real rewrite (a repair)', { withHooks: true }],
  ] as const)('a SINGLE copy under the wrong matcher is not current and is moved to its own, %s', async (_name, opts) => {
    chmodSync(FAKE_NODE, 0o755)
    const before = setHooks((h) => {
      // The fresh-start hook only under the user's `resume` block; the idle poll only under `*`; a session poll under `startup`.
      h.SessionStart = [{ matcher: 'startup', hooks: [mine, pollHook] }, { matcher: 'resume', hooks: [freshHook, mine] }]
      h.Notification = [h.Notification[0], POLL_BLOCK('*')]
    })
    expect(hookKindsUnique(before)).toBe(true) // one of each: r1's check saw nothing wrong
    expect(workspaceHooksCurrent(before, null)).toBe(false)
    expect(settingsHooksCurrent(SETTINGS)).toBe(false)
    expect((await installIntoClaude(opts)).hooks.status).toBe('updated')
    const hooks = readHooks()
    expect(hooks.SessionStart).toEqual([{ matcher: 'startup', hooks: [mine] }, { matcher: 'resume', hooks: [mine] }, POLL_BLOCK('*'), FRESH_BLOCK])
    expect(hooks.Notification).toEqual([before.Notification[0], POLL_BLOCK('idle_prompt')])
    expect(settingsHooksCurrent(SETTINGS)).toBe(true)
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged')
  })

  it('a block with no matcher, an empty one or `*` all mean "every": ours is kept in place there, nothing is rewritten', async () => {
    chmodSync(FAKE_NODE, 0o755)
    expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status).toBe('unchanged') // writes the script
    for (const matcher of [undefined, '', '*']) {
      const before = setHooks((h) => { h.Stop = [h.Stop[0], { ...(matcher === undefined ? {} : { matcher }), hooks: [pollHook] }] })
      expect(workspaceHooksCurrent(before, null), String(matcher)).toBe(true)
      expect((await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true })).hooks.status, String(matcher)).toBe('unchanged')
    }
  })

  it("hookKindsUnique: one of each kind per event; other people's hooks and odd values do not count", () => {
    const hooks = JSON.parse(readFileSync(SETTINGS, 'utf8')).hooks as Record<string, unknown[]>
    expect(hookKindsUnique(hooks)).toBe(true)
    expect(hookKindsUnique({ ...hooks, Stop: [...hooks.Stop, POLL_BLOCK('*')] })).toBe(false)
    expect(hookKindsUnique({ Stop: [{ matcher: '*', hooks: [mine, mine] }], Other: 'not a list' })).toBe(true)
  })
})
