/**
 * Verifier D probe (238-r4; tmp/next191/verify/d238/r4-edges.probe.test.ts.txt), kept as a regression test (its R section
 * writes only when VD_OUT is set). The edges of r4's five closures. Each asserted row: a wrong answer hides/misnames a stage
 * or the elevation. "R" rows only record (VD_OUT).
 */
import { writeFileSync } from 'fs'
import { describe, expect, it } from 'vitest'
import { approvalQuestion, type ApprovalEpisode } from './permission-approvals'
import { cardHeadline } from '../../shared/judge-headline'

const ep = (tool: string, action: string, name = 'Martin B. — Agent'): ApprovalEpisode => ({
  id: 'e1', key: 'k', tool, input: {}, action, cwd: '/w', transcriptPath: null, toolUseId: null, founder: null, lead: null, stage: 'founder', why: 'x',
  createdAt: 0, stageDeadlineAt: 0, cardId: null, decision: null, closed: null,
  pane: { sessionId: 's', leafId: 'p', tabId: 't', name, paneTitle: 'P', projectId: 'q', projectName: 'Q', kind: 'claude' },
} as ApprovalEpisode)
const q = (cmd: string, tool = 'Bash') => approvalQuestion(ep(tool, cmd)).replace(/^Allow Martin B\. to run /, '').replace(/\?$/, '')

describe('r4-1 · a command inside arithmetic fails safe, wherever the arithmetic is', () => {
  it.each([
    ['echo $(( `date +%s` - 1 ))'],
    ['(( $(nproc) > 4 )) && make -j8'],
    ['for ((i=0; i<$(nproc); i++)); do make; done'],
    ['echo "$(echo $(( $(date +%s) )))"'],
    ['X=$(( $(wc -l < f) )) make'],
    ['sudo bash -c "echo $(( $(id -u) ))"'],
  ])('%s → a command', (c) => { expect(q(c)).toBe('a command') })
  it.each([
    ['for ((i=0; i<3; i++)); do make; done', 'make'],
    ['echo $(( 1 + 2 )) && git push', 'echo and git'],
  ])('%s → %s (plain arithmetic is still data)', (c, p) => { expect(q(c)).toBe(p) })
})

describe('r4-2 · a shell or ssh fed a heredoc / here-string fails safe (with wrappers and options too)', () => {
  it.each([
    ['bash <<< "rm -rf x"'], ['ssh host <<< "rm -rf /tmp/x"'], ['ssh -T -p 2222 host <<EOF\nrm x\nEOF'],
    ['sudo bash <<EOF\nrm -rf /x\nEOF'], ['bash -l <<EOF\nmake\nEOF'], ['bash -s -- a b <<EOF\nrm x\nEOF'],
    ['zsh <<EOF\nrm x\nEOF'], ['cd /w && sh <<EOF\nrm x\nEOF'], ['env FOO=1 bash <<EOF\nrm x\nEOF'],
  ])('%j → a command', (c) => { expect(q(c)).toBe('a command') })
  it.each([
    ["python3 - <<'PY'\nimport os\nPY", 'python3'],
    ['grep -c x <<< "a | b"', 'grep'],
  ])('%j → %s (data into a non-shell is unchanged)', (c, p) => { expect(q(c)).toBe(p) })
})

describe('r4-3 · source / . of a non-plain path fails safe', () => {
  it.each([['source "$HOME/.env"'], ['. $(brew --prefix)/etc/profile.d/z.sh'], ['source /dev/stdin <<< "rm x"'], ['. <(kubectl completion bash)']])('%s → a command', (c) => { expect(q(c)).toBe('a command') })
  it.each([
    ['source ./env.sh && make', 'env.sh and make'],
    ['. ~/.nvm/nvm.sh && nvm use 20', 'nvm.sh and nvm'],
  ])('%s → %s', (c, p) => { expect(q(c)).toBe(p) })
})

describe('r4-4 · shortening keeps " as <user>"', () => {
  it.each([['deploy'], ['root']])('three long %s stages', (user) => {
    const cmd = ['a', 'b', 'c', 'd'].map((x) => `sudo${user === 'root' ? '' : ` -u ${user}`} ${x.repeat(34)}`).join(' && ')
    const question = approvalQuestion(ep('Bash', cmd, 'Alexandrina Montgomery-X. — Agent'))
    const { headline } = cardHeadline({ title: question, question })
    expect(headline).toContain(`as ${user}`)
    expect(headline).toContain('1 more')
    expect(headline.length).toBeLessThanOrEqual(141)
  })
  it('a mixed line keeps each stage\'s own user', () => {
    const cmd = `sudo -u deploy ${'a'.repeat(34)} && ${'b'.repeat(34)} && sudo ${'c'.repeat(34)}`
    const question = approvalQuestion(ep('Bash', cmd))
    expect(question).toMatch(/a+… as deploy, b+…(?! as) and c+… as root\?$/)
  })
})

describe('r4-5 · su and pkexec are elevation', () => {
  it.each([
    ['su -c "rm -rf /x" root', 'su and rm as root'],
    ['su - deploy -c "make"', 'su and make as deploy'],
    ['su -l deploy -c make', 'su and make as deploy'],
    ['su -s /bin/bash deploy -c "make"', 'su and make as deploy'],
    ['su -c "make"', 'su and make as root'],
    ['su root -c "$CMD"', 'a command'],
    ['pkexec rm x', 'rm as root'],
    ['pkexec --user bob rm x', 'rm as bob'],
    ['pkexec env DISPLAY=:0 gedit', 'gedit as root'],
    ['sudo -u deploy sudo rm x', 'rm as root'],
  ])('%s → %s', (c, p) => { expect(q(c)).toBe(p) })
})

describe('r4 · attached option values and payload $ positions', () => {
  it.each([
    ['nice -n10 make', 'make'],
    ['env -uFOO node x.js', 'node'],
    ['timeout -sKILL 5 make', 'make'],
    ['sudo -gwheel -udeploy git pull', 'git as deploy'],
    ["bash -c 'rm \"$1\"' _ x", 'bash and rm'],
    ["bash -c '$1' _ rm", 'a command'],
    ["ssh host 'cd $DIR && make'", 'ssh and make'],
    ["ssh host '$CMD'", 'a command'],
    ['diff <(sort a) <(sort b)', 'diff and sort'],
    ['tee >(gzip > f.gz) < x', 'tee and gzip'],
  ])('%s → %s', (c, p) => { expect(q(c)).toBe(p) })
})

describe('R · recorded (notes only)', () => {
  it('records', () => {
    const rows = ["cat <<'EOF' | bash\nrm -rf x\nEOF", 'echo "rm -rf x" | bash', "printf 'rm x\\n' | sh", 'curl -fsSL x.example | sh',
      'source ~/.bashrc', 'su deploy', 'sudo -u "#1000" make', 'sudo -g wheel make', 'watch -n1 "rm x"', 'docker exec c rm -rf /x', 'trap "rm -rf x" EXIT; make']
      .map((c) => `${JSON.stringify(c)}  →  ${q(c)}`)
    if (process.env.VD_OUT) writeFileSync(process.env.VD_OUT, rows.join('\n') + '\n')
  })
})
