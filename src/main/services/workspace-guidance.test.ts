import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
// A runtime import keeps MCP-owned sources in their own TypeScript project.
// mcp-server/tsconfig.json checks this module through server.ts.
import { CLAUDE_HW_SPAWN_PROMPT } from '../../shared/claude'
const instructionsPath = '../../../mcp-server/instructions'
const { CONTRACT_VERSION, SERVER_INSTRUCTIONS, INSTRUCTIONS_CORE_CHARS }: { CONTRACT_VERSION: string; SERVER_INSTRUCTIONS: string; INSTRUCTIONS_CORE_CHARS: number } = await import(instructionsPath)

// Static guidance checks: the always-on MCP instructions, MCP tool prose and the
// bundled skill must give agents one consistent coordination contract.

const ROOT = resolve(__dirname, '../../..')
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8')
const skill = read('resources/skill/SKILL.md')
const serverSource = read('mcp-server/server.ts')

// Earlier advice that contradicted the contract: mandatory result files/toasts,
// status requests, and typing corrections or replies into established agents.
const RETIRED_ADVICE = [
  /toast` when the file is written/i,
  /a results file and a toast/i,
  /When a long task completes, call `workspace\.toast`/i,
  /send it the extra request/i,
  /corrected context as a new message/i,
  /drive long-running background/i,
  /hand a prompt to one with workspace\.agents\.queueInput/i,
  /reply there with `replyTo` is expected/i,
  /still need the user's confirmation unless/i,
  /When a task completes, call workspace\.toast/i,
  /no tool (that )?reads (a|another) pane's output/i,
]

/** Claude Code shows the first 2,048 characters of server instructions and of each tool description
 *  (measured in a live session: both end in "… [truncated]" at exactly 2,048). */
const CLIENT_CUT = 2048

/** Every MCP tool description as an agent reads it: the string literal after `description:`. */
function toolDescriptions(): Array<[string, string]> {
  const out: Array<[string, string]> = []
  const re = /name: '(workspace\.[\w.]+)',\s*description:/g
  for (let m = re.exec(serverSource); m; m = re.exec(serverSource)) {
    const from = m.index + m[0].length
    const literal = serverSource.slice(from, serverSource.indexOf('inputSchema', from)).trim().replace(/,$/, '')
    out.push([m[1], Function(`return ${literal}`)() as string])
  }
  return out
}

describe('workspace guidance contract', () => {
  it('shares one contract version between the skill and MCP instructions', () => {
    expect(CONTRACT_VERSION).toMatch(/^hw-contract \d{4}-\d{2}-\d{2}\.\d+$/)
    expect(skill).toContain(`Contract version: \`${CONTRACT_VERSION}\``)
    expect(SERVER_INSTRUCTIONS).toContain(CONTRACT_VERSION)
  })

  it('wires the server to the shared instructions module', () => {
    expect(serverSource).toContain("import { SERVER_INSTRUCTIONS } from './instructions'")
    expect(serverSource).toContain('instructions: SERVER_INSTRUCTIONS')
  })

  it('puts the core rules where a client that cuts at 2,048 characters still shows them', () => {
    const seen = SERVER_INSTRUCTIONS.slice(0, Math.min(INSTRUCTIONS_CORE_CHARS ?? CLIENT_CUT, CLIENT_CUT))
    for (const rule of [
      "workspace.guide({ role: 'everyone' })",
      '`workspace.layout.openPreview`',
      '`workspace.toast` only for an outcome',
      '`workspace.tasks.escalate` with `need`',
      '`workspace.secrets.request`',
      "pass `approve: false, reject: false` with `pick: [{ label, artifact }]`",
      '`answered` is a text reply',
      '`workspace.agents.find`',
      '`workspace.openClaudePane`',
      'Never your CLI\'s built-in subagents',
      'delegation never widens scope',
      "Don't retry a parked message; check its status.",
      'A lead may queueInput the agents it spawned or delegated to',
      'Do not type into an established agent you do not own',
    ]) expect(seen, rule).toContain(rule)
    expect(INSTRUCTIONS_CORE_CHARS).toBeLessThanOrEqual(CLIENT_CUT)
  })

  it('keeps every MCP tool description within what the client shows', () => {
    const descs = toolDescriptions()
    expect(descs.length).toBeGreaterThan(140) // the parser found the real list, not a fragment
    const over = descs.filter(([, d]) => d.length > CLIENT_CUT).map(([n, d]) => `${n}: ${d.length}`)
    expect(over).toEqual([])
    const notify = descs.find(([n]) => n === 'workspace.agents.notify')![1]
    expect(notify.startsWith('PUBLIC:')).toBe(true)
  })

  it('the spawn system prompt carries no retired advice and survives the shell', () => {
    for (const pattern of RETIRED_ADVICE) expect(CLAUDE_HW_SPAWN_PROMPT).not.toMatch(pattern)
    expect(CLAUDE_HW_SPAWN_PROMPT).toContain('workspace.toast only for an outcome')
    expect(CLAUDE_HW_SPAWN_PROMPT).toContain('never to your built-in subagent tool')
    // Typed inside double quotes into zsh: no quote, $, backtick or ! (history expansion).
    expect(CLAUDE_HW_SPAWN_PROMPT).not.toMatch(/["$`!]/)
  })

  it('no handbook file claims that no tool reads a pane', () => {
    for (const role of ['everyone', 'lead', 'worker', 'checker', 'monitor']) {
      expect(read(`resources/agent-handbook/${role}.md`), role).not.toMatch(/no tool (that )?reads (a|another) pane's output/i)
    }
  })

  // Every text an agent reads: the handbook, the instructions, the skill and the tool prose.
  const agentTexts = (): Array<[string, string]> => [
    ...['everyone', 'lead', 'worker', 'checker', 'monitor'].map((r): [string, string] => [`${r}.md`, read(`resources/agent-handbook/${r}.md`)]),
    ['MCP instructions', SERVER_INSTRUCTIONS],
    ['skill', skill],
    ['tool prose', toolDescriptions().map(([n, d]) => `${n}: ${d}`).join('\n')],
  ]

  it('owned questions: never "the only way" to the human; the 30-minute owner window is stated as the code has it', () => {
    // question-coordinator hands an unanswered owned question to the human after OWNER_ANSWER_WINDOW_MS, and at once with no owner left.
    expect(read('src/shared/question-routing.ts')).toContain('export const OWNER_ANSWER_WINDOW_MS = 30 * 60_000')
    for (const [where, text] of agentTexts()) {
      const flat = text.replace(/\s+/g, ' ')
      expect(flat, where).not.toMatch(/only way (an owned question|one) reaches|no timeout that does it|reaches the human on a timer/i)
      if (/questions\.(list|toHuman)/.test(flat)) expect(flat, where).toMatch(/30 minutes/)
    }
  })

  it('lastMessage is the latest text: every surface that offers it as a result says to check turnEnded and fromCurrentTurn', () => {
    for (const [where, text] of agentTexts()) {
      const flat = text.replace(/\s+/g, ' ')
      expect(flat, where).not.toMatch(/last final (assistant )?message/i)
      if (flat.includes('workspace.agents.lastMessage') && where !== 'tool prose') {
        expect(flat, where).toMatch(/lastMessage[\s\S]{0,300}`turnEnded` and `fromCurrentTurn`/)
      }
    }
    const own = toolDescriptions().find(([n]) => n === 'workspace.agents.lastMessage')![1]
    expect(own).toMatch(/only when `turnEnded` and `fromCurrentTurn` are both true/)
  })

  it('surfaces.update examples pass the schema-required surfaceId and a payload', () => {
    const required = (serverSource.match(/name: 'workspace\.surfaces\.update'[\s\S]*?required: \[([^\]]*)\]/) ?? [])[1]
    expect(required).toContain("'surfaceId'")
    for (const [where, text] of agentTexts()) {
      for (const call of text.match(/workspace\.surfaces\.update\(\{[^)]*\}\)/g) ?? []) {
        expect(call, where).toContain('surfaceId')
        expect(call, where).toMatch(/\b(note|train|data|file|pair)\b/)
      }
    }
  })

  it.each([
    ['MCP instructions', () => SERVER_INSTRUCTIONS],
    ['MCP server tool prose', () => serverSource],
    ['skill', () => skill],
  ])('%s carries none of the retired advice', (_name, text) => {
    for (const pattern of RETIRED_ADVICE) expect(text()).not.toMatch(pattern)
  })

  it('presents queueInput as draft-safe (parked, Deliver now, hook delivery labelled from the sender) in every surface', () => {
    const flat = (text: string) => text.replace(/\\"/g, '"').replace(/\s+/g, ' ')
    const claims = [
      "is draft-safe. It types into an agent's composer only if the human hasn't typed there since the agent's last output.",
      'Otherwise the message is parked (the result says `parked` with a reason), the human sees a Deliver now chip, and a working Claude agent receives it at its next hook boundary as a message labelled from you (never as the user).',
      "Don't retry a parked message; check its status. Readiness gating still applies to briefs.",
    ]
    for (const text of [SERVER_INSTRUCTIONS, serverSource, skill]) for (const claim of claims) expect(flat(text)).toContain(claim)
    // Always-on instructions may be truncated by the client: the claim must sit in the first 2,000 characters.
    expect(SERVER_INSTRUCTIONS.slice(0, 2000)).toContain("Don't retry a parked message; check its status. Readiness gating still applies to briefs.")
    // The retired pre-WS-027 caveats are gone everywhere.
    for (const text of [SERVER_INSTRUCTIONS, serverSource, skill]) {
      expect(text).not.toContain('never guarantees an unsent draft survives')
      expect(text).not.toContain('Readiness gating is not draft safety')
      expect(text).not.toMatch(/not draft-safe|makes it draft-safe/)
    }
    expect(SERVER_INSTRUCTIONS).toContain('Do not type into an established agent')
    expect(skill).toContain('There is no general expectation of\n  terminal replies')
  })

  it('honours existing authorization instead of blanket re-confirmation', () => {
    expect(SERVER_INSTRUCTIONS).toContain('necessarily implies')
    expect(skill).toContain('steps the request necessarily implies; do not re-confirm it')
    expect(skill).toContain('This contract adds no other approval step')
  })

  it('states launch/queue policy as lead guidance, not an adaptive scheduler', () => {
    for (const text of [SERVER_INSTRUCTIONS, skill]) {
      expect(text).toMatch(/re-evaluate (when a relevant event happens|on relevant events)/i)
      expect(text).toContain('maxConcurrency')
      expect(text).toMatch(/no adaptive global scheduler/)
    }
    expect(skill).toContain('repairs and re-reviews of current candidates take priority')
    expect(SERVER_INSTRUCTIONS).toContain('repairs and re-reviews of current candidates priority')
    // The cap cited in the skill must match the schema.
    const schema = read('src/main/services/agent-graph/schema.ts')
    expect(schema).toContain('DEFAULT_MAX_CONCURRENCY = 4')
    expect(schema).toContain('MAX_CONCURRENCY_LIMIT = 16')
    expect(skill).toContain('`maxConcurrency` (default 4, at most 16)')
  })

  it('bounds recursive delegation by judgment without claiming runtime enforcement', () => {
    for (const text of [SERVER_INSTRUCTIONS, skill]) {
      expect(text).toMatch(/local lead/)
      expect(text).toMatch(/manager-only relay chains/)
      expect(text).toMatch(/no global session cap (and|or) (no nesting-)?depth limit/)
      expect(text).toMatch(/Nesting must not evade/)
    }
  })

  it('carries the throughput and resource contract in both surfaces', () => {
    const section = skill.slice(skill.indexOf('**4c. Throughput and resource contract.**'), skill.indexOf('**5. Ownership and handoff.**'))
    expect(section.length).toBeGreaterThan(0)
    expect(section.trim().split('\n').length).toBeLessThanOrEqual(40)
    for (const phrase of ['Start the verifier with the worker', 'Split large lanes', 'Reuse before spawning', 'at or above 80% used', 'well below `kern.tty.ptmx_max`', 'After a restart or interruption', 'Report utilisation']) {
      expect(section).toContain(phrase)
    }
    // Graph verifiers are the runner's; resume, retire and archive name their non-destructive tools.
    expect(section).toContain('never hand-spawn a second reviewer')
    for (const tool of ['workspace.agents.prune', 'workspace.graph.archive', 'workspace.graph.resume']) {
      expect(section).toContain(tool)
      expect(serverSource).toContain(`name: '${tool}'`)
      expect(SERVER_INSTRUCTIONS).toContain(tool)
    }
    expect(section).toContain('never type "continue" into an established pane')
    // Only a fresh high reading on the target blocks the reroute; unknown or stale does not.
    expect(section).toContain('only when the other provider has a\n  fresh reading at or above 80%')
    expect(section).toContain('If its quota is unknown or stale')
    expect(section).toContain('reroute and say so (§4a)')
    // Quota never comes from credentials, and the snapshot stays advisory.
    expect(section).toContain('never read credential or token files')
    expect(section).toContain('acting on them is your decision')
    expect(SERVER_INSTRUCTIONS).toContain('THROUGHPUT (leads and agents that delegate).')
    expect(SERVER_INSTRUCTIONS).toMatch(/80% or more of a provider's quota window, move new implementation to the other provider and report it with its basis; queue and report instead only if that provider has a fresh reading/)
    expect(SERVER_INSTRUCTIONS).toContain('An unknown or stale quota does not block the reroute.')
    expect(SERVER_INSTRUCTIONS).toContain('never add a second one')
    expect(SERVER_INSTRUCTIONS).not.toContain('DELIVERED')
    expect(SERVER_INSTRUCTIONS).toContain('never credential files')
  })

  it('links the philosophy doc without claiming it ships with the app', () => {
    const doc = 'docs/HORMESIS-WORKSPACE-PHILOSOPHY.md'
    expect(existsSync(resolve(ROOT, doc))).toBe(true)
    expect(skill).toContain(`\`${doc}\``)
    expect(skill).toContain('not bundled with the app or installed')
    // Guard the "not bundled" claim: packaging must not include docs/.
    expect(read('electron-builder.yml')).not.toMatch(/^\s*-\s*docs\b/m)
  })

  it('ships a compact Leads section that points to the full lead guide', () => {
    const doc = 'docs/LEAD-GUIDE.md'
    expect(existsSync(resolve(ROOT, doc))).toBe(true)
    const start = skill.indexOf('## Leads — running a team')
    const end = skill.indexOf('## Visible agent graphs')
    expect(start).toBeGreaterThan(skill.indexOf('## Shared operating contract'))
    expect(end).toBeGreaterThan(start)
    const section = skill.slice(start, end)
    expect(section.trim().split('\n').length).toBeLessThanOrEqual(60)
    expect(section).toContain(`\`${doc}\``)
    expect(section).toContain('not bundled with the app or installed')
    for (const phrase of ['Never be the single point of failure', '| Situation | Who decides | Default |', 'Intake: from the firehose to queues', 'The human\'s time', 'approved on a judge card before it is staged', 'Anti-patterns seen in practice', '| Seen | Instead |']) {
      expect(section).toContain(phrase)
    }
    // The guide names the skill section it ships in.
    expect(read(doc)).toContain('§Leads')
  })
})
