'use strict'
/**
 * 553 renderer-idle rig: the fleet's `claude`. Replays a recorded Claude Code 2.1.316 TUI stream
 * (claude-working.fixture.json: one real haiku turn, 120x40, timestamps kept) so the app parses the bytes a
 * working agent really sends: ~10 differential frames a second of ~100 B, a title OSC each second.
 *
 * Run through the rig's `claude` wrapper, which execs node by a symlink NAMED claude (Workspace recognises the agent
 * by argv[0]). A pane whose folder is `w-<n>` (or whose `--resume <id>` is in RIG_WORKING_IDS) loops the working segment for ever; any other
 * pane paints the welcome frame and then stays quiet, as an idle Claude does. Typed keys are echoed (prompt repaint)
 * so the renderer's echo probe has something to time.
 */
const { readFileSync } = require('fs')

const fixture = JSON.parse(readFileSync(process.env.RIG_FIXTURE, 'utf8'))
const argv = process.argv.slice(2)
const resumeAt = argv.indexOf('--resume')
const id = resumeAt >= 0 ? argv[resumeAt + 1] : null
// Restore resumes only conversations that exist on disk, and the rig writes none (the default account's folder is the
// real ~/.claude): every pane starts fresh, so the rig marks a working pane by its folder (`w-<n>`) instead.
const working = /^w-\d+$/.test(require('path').basename(process.cwd())) || (!!id && (process.env.RIG_WORKING_IDS || '').split(',').includes(id))

const out = (s) => { try { process.stdout.write(s) } catch { process.exit(0) } }
for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, () => process.exit(0))
process.stdout.on('error', () => process.exit(0))

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true)
  process.stdin.on('data', (b) => {
    const s = b.toString('utf8')
    if (s === '\x03' || s === '\x04') process.exit(0)
    // A printable key: echo it and repaint the hint, the way Claude's prompt line does.
    if (/^[\x20-\x7e]+$/.test(s)) out(`${s}\x1b[K\x1b[2m  ? for shortcuts\x1b[22m\r\x1b[${3 + (s.length % 60)}C`)
  })
}

for (const frame of fixture.welcome) out(frame)

if (working) {
  // Each pane starts at its own phase so the fleet's frames do not arrive in lockstep.
  let i = Math.floor(Math.random() * fixture.working.length)
  const step = () => {
    const rec = fixture.working[i]
    out(rec.d)
    const next = (i + 1) % fixture.working.length
    // RIG_STEADY (rig --steady): a long turn, as the founder's 13 working agents run: no pause past 1 s, so the pane
    // stays "working" (the fixture's one 31.5 s gap would read as idle under the 2 s output window).
    const raw = next === 0 ? 100 : Math.max(1, fixture.working[next].t - rec.t)
    const gap = process.env.RIG_STEADY === '1' ? Math.min(raw, 1000) : raw
    i = next
    setTimeout(step, gap)
  }
  setTimeout(step, 50 + Math.floor(Math.random() * 200))
} else {
  setInterval(() => {}, 1 << 30) // stay alive, quiet
}
