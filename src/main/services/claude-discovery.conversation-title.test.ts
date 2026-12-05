import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { conversationTitleOf, readClaudeConversationTitle, readClaudeConversationTitleForId } from './claude-discovery'
import { isShellPromptTitle } from '../../shared/title-key'

/** 211: a promoted pane is titled by its conversation. Claude appends `ai-title` records (shape copied from a live
 *  transcript: {"type":"ai-title","aiTitle":…,"sessionId":…}) as the work moves; a human's /rename is `custom-title`. */
const ID = '2a763963-f32b-4a0d-9da9-05756770d702'
const line = (o: Record<string, unknown>) => JSON.stringify(o)
let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = '' })

describe('conversation title (211)', () => {
  it('the newest ai-title wins; a custom-title outranks every ai-title; other records and cut lines are ignored', () => {
    expect(conversationTitleOf([
      '"half a record from the slice boundary"}',
      line({ type: 'user', message: { content: 'alexmorgan@Morgans-MBP:~/Work' } }),
      line({ type: 'ai-title', aiTitle: 'Plan the landing page', sessionId: ID }),
      line({ type: 'ai-title', aiTitle: 'Finish LogRaven landing page and buy flow', sessionId: ID }),
    ].join('\n'))).toBe('Finish LogRaven landing page and buy flow')
    expect(conversationTitleOf([line({ type: 'custom-title', customTitle: 'LogRaven lead', sessionId: ID }), line({ type: 'ai-title', aiTitle: 'Later work', sessionId: ID })].join('\n'))).toBe('LogRaven lead')
    expect(conversationTitleOf(line({ type: 'last-prompt', lastPrompt: 'x' }))).toBeNull()
  })

  it('reads the tail of a long transcript, and finds the file by session id under any account root', async () => {
    dir = mkdtempSync(join(tmpdir(), 'hw-211-'))
    const rootA = join(dir, 'acct-a'), rootB = join(dir, 'acct-b')
    mkdirSync(join(rootA, '-Work-Other'), { recursive: true })
    mkdirSync(join(rootB, '-Work-HormesisLabs'), { recursive: true })
    const filler = Array.from({ length: 4000 }, (_, i) => line({ type: 'assistant', n: i, text: 'x'.repeat(100) })).join('\n')
    const file = join(rootB, '-Work-HormesisLabs', `${ID}.jsonl`)
    writeFileSync(file, [line({ type: 'ai-title', aiTitle: 'Old title far back', sessionId: ID }), filler, line({ type: 'ai-title', aiTitle: 'Ship the buy flow', sessionId: ID })].join('\n') + '\n')
    expect(await readClaudeConversationTitle(file)).toBe('Ship the buy flow')
    expect(await readClaudeConversationTitleForId(ID, [rootA, rootB])).toBe('Ship the buy flow')
    expect(await readClaudeConversationTitleForId('00000000-0000-0000-0000-000000000000', [rootA, rootB])).toBeNull()
    expect(await readClaudeConversationTitle(join(dir, 'missing.jsonl'))).toBeNull()
  })

  it('a shell prompt or a path is recognised; an agent title is not', () => {
    expect(isShellPromptTitle('alexmorgan@Morgans-MBP:~/Work/HormesisLabs')).toBe(true)
    expect(isShellPromptTitle('~/Work/HormesisLabs')).toBe(true)
    expect(isShellPromptTitle('/Users/alexmorgan/Work')).toBe(true)
    expect(isShellPromptTitle('✳ Finish LogRaven landing page')).toBe(false)
    expect(isShellPromptTitle('Finish LogRaven landing page and buy flow')).toBe(false)
    expect(isShellPromptTitle('email reply to bob@example.com')).toBe(false)
    expect(isShellPromptTitle(undefined)).toBe(false)
  })

  it('only a WHOLE prompt or bare path is the shell: titles that merely start like one pass (verifier probe P)', () => {
    for (const shell of ['alexmorgan@Morgans-MBP', 'alexmorgan@Morgans-MBP:~', 'alexmorgan@Morgans-MBP: ~/Work/HormesisLabs',
      'alexmorgan@Morgans-MBP ~/Work/HormesisLabs', 'me@host:/srv/app$', '~', '/', 'C:\\Users\\me>', 'C:\\',
      // 211b-r2 (verifier D, VERDICT-211b-narrow): the PM's prompts, the founder's zsh default, a sigil after a space,
      // a git branch, the bracketed bash form and PowerShell.
      'user@host:~/dir', 'user@host dir %', 'PS C:\\>', 'alexmorgan@Morgans-MBP HormesisLabs %', 'alexmorgan@Morgans-MBP ~ %',
      'alexmorgan@Morgans-MBP:~/Work/HormesisLabs $', 'alexmorgan@Morgans-MBP:~/Work/HormesisLabs$', 'user@host:~/dir (main) $',
      '[user@host dir]$', 'PS C:\\Users\\me>', 'PS /Users/me>', 'root@box:/var/log#', 'user@host: ~/dir', 'user@host ~/dir']) {
      expect(isShellPromptTitle(shell), shell).toBe(true)
    }
    for (const agent of ['user@example.com onboarding', '~ cleanup plan', '/rename support', 'C:\\ path bug',
      'alexmorgan@Morgans-MBP:~/Work fix the build', '~/Work/x is broken', 'ask bob@example.com',
      'Fix email@domain.com bounce handling', 'Finish LogRaven landing page and buy flow', 'HormesisLabs Lead', 'zsh', '-zsh', 'bash', 'bash-5.2$']) {
      expect(isShellPromptTitle(agent), agent).toBe(false)
    }
  })
})
