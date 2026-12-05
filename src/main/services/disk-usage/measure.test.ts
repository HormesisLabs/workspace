import { hermeticEnv } from '../../../shared/hermetic-env'
import { expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'
import { measureDiskUsage, type DiskUsageInput } from './measure'

it.skipIf(process.platform === 'win32')('measures all three project classes once, persists yesterday and uses the project budget', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hw-534-usage-'))
  const project = join(root, 'project'), tree = join(root, 'trees', 'p', 'worker'), scratch = join(root, 'scratch'), sessionRoot = join(root, 'sessions')
  const session = join(sessionRoot, project.replace(/[^a-zA-Z0-9]/g, '-'), 'session')
  try {
    for (const dir of [join(project, '.hormesis'), tree, join(scratch, 'nested'), session]) await mkdir(dir, { recursive: true })
    for (const dir of [tree, scratch, session]) await writeFile(join(dir, 'synthetic'), 'x'.repeat(8192))
    await writeFile(tree + '.hw-tree.json', JSON.stringify({ tree, main: project }))
    await writeFile(join(project, '.hormesis', 'disk-budget.json'), JSON.stringify({ bytes: 1 }))
    const input: DiskUsageInput = { stateFile: join(root, 'state.json'), volume: root, workerRoots: [join(root, 'trees')], sessionRoot, archiveRoot: join(root, 'archive'), transcriptRoots: [], projects: [{ id: 'p', name: 'Example', path: project }], aliases: [], scratch: [{ path: scratch, projectId: 'p' }, { path: join(scratch, 'nested'), projectId: 'p' }], now: Date.parse('2026-10-28T12:00:00Z') }
    const docker = join(root, 'external-docker')
    await mkdir(docker)
    await writeFile(join(docker, 'personal-data'), 'keep me')
    input.reportOnlyRoots = [{ name: 'Docker', path: docker }]
    const report = await measureDiskUsage(input)
    const du = (path: string) => Number(execFileSync('du', ['-sk', path], { encoding: 'utf8', env: hermeticEnv(process.env) }).split(/\s/)[0]) * 1024
    expect(report.classes.Docker).toBe(du(docker))
    expect(await readFile(join(docker, 'personal-data'), 'utf8')).toBe('keep me')
    expect(report.projects[0]).toMatchObject({ workerTrees: du(tree), scratch: du(scratch), sessionTemp: du(join(sessionRoot, project.replace(/[^a-zA-Z0-9]/g, '-'))), exceeded: true, budgetBytes: 1 })
    await writeFile(join(tree, 'growth'), 'x'.repeat(1024 * 1024))
    expect((await measureDiskUsage(input)).at).toBe(report.at)
    const next = await measureDiskUsage({ ...input, now: input.now! + 86400000 })
    expect(next.baselineDay).toBe('2026-10-28')
    expect(next.growers.some(g => g.name === 'Worker trees' && g.bytes > 0)).toBe(true)
  } finally { await rm(root, { recursive: true, force: true }) }
})
