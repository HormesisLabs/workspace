#!/usr/bin/env node
/**
 * 686: list, then optionally quarantine, the chained conversation backups account moves left behind.
 *
 * Before 686 every account move kept a `<name>.bak-<ms>-<uuid>` backup of each conversation file it replaced. The next move
 * copied those backups too and backed them up again, so the suffixes chained (`x.meta.json.bak-…bak-…bak-…bak-…`, 253 bytes
 * on the founder's PM), and the next copy failed with ENAMETOOLONG. 686 stops the copy from carrying backups; this cleans
 * up what is already on disk.
 *
 *   node scripts/conversation-bak-quarantine.mjs                      # dry run: list what it would move (default)
 *   node scripts/conversation-bak-quarantine.mjs --json <file>        # also write the list as JSON
 *   node scripts/conversation-bak-quarantine.mjs --apply --quarantine <dir>   # move them there (never deletes)
 *   --root <dir>   a `projects` folder to scan (repeatable); default ~/.claude/projects and ~/.claude-accounts/<id>/projects
 *   --all          every Workspace backup inside a conversation's folder, not only chained ones
 *
 * Only files INSIDE a conversation's folder (`projects/<project>/<conversation-uuid>/…`, its subagents and tool results)
 * are ever considered, and only names this copy wrote (`.bak-<ms>-<uuid>` chains, `.hw-move-<uuid>.tmp` leftovers). A
 * conversation's own `<uuid>.jsonl`, and its one-level backups beside it, are never touched. Nothing is deleted: --apply
 * renames each file into the quarantine folder under the same relative path, and refuses a quarantine inside a scanned
 * root (Claude would read it).
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const BAK_TOKEN = String.raw`\.bak-\d{10,}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`
/** 686 r2 (the agent's r1 #6): only a name that ENDS in backup suffixes is ours; a token in the middle of a real attachment's
 *  name (`result.bak-…-uuid.summary.json`) is conversation data. */
const BAK_CHAIN = new RegExp(`(?:${BAK_TOKEN})+$`)
const BAK_ONE = new RegExp(BAK_TOKEN, 'g')
// A move's leftovers: the old `<name>.hw-move-<uuid>.tmp`, and 686 r3's `.hw-move-<uuid>` staging (its `.jsonl`, its `-old` folder).
const MOVE_TMP = /\.hw-move-[0-9a-f-]{8,}\.tmp$|^\.hw-move-[0-9a-f-]{8,}(?:-old)?(?:\.jsonl)?$/
const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** How many backup suffixes a name carries, and whether it is a move's temporary leftover. */
export function artifactKind(name) {
  if (MOVE_TMP.test(name)) return { kind: 'move-tmp', baks: 0 }
  const chain = name.match(BAK_CHAIN)
  return chain ? { kind: 'backup', baks: (chain[0].match(BAK_ONE) ?? []).length } : null
}

/** 686 r2 (the agent's r1 #7): where the report may be written: a NEW file, outside every scanned root. Never over a file that
 *  exists (a dry run once replaced a transcript's bytes with the inventory). */
export function reportPathProblem(path, roots) {
  const p = resolve(path)
  if (existsSync(p)) return `${p} already exists; the report is only written to a new file`
  for (const root of roots) if (p === resolve(root) || p.startsWith(resolve(root) + sep)) return `${p} is inside a scanned root (${root}); write the report outside every projects folder`
  return null
}

export function defaultRoots(home = homedir()) {
  const roots = [join(home, '.claude', 'projects')]
  const accounts = join(home, '.claude-accounts')
  if (existsSync(accounts)) for (const id of readdirSync(accounts)) roots.push(join(accounts, id, 'projects'))
  return roots.filter((r) => existsSync(r))
}

/** Every candidate under `roots`: inside a conversation's folder only. Never follows links. */
export function scan(roots, { all = false } = {}) {
  const found = []
  const walk = (dir, root) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const st = lstatSync(path)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) { walk(path, root); continue }
      if (!st.isFile()) continue
      const a = artifactKind(name)
      if (!a) continue
      if (a.kind === 'backup' && !all && a.baks < 2) continue
      found.push({ root, path, relative: relative(root, path), bytes: st.size, nameBytes: Buffer.byteLength(name), ...a })
    }
  }
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const project of readdirSync(root)) {
      const projectDir = join(root, project)
      if (!lstatSync(projectDir).isDirectory()) continue
      for (const entry of readdirSync(projectDir)) {
        const conv = join(projectDir, entry)
        if (CONVERSATION.test(entry) && lstatSync(conv).isDirectory()) walk(conv, root)
      }
    }
  }
  return found
}

/** Moves each candidate under `quarantine/<label of its root>/<relative path>`. Never deletes, never overwrites. */
export function quarantineAll(found, quarantine, roots) {
  const q = resolve(quarantine)
  for (const root of roots) if (q === resolve(root) || q.startsWith(resolve(root) + sep)) throw new Error(`quarantine ${q} is inside a scanned root (${root}); choose a folder outside every projects folder`)
  const moved = [], skipped = []
  for (const f of found) {
    const label = relative(homedir(), f.root).replace(/[\\/]/g, '__') || 'root'
    const to = join(q, label, f.relative)
    if (existsSync(to)) { skipped.push({ ...f, to, why: 'already in quarantine' }); continue }
    try {
      mkdirSync(join(to, '..'), { recursive: true })
      renameSync(f.path, to)
      moved.push({ ...f, to })
    } catch (err) {
      skipped.push({ ...f, to, why: err instanceof Error ? err.message : String(err) })
    }
  }
  return { moved, skipped }
}

function main(argv) {
  const roots = [], opts = { all: false, apply: false, quarantine: null, json: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--root') roots.push(argv[++i])
    else if (a === '--all') opts.all = true
    else if (a === '--apply') opts.apply = true
    else if (a === '--quarantine') opts.quarantine = argv[++i]
    else if (a === '--json') opts.json = argv[++i]
    else { console.error(`unknown argument: ${a}`); process.exit(2) }
  }
  const scanRoots = roots.length ? roots : defaultRoots()
  const found = scan(scanRoots, opts)
  const bytes = found.reduce((n, f) => n + f.bytes, 0)
  for (const f of found) console.log(`${f.kind}\t${f.baks}\t${f.nameBytes}\t${f.bytes}\t${f.path}`)
  console.log(`${found.length} file(s), ${(bytes / 1e6).toFixed(1)} MB, longest name ${Math.max(0, ...found.map((f) => f.nameBytes))} bytes${opts.apply ? '' : ' (dry run: nothing moved)'}`)
  if (opts.json) {
    const problem = reportPathProblem(opts.json, scanRoots)
    if (problem) { console.error(`--json: ${problem}`); process.exit(2) }
    writeFileSync(opts.json, JSON.stringify({ roots: scanRoots, all: opts.all, found }, null, 1), { flag: 'wx' })
  }
  if (!opts.apply) return
  if (!opts.quarantine) { console.error('--apply needs --quarantine <dir>'); process.exit(2) }
  const r = quarantineAll(found, opts.quarantine, scanRoots)
  console.log(`moved ${r.moved.length} to ${resolve(opts.quarantine)}; skipped ${r.skipped.length}`)
  for (const s of r.skipped) console.log(`skipped\t${s.path}\t${s.why}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
