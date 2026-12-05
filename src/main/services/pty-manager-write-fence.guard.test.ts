import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

/**
 * 672b r8: the ENFORCEMENT is at runtime now (`pty-write.ts`: no write without a live fence token or a named exemption;
 * `pty-manager-write-runtime.672b.test.ts` replays the attacks this scan missed). This file stays as a LINT AID, with a
 * known blind spot: it cannot follow calls, so a write moved into a synchronous helper, a microtask, a `.then` callback,
 * an alias or a computed member, or a fence taken after the await, passes the await scan below (review R7, the agent).
 * The call-site rules at the end need no flow analysis and do hold: nothing outside pty-write.ts touches `pty.write`,
 * nothing in the main process calls the funnel `ptyManager.write`, and only the two human-key sources call `humanKeys`.
 *
 * 672b r6/r7 (PM, after reviews R4 #2, R5, R6 / 715 R3): every PTY write that follows an `await` in its function goes
 * through ONE fence (`PtyManager.writeFence`, taken before that function's first await), so no path can skip the
 * recheck that the session is the same and nothing else was written meanwhile. Each review round found one more
 * await-then-write path (the cover, "Send my draft first", the Trust click); this guard ends that by scanning the code:
 *
 * In every main-process source file, a call that writes to a PTY (`this.write(`, `ptyManager.write(`, `writeToPty(`,
 * `….pty.write(`) is a violation when, in the SAME function, an `await` comes before it, or the call sits in a loop that
 * awaits. Writing through `fence.write(…)` / `fence.asHuman(…)` is the way. The only exceptions are named below, each
 * with its reason. A nested function (a timer callback, a port) is its own function.
 */
const MAIN = join(__dirname, '..')
const WRITE = /^(?:this\.write|ptyManager\.write|writeToPty|[\w.]*\.pty\.write)$/
/** `this.write` is the PTY funnel only inside PtyManager; elsewhere it is some other class's own write (a store's file). */
const writes = (callee: string, rel: string): boolean => WRITE.test(callee) && (callee !== 'this.write' || rel === 'services/pty-manager.ts')

/** file:function → why it may write after an await without the fence. */
const ALLOWED: Record<string, string> = {
  'services/pty-manager.ts:writeFence': 'the fence itself',
  'services/pty-manager.ts:tick': 'watchAgentLaunch\'s tick: a relaunch line into the SHELL after a proven exit (shell owns the terminal), only with no human key since the launch (437/445)',
  'services/pty-manager.ts:codexRelaunch': 'a Codex relaunch line into the SHELL: re-checks humanKeyed() and a fresh shell-foreground census after its awaits (445)',
}

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== '__fixtures__' && name !== 'node_modules') out.push(...sources(p)); continue }
    if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') && !name.includes('.testutil.')) out.push(p)
  }
  return out
}

const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)
  || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)
const isLoop = (n: ts.Node): boolean => ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)

