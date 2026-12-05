#!/usr/bin/env node
// PM-triggered only, in a shell pane after the founder installs agy and signs in.
// Never installs, signs in, reads credentials/keyrings, or opens old conversations.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (!process.argv.includes('--run-real-agy')) {
  console.error('Not run. PM only: node scripts/antigravity-verification.mjs --run-real-agy --output <evidence-directory>')
  process.exit(2)
}
const outArg = process.argv.indexOf('--output')
if (outArg < 0 || !process.argv[outArg + 1]) throw new Error('An explicit evidence directory is required')
const output = resolve(process.argv[outArg + 1])
mkdirSync(output, { recursive: true })
const cwd = mkdtempSync(join(tmpdir(), 'hw-544-agy-gate-'))
const report = { cwd, startedAt: new Date().toISOString(), commands: [], manualChecks: [
  'Compare help with RESEARCH §3: -i, --conversation, -p, --output-format json.',
  'In this fresh cwd, start one interactive agy conversation. Inspect only its newly-created transcript. Confirm workspacePaths/cwd metadata and USER_INPUT/PLANNER_RESPONSE schema.',
  'Capture the real empty composer and permission/sign-in screens; validate the provisional prompt matcher.',
  'Launch a fresh agy pane through the founder build; record whether macOS asks for Keychain access. Only the founder answers that prompt.',
  'Verify draft parking, multiline queueInput, lastMessage, idle/working, sleep and exact --conversation resume.',
] }
for (const args of [['--version'], ['--help'], ['-p', 'hi', '--output-format', 'json']]) {
  try {
    const stdout = execFileSync('agy', args, { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
    report.commands.push({ args, ok: true, stdout })
  } catch (error) {
    report.commands.push({ args, ok: false, error: error.code ?? error.status ?? 'failed' })
    break
  }
}
writeFileSync(join(output, 'real-agy-gate.json'), JSON.stringify(report, null, 2) + '\n')
console.log(`Recorded commands in ${join(output, 'real-agy-gate.json')}. Manual checks remain; this is not a PASS.`)
if (report.commands.some(c => !c.ok)) process.exitCode = 1
