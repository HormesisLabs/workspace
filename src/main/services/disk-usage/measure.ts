/** Runs ONLY in the scratch utility worker. Bounded serial du; never reads file contents except our metadata/config. */
import { lstat, readdir, readFile, mkdir, rename, writeFile, statfs } from 'fs/promises'
import { dirname, join, relative, isAbsolute } from 'path'
import { execFile } from '../scratch-gc/children'
import { diskBudget, diskGrowth, DEFAULT_PROJECT_DISK_BUDGET, type DiskUsageReport, type ProjectDiskUsage } from './model'

export interface DiskUsageInput {
  stateFile: string; volume: string; workerRoots: string[]; sessionRoot: string; archiveRoot: string; transcriptRoots: string[]
  projects: { id: string; name: string; path: string }[]
  aliases: { projectId: string; path: string }[]
  scratch: { path: string; projectId: string | null }[]
  /** Size-only categories: never supplied to a cleanup operation. */
  reportOnlyRoots?: { name: string; path: string }[]
  now?: number
}
const inside = (p: string, root: string) => { const rel = relative(root, p); return rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel) }
const encodeCwd = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-')
const command = (cmd: string, args: string[], timeout = 30000): Promise<string> => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, out) => err ? reject(err) : resolve(String(out)))
})
async function json(path: string): Promise<unknown> {
  const st = await lstat(path)
  if (!st.isFile() || st.size > 4 * 1024 * 1024) throw new Error('not bounded metadata')
  return JSON.parse(await readFile(path, 'utf8'))
}
let inflight: Promise<DiskUsageReport> | null = null
export function measureDiskUsage(input: DiskUsageInput): Promise<DiskUsageReport> {
  return inflight ??= measure(input).finally(() => { inflight = null })
}
async function measure(input: DiskUsageInput): Promise<DiskUsageReport> {
  const now = input.now ?? Date.now(), day = new Date(now).toISOString().slice(0, 10)
  const previous = await json(input.stateFile).catch(() => null) as DiskUsageReport | null
  if (previous?.day === day && Array.isArray(previous.projects) && previous.classes) return previous
  const errors: string[] = [], aliases = [...input.aliases, ...input.projects.map(p => ({ projectId: p.id, path: p.path }))]
  const projects: ProjectDiskUsage[] = []
  for (const p of input.projects) {
    const config = await json(join(p.path, '.hormesis', 'disk-budget.json')).catch(() => null) as { bytes?: number } | null
    const budgetBytes = Number.isSafeInteger(config?.bytes) && config!.bytes! > 0 ? config!.bytes! : DEFAULT_PROJECT_DISK_BUDGET
    projects.push({ id: p.id, name: p.name, budgetBytes, workerTrees: 0, scratch: 0, sessionTemp: 0, bytes: 0, exceeded: false })
  }
  const byId = new Map(projects.map(p => [p.id, p]))
  const sizes = new Map<string, number | null>()
  const size = async (path: string): Promise<number | null> => {
    if (sizes.has(path)) return sizes.get(path)!
    try {
      const st = await lstat(path).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e })
      if (!st) return 0
      if (st.isSymbolicLink()) throw new Error('symlink not measured')
      const out = await command('du', ['-sk', path]); const match = /^(\d+)\s/.exec(out)
      if (!match) throw new Error('unreadable du size')
      const bytes = Number(match[1]) * 1024; sizes.set(path, bytes); return bytes
    } catch { errors.push(`Could not measure ${path}`); sizes.set(path, null); return null }
  }
  const failedLists = new Set<string>()
  const list = async (path: string) => {
    try {
      if (!(await lstat(path)).isDirectory()) throw new Error('not a real directory')
      return await readdir(path, { withFileTypes: true })
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') { errors.push(`Could not list ${path}`); failedLists.add(path) }; return [] }
  }
  const sum = (a: number | null, b: number | null) => a === null || b === null ? null : a + b
  const classes: Record<string, number | null> = { 'Worker trees': 0, 'Registered scratch': 0, 'Session temp': 0, Transcripts: 0, 'Rescue archives': 0 }
  const seenTrees = new Set<string>()
  for (const root of input.workerRoots) {
    for (const project of await list(root)) {
      if (!project.isDirectory()) continue
      for (const record of await list(join(root, project.name))) {
        if (!record.isFile() || !record.name.endsWith('.hw-tree.json')) continue
        const value = await json(join(root, project.name, record.name)).catch(() => null) as { tree?: string; main?: string } | null
        if (!value?.tree || !value.main || !inside(value.tree, root) || seenTrees.has(value.tree)) continue
        seenTrees.add(value.tree)
        const p = input.projects.find(p => p.path === value.main)
        if (p) aliases.push({ projectId: p.id, path: value.tree })
        const bytes = await size(value.tree); classes['Worker trees'] = sum(classes['Worker trees'], bytes)
        if (p) { const row = byId.get(p.id)!; row.workerTrees = sum(row.workerTrees, bytes) }
      }
    }
  }
  const scratchSeen = new Set<string>()
  for (const entry of [...input.scratch].sort((a, b) => a.path.length - b.path.length)) {
    if ([...scratchSeen, ...seenTrees].some(p => inside(entry.path, p))) continue
    scratchSeen.add(entry.path)
    const bytes = await size(entry.path); classes['Registered scratch'] = sum(classes['Registered scratch'], bytes)
    const p = entry.projectId ? byId.get(entry.projectId) : undefined
    if (p) p.scratch = sum(p.scratch, bytes)
  }
  for (const cwd of await list(input.sessionRoot)) {
    if (!cwd.isDirectory()) continue
    const bytes = await size(join(input.sessionRoot, cwd.name)); classes['Session temp'] = sum(classes['Session temp'], bytes)
    const matches = aliases.filter(a => cwd.name === encodeCwd(a.path) || cwd.name.startsWith(encodeCwd(a.path) + '-')).sort((a, b) => b.path.length - a.path.length)
    const best = matches[0]
    if (best && !matches.some(a => a.path.length === best.path.length && a.projectId !== best.projectId)) {
      const p = byId.get(best.projectId); if (p) p.sessionTemp = sum(p.sessionTemp, bytes)
    }
  }
  for (const path of [...new Set(input.transcriptRoots)]) classes.Transcripts = sum(classes.Transcripts, await size(path))
  classes['Rescue archives'] = await size(input.archiveRoot)
  for (const entry of input.reportOnlyRoots ?? []) classes[entry.name] = await size(entry.path)
  if ([...failedLists].some(path => input.workerRoots.some(root => inside(path, root)))) {
    classes['Worker trees'] = null; for (const p of projects) p.workerTrees = null
  }
  if (failedLists.has(input.sessionRoot)) { classes['Session temp'] = null; for (const p of projects) p.sessionTemp = null }
  for (const p of projects) Object.assign(p, diskBudget({ workerTrees: p.workerTrees, scratch: p.scratch, sessionTemp: p.sessionTemp }, p.budgetBytes))
  const disk = await statfs(input.volume).catch(() => null)
  let swapBytes: number | null = null
  if (process.platform === 'darwin') {
    const out = await command('sysctl', ['-n', 'vm.swapusage']).catch(() => '')
    const m = /used\s*=\s*([\d.]+)([MG])/.exec(out)
    if (m) swapBytes = Number(m[1]) * (m[2] === 'G' ? 1024 ** 3 : 1024 ** 2)
  }
  let snapshotBytes: number | null = null
  let snapshotNote = 'APFS snapshot size unavailable on this volume.'
  if (process.platform === 'darwin') {
    const snapshots = await command('tmutil', ['listlocalsnapshots', input.volume]).catch(() => null)
    if (snapshots !== null && snapshots.includes('Snapshots for volume')) {
      const count = snapshots.split('\n').filter(line => /^com\.apple\./.test(line.trim())).length
      if (count === 0) { snapshotBytes = 0; snapshotNote = 'No Time Machine local snapshots reported.' }
      else snapshotNote = `${count} Time Machine local snapshots; exclusive bytes unavailable because APFS shares blocks.`
    }
  }
  const report: DiskUsageReport = {
    day, at: now, classes, projects, errors, freeBytes: disk ? disk.bavail * disk.bsize : null, swapBytes,
    snapshotBytes, snapshotNote,
    growers: diskGrowth({ day, classes }, previous), baselineDay: previous && Date.parse(day) - Date.parse(previous.day) === 86400000 ? previous.day : null,
  }
  await mkdir(dirname(input.stateFile), { recursive: true })
  await writeFile(input.stateFile + '.tmp', JSON.stringify(report), { mode: 0o600 })
  await rename(input.stateFile + '.tmp', input.stateFile)
  return report
}
