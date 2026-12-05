import { describe, expect, it } from 'vitest'
import { cardText, type ApprovalEpisode } from './permission-approvals'

/**
 * 238 · QA-28: release233's approval card headline read "the agent — Agent · pane \"QA233 approval\" · QA Beta —
 * `curl -s -o /dev/null…` — allow it?" — a log line: the pane title (jargon), the project (the footer has it), markdown
 * backticks shown literally, and the command (the block right below has it whole). The headline is now one short human
 * question; everything else stays where it already was (the body, the command block, the footer).
 */
const ep = (tool: string, action: string, over: Partial<ApprovalEpisode> = {}): ApprovalEpisode => ({
  id: 'e1', key: 'k', tool, input: {}, action, cwd: '/w/qa', transcriptPath: null, toolUseId: null, founder: null, lead: null, stage: 'founder', why: 'it is outbound',
  createdAt: 0, stageDeadlineAt: 0, cardId: null, decision: null, closed: null,
  pane: { sessionId: 's', leafId: 'p', tabId: 't', name: 'Martin B. — Agent', paneTitle: 'QA233 approval', projectId: 'qa', projectName: 'QA Beta', kind: 'claude' },
  ...over,
} as ApprovalEpisode)

describe('238 · the approval card asks one short, human question', () => {
  it('QA-28\'s card: "Allow Martin B. to run curl?" — the title is the same question (no second line)', () => {
    const t = cardText(ep('Bash', 'curl -s -o /dev/null http://127.0.0.1:7231/api/projects'))
    expect(t.question).toBe('Allow Martin B. to run curl?')
    expect(t.title).toBe(t.question)
  })

  it('no pane title, no project, no backticks, no "pane" in the headline', () => {
    const { question } = cardText(ep('Bash', 'curl -s -o /dev/null http://127.0.0.1:7231/api/projects'))
    expect(question).not.toMatch(/QA233 approval|QA Beta|`|\bpane\b|—/)
  })

  it('...and the body still carries everything the headline dropped (agent, pane, project, the whole command)', () => {
    const { body } = cardText(ep('Bash', 'curl -s -o /dev/null http://127.0.0.1:7231/api/projects'))
    for (const s of ['Martin B.', 'QA233 approval', 'QA Beta', 'curl -s -o /dev/null http://127.0.0.1:7231/api/projects']) expect(body).toContain(s)
  })

  it.each([
    ['FOO=1 BAR=2 npm test', 'npm'],
    ['cd /w/app && git push --force origin main', 'git'],
    ['/usr/local/bin/rsync -a src/ dst/', 'rsync'],
    ['env NODE_ENV=production node server.js', 'node'],
  ])('the command\'s first word, past env settings, sudo/env wrappers, `cd … &&` and paths: %s → %s', (command, word) => {
    expect(cardText(ep('Bash', command)).question).toBe(`Allow Martin B. to run ${word}?`)
  })

  it('238-r3 (PM ruling 4): elevation is shown', () => {
    expect(cardText(ep('Bash', 'sudo -n launchctl kickstart gui/501/x')).question).toBe('Allow Martin B. to run launchctl as root?')
  })

  it('238-r2 (PM ruling): a chain names every distinct stage', () => {
    expect(cardText(ep('Bash', 'rm -rf build; npm run build')).question).toBe('Allow Martin B. to run rm and npm?')
  })

  it.each([
    ['Write', 'Write /w/qa/src/config.ts', 'Allow Martin B. to write config.ts?'],
    ['Edit', 'Edit /w/qa/README.md', 'Allow Martin B. to edit README.md?'],
    ['WebFetch', 'WebFetch https://api.example.com/v1/items?x=1', 'Allow Martin B. to fetch api.example.com?'],
    ['mcp__github__create_issue', 'github.create_issue {"title":"x"}', 'Allow Martin B. to use github.create_issue?'],
    ['Task', 'Task {"prompt":"x"}', 'Allow Martin B. to use Task?'],
  ])('%s: a verb that says what it touches', (tool, action, question) => {
    expect(cardText(ep(tool, action)).question).toBe(question)
  })

  it('a command that could not be named still asks a plain question (the block says it could not be named)', () => {
    expect(cardText(ep('Bash', '')).question).toBe('Allow Martin B. to run a command?')
  })
})
