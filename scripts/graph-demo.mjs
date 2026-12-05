// Read-only visual demo in an isolated packaged workspace. No agent processes.
import { _electron as electron } from 'playwright'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const scratch = await mkdtemp(join(tmpdir(), 'hormesis-graph-demo-'))
let app
const task = (agent, brief, state, report, extra = {}) => ({ agent, brief, state, attempts: 0, latestReport: report, reportAt: report ? Date.now() : undefined, ...extra })
const runs = [
  { runId: 'demo-parallel', graph: 'DEMO · BirdBite queue investigation', nodes: {
    queue_evidence: task('codex', 'Trace duplicate deliveries for job 42 and capture a reproducible example.', 'passed', 'Duplicate delivery reproduced after a worker timeout. Evidence saved in the incident report.'),
    retry_audit: task('claude', 'Inspect retry ownership and lease expiry independently.', 'running', 'Reviewing lease renewal against the retry scheduler. One ownership race identified.'),
    implement: task('codex', 'Implement the smallest repair supported by both investigations.', 'pending'),
    verify: task('claude', 'Reproduce the incident against the patch and run the queue regression checks.', 'pending'),
  }, edges: { queue_evidence: [], retry_audit: [], implement: ['queue_evidence', 'retry_audit'], verify: ['implement'] }, verifies: { verify: 'implement' } },
  { runId: 'demo-retry', graph: 'DEMO · Repair and verification retry', nodes: {
    implement: task('codex', 'Repair worker ownership without changing retry timing.', 'running', 'Added the missing ownership check. Now covering worker-crash recovery.', { attempts: 1, lastVerdict: 'The first patch did not cover a crash between claim and acknowledgement.', latestPrompt: 'Repair the crash-recovery case identified by review; add a meaningful regression test.', promptAt: Date.now() }),
    verify: task('claude', 'Check that duplicate work and lost work are both prevented.', 'pending', 'Rejected attempt one: crash recovery was not covered.', { lastVerdict: 'FAIL — missing crash-recovery coverage' }),
  }, edges: { implement: [], verify: ['implement'] }, verifies: { verify: 'implement' } },
  { runId: 'demo-question', graph: 'DEMO · Waiting for a business decision', nodes: {
    research: task('claude', 'Compare onboarding options and recommend the next experiment.', 'passed', 'Two viable approaches: shorter onboarding or better in-flow guidance.'),
    plan: task('codex', 'Turn the recommendation into a measurable experiment plan.', 'running', 'Should the experiment optimize activation rate or reduce support requests?', { agentState: 'awaiting', latestPrompt: 'Prepare an experiment proposal. Ask for the success metric if it is unspecified.', promptAt: Date.now() }),
    review: task('claude', 'Review the plan against the selected business outcome.', 'pending'),
  }, edges: { research: [], plan: ['research'], review: ['plan'] }, verifies: { review: 'plan' } },
  { runId: 'demo-support', graph: 'DEMO · Support triage → verified response', nodes: {
    triage: task('claude', 'Preset: use the support playbook. Never promise refunds outside policy. Classify the request and remove personal data from reports.', 'passed', 'Customer cannot finish onboarding; classified as a product issue rather than billing.', { cwd: 'support' }),
    investigate: task('codex', 'Preset: use the onboarding runbook and staging logs. Keep production read-only. Reproduce the reported failure.', 'running', 'Reproduced a validation error in the staging signup form.', { latestPrompt: 'Investigate ticket DEMO-104 using the support playbook. Capture a minimal reproduction.', promptAt: Date.now(), cwd: 'app', gate: 'npm run test:onboarding' }),
    reply: task('claude', 'Write a clear response with a workaround supported by the investigation.', 'pending'),
    review: task('codex', 'Verify the workaround and check that the response contains no unsupported claims.', 'pending'),
  }, edges: { triage: [], investigate: ['triage'], reply: ['investigate'], review: ['reply'] }, verifies: { review: 'reply' } },
  { runId: 'demo-content', graph: 'DEMO · Research → campaign → editorial review', nodes: {
    research: task('claude', 'Preset: use approved product facts and cite evidence. Identify one customer problem for this campaign.', 'passed', 'Selected onboarding friction as the campaign topic; linked three customer observations.'),
    draft: task('claude', 'Preset: follow the brand voice. Draft an email and landing-page outline. Do not publish.', 'running', 'Drafting two headlines and a concise onboarding story.', { latestPrompt: 'Create draft campaign copy from the approved research. Mark claims that still need evidence.', promptAt: Date.now(), cwd: 'marketing' }),
    fact_check: task('codex', 'Check every product claim against approved facts and flag unsupported metrics.', 'pending'),
  }, edges: { research: [], draft: ['research'], fact_check: ['draft'] }, verifies: { fact_check: 'draft' } },
  { runId: 'demo-release', graph: 'DEMO · Release readiness — completed history', finished: { ok: true, at: Date.now() - 3600000 }, nodes: {
    test: task('codex', 'Run the acceptance suite and attach test evidence. Do not deploy.', 'passed', 'Acceptance checks passed, including crash recovery and session restoration.', { gate: 'npm test' }),
    review: task('claude', 'Review the release diff and test evidence. Confirm any remaining risks.', 'passed', 'PASS — release criteria met. Manual installation remains a separate action.'),
  }, edges: { test: [], review: ['test'] }, verifies: { review: 'test' } },
].map(r => ({ ...r, root: scratch, domainId: null, graphId: join(scratch, '.hormesis/graphs', r.runId + '.json'), startedAt: Date.now(), version: 'demo-v1' }))
runs.push({ ...runs[0], runId: 'demo-parallel-history', startedAt: Date.now() - 86400000, finished: { ok: true, at: Date.now() - 86000000 }, version: 'demo-v0', nodes: Object.fromEntries(Object.entries(runs[0].nodes).map(([id, node]) => [id, { ...node, state: 'passed', latestReport: 'Previous investigation completed and verified.' }])) })
runs[0].children = [{ runId: runs[1].runId, graph: runs[1].graph }]
runs[1].parentRunId = runs[0].runId
runs[1].parentNodeId = 'implement'
try {
  await mkdir(join(scratch, '.hormesis/graphs'), { recursive: true })
  for (const r of runs) await writeFile(r.graphId, JSON.stringify({ name: r.graph, nodes: Object.fromEntries(Object.entries(r.nodes).map(([id, n]) => [id, { agent: n.agent, brief: n.brief, needs: r.edges[id], ...(r.verifies[id] ? { verifies: r.verifies[id] } : {}) }])) }))
  app = await electron.launch({ executablePath: join(resolve(process.argv[2]), 'Contents/MacOS/Hormesis Workspace'), cwd: scratch,
    env: { ...process.env, HORMESIS_E2E: '1', HORMESIS_USERDATA_OVERRIDE: join(scratch, 'data'), HORMESIS_DISABLE_API_SERVER: '1', HORMESIS_OPEN_DEVTOOLS: '0' }, timeout: 30000 })
  await app.evaluate(({ ipcMain, BrowserWindow, app }, runs) => {
    ipcMain.removeHandler('graph:status')
    ipcMain.handle('graph:status', (_event, params) => ({ runs: params?.runId ? runs.find(r => r.runId === params.runId) ?? null : runs }))
    ipcMain.removeHandler('graph:run')
    ipcMain.handle('graph:run', () => ({ errors: ['This is a read-only visual demo. Switch to your normal workspace to run agents.'] }))
    ipcMain.removeHandler('graph:stop')
    ipcMain.handle('graph:stop', () => ({ stopped: false }))
    for (const win of BrowserWindow.getAllWindows()) win.setTitle('Hormesis ' + app.getVersion() + ' — isolated graph demo')
  }, runs)
  const page = await app.firstWindow()
  await page.waitForFunction(() => !!window.workspace?.graph)
  await page.evaluate(() => localStorage.setItem('workspace.onboarded.v2', 'true'))
  await page.reload()
  await page.getByText('Projects', { exact: true }).first().waitFor()
  await page.evaluate(async root => {
    const project = await window.workspace.createDomain({ name: 'DEMO — simulated graph activity', projectPath: root })
    const tab = await window.workspace.tabs.createViewPane({ viewKind: 'agent-graph', domainId: project.id, cwd: root, title: 'Graph examples', initialState: { runId: 'demo-parallel' } })
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: project.id, tabId: tab.id } }))
  }, scratch)
  await page.getByRole('combobox', { name: 'Selected run' }).waitFor()
  const chooseRun = async id => {
    await page.getByRole('combobox', { name: 'Selected run' }).click()
    await page.locator(`[role=option][data-value="${id}"]`).click()
  }
  for (const r of runs) {
    await page.getByRole('button', { name: 'All graphs', exact: true }).click()
    await page.getByRole('button', { name: new RegExp(r.graph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.*active') }).last().click()
    await chooseRun(r.runId)
    const node = page.getByRole('button', { name: new RegExp('^' + Object.keys(r.nodes)[0] + ':') })
    const surface = page.getByRole('group', { name: 'Graph navigation' })
    await node.scrollIntoViewIfNeeded()
    await page.waitForTimeout(200)
    await node.click()
    await page.waitForTimeout(200)
    const graphBounds = await surface.boundingBox()
    const detailsBounds = await page.getByRole('complementary', { name: 'Node inspector' }).boundingBox()
    if (!graphBounds || !detailsBounds || graphBounds.y + graphBounds.height > detailsBounds.y + 1) throw new Error('Details overlap the graph')
    const frame = page.getByRole('region', { name: /canvas$/ })
    const before = await frame.boundingBox()
    await page.getByRole('button', { name: 'Results', exact: true }).click()
    const after = await frame.boundingBox()
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('Details tab changed outer graph geometry')
    await page.getByRole('button', { name: 'Close inspector' }).click()
    await page.screenshot({ path: join('/private/tmp', r.runId + '.png') })
  }
  await page.getByRole('button', { name: 'All graphs', exact: true }).click()
  await page.getByRole('button', { name: /DEMO · BirdBite queue investigation.*active/ }).last().click()
  await page.getByRole('button', { name: 'Workflow', exact: true }).click()
  await page.getByRole('button', { name: 'All graphs', exact: true }).scrollIntoViewIfNeeded()
  const expandProject = page.getByTitle('Show 1 tab', { exact: true })
  if (await expandProject.count()) await expandProject.click()
  await page.getByRole('button', { name: 'Expand workflow DEMO · Research → campaign → editorial review', exact: true }).click()
  const graphRow = page.getByTitle(runs[0].graphId, { exact: true })
  if (await graphRow.getAttribute('aria-current') !== 'page') throw new Error('Workflow selection missing from sidebar')
  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  await chooseRun('demo-parallel-history')
  const historyRow = page.getByTitle('Graph run demo-parallel-history', { exact: true })
  await historyRow.waitFor()
  await page.waitForFunction(() => document.querySelector('[title="Graph run demo-parallel-history"]')?.getAttribute('aria-current') === 'page')
  await graphRow.click()
  await page.waitForFunction(path => document.querySelector(`[title="${path}"]`)?.getAttribute('aria-current') === 'page', runs[0].graphId)
  const overview = page.getByRole('button', { name: 'Open graphs for DEMO — simulated graph activity', exact: true })
  await overview.click()
  await page.getByRole('textbox', { name: 'Search graphs' }).waitFor()
  if (await overview.getAttribute('aria-current') !== 'page') throw new Error('Overview selection missing')
  await graphRow.click()
  await page.getByRole('button', { name: 'Workflow', exact: true }).click()
  await page.waitForTimeout(250)
  await page.screenshot({ path: '/private/tmp/demo-workflow-design.png' })
  await page.getByRole('button', { name: 'Overview', exact: true }).click()
  await chooseRun('demo-parallel')
  await page.waitForTimeout(250)
  const selector = page.getByRole('combobox', { name: 'Selected run' })
  const selectedLabel = await selector.locator('[data-select-label]').textContent()
  if (!/^Run \d+ ·/.test(selectedLabel ?? '')) throw new Error('Unreadable selected run label: ' + selectedLabel)
  const windowBounds = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const bounds = win.getBounds()
    win.setSize(1000, 850)
    return bounds
  })
  await page.waitForTimeout(300)
  const fits = await selector.evaluate(el => {
    const box = el.getBoundingClientRect()
    const parent = el.parentElement.getBoundingClientRect()
    const style = getComputedStyle(el)
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    ctx.font = style.font
    return box.left >= parent.left && box.right <= parent.right + 1 &&
      ctx.measureText(el.querySelector('[data-select-label]').textContent).width + 48 <= box.width
  })
  if (!fits) throw new Error('Selected run label does not fit the narrow preview')
  await page.screenshot({ path: '/private/tmp/demo-narrow-run.png' })
  await app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), windowBounds)
  await page.waitForTimeout(300)
  await page.screenshot({ path: '/private/tmp/demo-current-run.png' })
  await selector.click()
  await page.getByRole('listbox', { name: 'Selected run' }).waitFor()
  await page.screenshot({ path: '/private/tmp/demo-run-dropdown.png' })
  await selector.press('Escape')
  await page.getByRole('button', { name: /^retry_audit:/ }).click()
  await page.waitForTimeout(250)
  const inspectorFits = await page.getByRole('complementary', { name: 'Node inspector' }).evaluate(el => {
    const box = el.getBoundingClientRect()
    let viewport = el.parentElement
    while (viewport && !['auto', 'scroll'].includes(getComputedStyle(viewport).overflowY)) viewport = viewport.parentElement
    // The inspector itself scrolls, so locate the surrounding graph page.
    while (viewport && viewport.closest('[aria-label$=" canvas"]')) viewport = viewport.parentElement
    const limit = viewport?.getBoundingClientRect().bottom ?? innerHeight
    return box.top >= 0 && box.bottom <= limit && box.height >= 100
  })
  if (!inspectorFits) throw new Error('Agent details are outside the visible viewport')
  await page.waitForTimeout(200)
  await page.screenshot({ path: '/private/tmp/demo-agent-detail.png' })
  await page.getByRole('button', { name: 'Expand agent', exact: true }).click()
  await page.getByRole('heading', { name: 'Base prompt', exact: true }).waitFor()
  await page.screenshot({ path: '/private/tmp/demo-agent-expanded.png' })
  await page.getByRole('button', { name: 'Collapse agent', exact: true }).click()
  await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.show(); win.focus() })
  console.log(JSON.stringify({ demo: 'ready', examples: runs.map(r => r.graph), screenshots: runs.map(r => '/private/tmp/' + r.runId + '.png'), isolatedData: scratch }))
  await new Promise(resolve => app.process().once('exit', resolve))
} finally {
  if (app && app.process().exitCode === null) await app.close()
  await rm(scratch, { recursive: true, force: true })
}
