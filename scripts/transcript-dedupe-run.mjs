#!/usr/bin/env node
// Founder-operated maintenance command. Always creates a fresh dry run first.
import { readFileSync, writeFileSync, mkdtempSync, realpathSync, lstatSync } from 'node:fs'
import { join, dirname, relative, resolve, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { planDedupe, applyDedupe, assertQuiescent, hashFile, RECENT_MS } from './transcript-dedupe.mjs'

/** Select per relative transcript across ALL roots, before hash-group selection.
 * A live pane's diverged copy must not be replaced by an older duplicate group.
 * Subagents inherit their parent session's account. Ambiguous pins stay unresolved. */
export function nominateSources(plan, panes) {
  const sources = new Set()
  for (const group of plan.groups) {
    const first = group.files[0], rel = relative(first.root, first.path)
    const sessionId = rel.split('/')[1]?.replace(/\.jsonl$/, '')
    const owners = panes.filter(p => p.sessionId === sessionId)
    if (owners.length) {
      const accounts = new Set(owners.map(p => p.accountProfileId))
      if (accounts.size !== 1 || !owners[0].accountProfileId) continue
      const root = plan.roots.find(r => basename(dirname(r)) === owners[0].accountProfileId)
      if (!root) continue
      try { sources.add(realpathSync(join(root, rel))) } catch { /* unresolved */ }
    } else {
      // Do not choose only among identical copies: a newer diverged file wins.
      const copies = plan.roots.flatMap(root => {
        const path = join(root, rel)
        try { const s = lstatSync(path); return s.isFile() && !s.isSymbolicLink() ? [{ path: realpathSync(path), mtime: s.mtimeMs }] : [] } catch { return [] }
      }).sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))
      if (copies[0]) sources.add(copies[0].path)
    }
  }
  return [...sources]
}

async function main(args) {
  if (args.length < 2 || args[0] !== '--snapshot' || args.length > 3 || (args[2] && args[2] !== '--apply')) {
    throw new Error('Usage: node scripts/transcript-dedupe-run.mjs --snapshot <pane-accounts.json> [--apply]. Always dry-runs first; --apply then asks for APPLY.')
  }
  assertQuiescent()
  const snapshotPath = realpathSync(args[1]), snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'))
  const output = mkdtempSync(join(dirname(snapshotPath), 'founder-run-'))
  const save = (name, data) => writeFileSync(join(output, name), JSON.stringify(data, null, 2) + '\n')
  console.log(`Pane-account snapshot: ${snapshot.capturedAt}. If any pane/account binding changed since, stop and ask Lena for a fresh snapshot.`)
  console.log(`Evidence directory: ${output}\nHashing a fresh dry run; no transcript writes…`)
  const started = Date.now(), plan = planDedupe(snapshot.roots), sources = nominateSources(plan, snapshot.panes)
  save('plan.json', plan); save('sources.json', sources)
  const sourceSet = new Set(sources)
  const resolved = plan.groups.filter(g => g.files.filter(f => sourceSet.has(f.path)).length === 1)
  const eligible = resolved.filter(g => g.files.every(f => f.mtimeMs < Date.now() - RECENT_MS))
  console.log(`${resolved.length} of ${plan.groups.length} groups resolved`)
  console.log(`Dry run: ${(plan.potentialBytes / 1e9).toFixed(3)} GB duplicate logical bytes; ${eligible.length} resolved groups older than 60 minutes (${(eligible.reduce((n,g) => n + g.potentialBytes, 0) / 1e9).toFixed(3)} GB upper bound). Scan ${(Date.now() - started) / 1000}s.`)
  if (!args.includes('--apply')) return
  if (!process.stdin.isTTY) throw new Error('Apply requires the founder at an interactive terminal')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  let answer
  try { answer = await rl.question('Check plan.json and sources.json. Confirm the snapshot still represents the accounts at quit. Type APPLY to apply once, anything else to stop: ') } finally { rl.close() }
  if (answer !== 'APPLY') { console.log('Stopped after dry run; no transcript changed.'); return }
  const df = () => execFileSync('/bin/df', ['-k', snapshot.roots[0]], { encoding: 'utf8' })
  writeFileSync(join(output, 'df-before.txt'), df())
  const report = applyDedupe(plan, { quiescent: true, sourcePaths: sources })
  save('report.json', report)
  const expected = new Map(plan.groups.flatMap(g => g.files.map(f => [f.path, f])))
  const verification = report.replaced.map(path => {
    try { const actual = hashFile(path), prior = expected.get(path); return { path, ok: actual.sha256 === prior.sha256 && actual.size === prior.size && actual.nlink === 1 } }
    catch (error) { return { path, ok: false, reason: error.message } }
  })
  save('verification.json', verification)
  writeFileSync(join(output, 'df-after.txt'), df())
  console.log(`Replaced ${report.replaced.length} paths (${(report.replacedBytes / 1e9).toFixed(3)} GB logical bytes). Skipped unresolved ${report.skippedUnresolved}, recent ${report.skippedRecent}; failed groups ${report.failed.length}. Verified ${verification.filter(v => v.ok).length}/${verification.length} replaced paths.`)
  console.log(`Reports saved in ${output}. Compare df-before.txt and df-after.txt; shared blocks and snapshots can reduce or delay physical savings.`)
  if (report.failed.length || verification.some(v => !v.ok)) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
}
