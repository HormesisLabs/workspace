#!/usr/bin/env node
// Synthetic contract only; never run against the user's HOME.
import { mkdirSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
if (!process.env.HW_AGY_FIXTURE_HOME) throw new Error('Set HW_AGY_FIXTURE_HOME to a fresh fixture directory')
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('fake-agy 0.0.544'); process.exit(0) }
if (args.includes('--help')) { console.log('fake agy: -i <brief> --conversation <uuid> -p <brief> --output-format json'); process.exit(0) }
const id = args.includes('--conversation') ? args[args.indexOf('--conversation') + 1] : randomUUID()
if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('invalid fixture conversation')
const dir = join(process.env.HW_AGY_FIXTURE_HOME, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs')
mkdirSync(dir, { recursive: true })
const transcript = join(dir, 'transcript.jsonl')
if (args.includes('--log-file')) appendFileSync(args[args.indexOf('--log-file')+1], `I server.go:315] Creating CLI server backend: product=antigravity workspaceDirs=[${process.cwd()}] appDataDir=fixture\nI server.go:1241] Created conversation ${id} (backend=BACKEND_TYPE_UNSPECIFIED)\n`)
const write = (type, content) => appendFileSync(transcript, JSON.stringify({ type, content, conversationId: id, workspacePaths: [process.cwd()], timestamp: new Date().toISOString() }) + '\n')
const answer = text => { write('USER_INPUT', text); write('PLANNER_RESPONSE', `fake answer: ${text}`) }
write('SESSION_START', '')
if (args.includes('-p')) { answer(args[args.indexOf('-p') + 1]); console.log(JSON.stringify({ conversation_id: id, status: 'success', response: 'hi' })); process.exit(0) }
if (args.includes('-i')) answer(args[args.indexOf('-i') + 1])
process.stdout.write('\x1b[?2004hAntigravity fixture\r\n> ')
const lines = createInterface({ input: process.stdin })
lines.on('line', line => {
  const text = line.replace(/\x1b\[20[01]~/g, '')
  if (text === '/quit') { process.stdout.write('\x1b[?2004l'); process.exit(0) }
  answer(text)
  process.stdout.write(`\r\nfake answer: ${text}\r\n> `)
})