function nameOf(fn: ts.Node): string {
  for (let n: ts.Node | undefined = fn; n; n = n.parent) {
    if ((ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name) return n.name.getText()
    if (ts.isPropertyAssignment(n) || ts.isPropertyDeclaration(n) || ts.isVariableDeclaration(n)) return n.name.getText()
  }
  return '<anonymous>'
}

/** Awaits that belong to `fn` itself (not to a nested function). */
function ownAwaits(fn: ts.Node): ts.AwaitExpression[] {
  const found: ts.AwaitExpression[] = []
  const walk = (n: ts.Node): void => {
    if (n !== fn && isFn(n)) return
    if (ts.isAwaitExpression(n) || (ts.isForOfStatement(n) && n.awaitModifier)) found.push(n as ts.AwaitExpression)
    ts.forEachChild(n, walk)
  }
  walk(fn)
  return found
}

function violations(): string[] {
  const out: string[] = []
  for (const file of sources(MAIN)) {
    const text = readFileSync(file, 'utf8')
    if (!/\.write\(|writeToPty\(/.test(text)) continue
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true)
    const rel = relative(MAIN, file).split('\\').join('/')
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && writes(n.expression.getText(sf), rel)) {
        let fn: ts.Node | undefined = n.parent
        while (fn && !isFn(fn)) fn = fn.parent
        if (fn) {
          const awaits = ownAwaits(fn)
          const before = awaits.some((a) => a.getStart(sf) < n.getStart(sf))
          let inAwaitingLoop = false
          for (let p: ts.Node | undefined = n.parent; p && p !== fn; p = p.parent) {
            if (isLoop(p) && awaits.some((a) => a.getStart(sf) >= p!.getStart(sf) && a.getEnd() <= p!.getEnd())) { inAwaitingLoop = true; break }
          }
          const key = `${rel}:${nameOf(fn)}`
          if ((before || inAwaitingLoop) && !(key in ALLOWED)) {
            const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf))
            out.push(`${rel}:${line + 1} ${nameOf(fn)}: ${n.getText(sf).slice(0, 60)}`)
          }
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return out
}

describe('672b r7 guard: no PTY write after an await goes around the fence', () => {
  it('every main-process write that follows an await (or sits in an awaiting loop) is fence.write / fence.asHuman', () => {
    expect(violations(), 'take writeFence(id, session, guard) before the first await and write through it, or add the function to ALLOWED with its reason').toEqual([])
  })

  it('the scan sees what it must (self-check): the pre-r7 Trust click would be caught', () => {
    const probe = ts.createSourceFile('x.ts', 'class A { async f(id) { await this.r(id); this.write(id, "\\r") } }', ts.ScriptTarget.ES2022, true)
    let caught = false
    const v = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && WRITE.test(n.expression.getText(probe))) {
        let fn: ts.Node | undefined = n.parent
        while (fn && !isFn(fn)) fn = fn.parent
        caught = !!fn && ownAwaits(fn).some((a) => a.getStart(probe) < n.getStart(probe))
      }
      ts.forEachChild(n, v)
    }
    v(probe)
    expect(caught).toBe(true)
  })

  it('r8/r10 call sites: only pty-write.ts touches pty.write; no main code calls ptyManager.write; the human-key input and fencedKeys have one caller each', () => {
    const bad: string[] = []
    // r10: the human-key exemption's one entry is a closure the IPC handler takes; fencedKeys has one port.
    const ONE_CALLER: Array<[RegExp, string, string]> = [
      [/\btakeHumanKeyInput\s*\(/, 'ipc/handlers.ts', 'the renderer\'s TERMINAL_WRITE: the human\'s own keystrokes'],
      [/\.fencedKeys\s*\(/, 'services/terms-accept-host.ts', 'the terms accept, with the revision it checked'],
    ]
    for (const file of sources(MAIN)) {
      const rel = relative(MAIN, file).split('\\').join('/')
      const text = readFileSync(file, 'utf8')
      const lines = text.split('\n')
      lines.forEach((l, i) => {
        const code = l.replace(/\/\/.*$/, '')
        if (rel !== 'services/pty-write.ts' && /\bpty\s*(?:\?\.|\.|\[)\s*['"`]?write\b/.test(code)) bad.push(`${rel}:${i + 1} touches pty.write: use writeFence (pty-write.ts is the only writer)`)
        if (/\bptyManager\s*(?:\?\.|\.)\s*write\b|\bptyManager\s*\[\s*['"`]write/.test(code)) bad.push(`${rel}:${i + 1} calls the funnel ptyManager.write: Workspace code must hold a fence (fencedKeys) or be a human-key source (humanKeys)`)
        if (/\bissueWriteAuthority\s*\(/.test(code) && rel !== 'services/pty-manager.ts' && rel !== 'services/pty-write.ts') bad.push(`${rel}:${i + 1} calls issueWriteAuthority: only PtyManager holds the write authority (r9)`)
        for (const [re, only, why] of ONE_CALLER) if (re.test(code) && rel !== only && rel !== 'services/pty-manager.ts') bad.push(`${rel}:${i + 1} calls an entry only ${only} may (${why})`)
        if (/\.humanKeys\b/.test(code) && rel !== 'services/pty-manager.ts' && rel !== 'services/pty-write.ts') bad.push(`${rel}:${i + 1} uses humanKeys: removed in r10 (the IPC handler holds the closure)`)
      })
    }
    expect(bad).toEqual([])
  })

  it('every allow-listed function still exists (a stale exception is a hole)', () => {
    for (const key of Object.keys(ALLOWED)) {
      const [file, fn] = key.split(':')
      expect(readFileSync(join(MAIN, file), 'utf8'), key).toMatch(new RegExp(`\\b${fn}\\b`))
    }
  })
})
