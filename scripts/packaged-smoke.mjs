// Usage: node scripts/packaged-smoke.mjs '/path/to/Hormesis Workspace.app'
// Launches the packaged binary with isolated data and integrations disabled.
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { bundleFeatures, expectedTools, importTs, serveFeatures } from './packaged-smoke-features.mjs'

const bundle = resolve(process.argv[2])
const repo = resolve(import.meta.dirname, '..')
const scratch = await mkdtemp(join(tmpdir(), 'hormesis-packaged-smoke-'))
let app
const client = new Client({ name: 'packaged-smoke', version: '1.0.0' })
const stubs = []
// S1 (358): the flags this bundle ships, read from its own main code (packaged-smoke-features.mjs). The MCP asserts
// below follow them: a founder bundle offers its graph tools, a public one must not.
const features = bundleFeatures(bundle)
console.log('bundle flags:', JSON.stringify(features))
/** The bundled MCP server's tool names, with /api/features answering `flags` (a stub: the app's API server is off). */
const offeredTools = async (flags, keep) => {
  const stub = await serveFeatures(flags)
  stubs.push(stub)
  const c = keep ?? new Client({ name: 'packaged-smoke-flags', version: '1.0.0' })
  await c.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(bundle, 'Contents', 'Resources', 'app.asar.unpacked', 'dist', 'mcp-server', 'server.js')],
    cwd: scratch,
    env: { HORMESIS_WORKSPACE_API: stub.url },
    stderr: 'pipe',
  }))
  const { tools } = await c.listTools()
  if (!keep) await c.close()
  return tools
}
try {
  const root = join(scratch, 'project')
  await mkdir(join(root, '.hormesis', 'graphs'), { recursive: true })
  await writeFile(join(root, '.hormesis', 'graphs', 'smoke.json'), JSON.stringify({
    name: 'Smoke graph', params: { task: {} }, nodes: {
      implement: { agent: 'codex', brief: '{{task}}' },
      verify: { agent: 'claude', brief: 'Review', verifies: 'implement', gate: 'true' },
    },
  }))
  await mkdir(join(scratch, 'data'))
  await writeFile(join(scratch, 'data', 'agent-interactions.json'), JSON.stringify({ version: 1, items: [{
    id: 'demo-review', at: Date.now(), updatedAt: Date.now(), kind: 'review', status: 'delivered', truncated: false,
    source: { sessionId: 'demo-source', projectId: 'demo-workspace', title: 'DEMO · Workspace lead' },
    target: { sessionId: 'demo-target', projectId: 'demo-birdbite', title: 'DEMO · BirdBite lead' },
    text: 'SIMULATED HANDOFF: independently verify the queue fix and return evidence.',
  }] }))
  app = await electron.launch({
    executablePath: join(bundle, 'Contents', 'MacOS', 'Hormesis Workspace'),
    // Never the founder's login keychain: the isolated profile gets a mock one (as the 356/357 rig copies did).
    args: ['--use-mock-keychain'],
    cwd: scratch,
    env: { ...process.env, HORMESIS_E2E: '1', HORMESIS_USERDATA_OVERRIDE: join(scratch, 'data'),
      HORMESIS_DISABLE_API_SERVER: '1', HORMESIS_OPEN_DEVTOOLS: '0' },
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  await page.waitForFunction(() => !!window.workspace?.graph)
  await page.evaluate(() => localStorage.setItem('workspace.onboarded.v2', 'true'))
  await page.reload()
  await page.getByText('Projects', { exact: true }).first().waitFor({ timeout: 15000 })
  const result = await page.evaluate(async root => ({
    library: await window.workspace.graph.list({ root }),
    missing: await window.workspace.graph.run({ root, graph: 'smoke' }),
    empty: await window.workspace.graph.run({ root, graph: 'smoke', params: { task: ' ' } }),
    status: await window.workspace.graph.status(),
    stop: await window.workspace.graph.stop({ runId: 'absent' }),
  }), root)
  assert.equal(result.library.disabled, undefined)
  assert.equal(result.library.graphs[0].graph.name, 'Smoke graph')
  assert.deepEqual(result.library.graphs[0].errors, [])
  assert.match(result.missing.errors.join(), /missing required param/)
  assert.match(result.empty.errors.join(), /must not be empty/)
  assert.deepEqual(result.status.runs, [])
  assert.equal(result.stop.stopped, false)
  assert.deepEqual(errors, [])
  // Fixture only for the external issue provider. Creation, navigation,
  // rendering and graph persistence use the packaged app's real IPC paths.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('issues:list')
    ipcMain.handle('issues:list', () => ({ ok: true, provider: 'github', repo: 'hormesis/smoke-fixture', issues: [{
      number: 41, title: 'Keep keyboard focus while agents work', state: 'open',
      body: '### Acceptance criteria\n\n- Renaming keeps your typed draft.\n- Background workers do not select another tab.\n- Review the regression tests.',
      labels: [{ name: 'bug', color: 'd73a4a' }, { name: 'workspace', color: '7e57c2' }],
      assignees: [], author: 'fixture', updatedAt: new Date().toISOString(),
      url: 'https://github.com/hormesis/smoke-fixture/issues/41',
    }] }))
    ipcMain.removeHandler('issues:current-user')
    ipcMain.handle('issues:current-user', () => null)
  })
  const fixtureProjectId = await page.evaluate(async root => {
    const domain = await window.workspace.createDomain({ name: 'Graph smoke fixture', projectPath: root })
    const tab = await window.workspace.tabs.createViewPane({ viewKind: 'issues', domainId: domain.id, cwd: root,
      title: 'Project issues', initialState: { projectId: domain.id } })
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: domain.id, tabId: tab.id } }))
    return domain.id
  }, root)
  await page.getByText('Keep keyboard focus while agents work', { exact: true }).click()
  await page.getByRole('button', { name: 'Create graph', exact: true }).waitFor()
  await page.screenshot({ path: join(tmpdir(), 'hormesis-issues-smoke.png') })
  await page.getByRole('button', { name: 'Create graph', exact: true }).click()
  await page.getByText('New workflow from template', { exact: true }).waitFor()
  await page.getByText(/#41 · Keep keyboard focus while agents work/).first().waitFor()
  const created = await page.evaluate(root => window.workspace.graph.list({ root }), root)
  assert.ok(created.graphs.some(g => g.graph?.params?.task?.default?.includes('/issues/41')))
  await page.screenshot({ path: join(tmpdir(), 'hormesis-graphs-smoke.png') })
  await page.getByRole('button', { name: /#41 · Keep keyboard focus while agents work/ }).last().click()
  const canvas = page.getByRole('region', { name: /#41 .* canvas/ })
  await canvas.getByRole('button', { name: 'Expand canvas' }).click()
  await canvas.getByRole('button', { name: /^work:/ }).click()
  await canvas.getByRole('complementary', { name: 'Node inspector' }).waitFor()
  assert.ok(await canvas.locator('[data-edge]').count() > 0)
  const beforeZoom = await canvas.getByLabel('Canvas zoom').textContent()
  await canvas.getByRole('button', { name: 'Zoom in' }).click()
  assert.notEqual(await canvas.getByLabel('Canvas zoom').textContent(), beforeZoom)
  const beforeWheel = await canvas.getByLabel('Canvas zoom').textContent()
  await canvas.getByRole('group', { name: 'Graph navigation' }).hover({ position: { x: 30, y: 30 } })
  await page.mouse.wheel(0, 200)
  await page.waitForFunction(({ label, previous }) => {
    const view = [...document.querySelectorAll('section[aria-label]')].find(el => el.getAttribute('aria-label') === label)
    return view?.querySelector('[aria-label="Canvas zoom"]')?.textContent !== previous
  }, { label: await canvas.getAttribute('aria-label'), previous: beforeWheel })
  await canvas.getByRole('button', { name: 'Fit', exact: true }).click()
  // Real pointer capture/dragging cannot be established by DOM-only tests.
  const workNode = canvas.getByRole('button', { name: /^work:/ })
  const summaryBounds = await workNode.evaluate(node => {
    const summary = node.querySelector('[data-node-summary]')
    const a = node.getBoundingClientRect(), b = summary.getBoundingClientRect()
    return { contained: b.left >= a.left && b.right <= a.right && b.bottom <= a.bottom,
      clipped: getComputedStyle(summary).overflow === 'hidden', lines: getComputedStyle(summary).webkitLineClamp }
  })
  assert.deepEqual(summaryBounds, { contained: true, clipped: true, lines: '3' })
  await canvas.getByRole('button', { name: 'Close inspector' }).click()
  // Closing the split resizes the canvas asynchronously; drag only after its
  // geometry settles, rather than capturing coordinates from the old split.
  await workNode.evaluate(async node => {
    let prior = '', stable = 0
    for (let i = 0; i < 60 && stable < 4; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const r = node.getBoundingClientRect()
      const next = JSON.stringify([r.x, r.y, r.width, r.height])
      stable = next === prior ? stable + 1 : 0
      prior = next
    }
  })
  const before = await workNode.boundingBox()
  assert.ok(before)
  await page.mouse.move(before.x + 30, before.y + 30)
  await page.mouse.down()
  await page.mouse.move(before.x + 95, before.y + 75, { steps: 8 })
  await page.mouse.up()
  await workNode.evaluate(async (node, x) => {
    for (let i = 0; i < 30 && Math.abs(node.getBoundingClientRect().x - x) <= 40; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
  }, before.x)
  const after = await workNode.boundingBox()
  assert.ok(after && Math.abs(after.x - before.x) > 40, JSON.stringify({ before, after }))
  assert.equal(await canvas.getByRole('button', { name: 'Close inspector' }).count(), 0)
  await page.screenshot({ path: join(tmpdir(), 'hormesis-canvas-smoke.png') })
  await canvas.getByRole('button', { name: 'Collapse canvas' }).click()
  assert.deepEqual(errors, [])
  // The bundled MCP server with /api/features answering as this bundle's app would. Since RC F3 a server that cannot
  // read the flags hides every public-off family, so the old dead API (127.0.0.1:1) made a founder bundle's graph tools
  // look missing. Exact by family (mcp-server/tool-features.ts): every tool the server has with all flags on, less the
  // families this bundle switches off; then the same for the public build's flags (src/shared/feature-flags.ts as
  // committed; the server is the same file in both builds, only the app's answer differs).
  const tools = await offeredTools(features, client)
  const names = tools.map(tool => tool.name).sort()
  const { featureOfTool } = await importTs(join(repo, 'mcp-server', 'tool-features.ts'))
  const allOn = (await offeredTools(Object.fromEntries(Object.keys(features).map(k => [k, true])))).map(tool => tool.name)
  assert.deepEqual(names, expectedTools(allOn, features, featureOfTool), 'MCP tools must follow this bundle\'s flags')
  assert.ok(names.includes('workspace.getCurrentProject'))
  const graphTools = flags => flags.filter(name => /^workspace\.graph\./.test(name))
  if (features.agentGraphs) assert.ok(names.includes('workspace.graph.templates'), 'graph tools on: workspace.graph.templates offered')
  else assert.deepEqual(graphTools(names), [], 'graph tools off: no workspace.graph.* offered')
  const publicFlags = { ...(await importTs(join(repo, 'src', 'shared', 'feature-flags.ts'))).FEATURES }
  const publicNames = (await offeredTools(publicFlags)).map(tool => tool.name).sort()
  assert.deepEqual(publicNames, expectedTools(allOn, publicFlags, featureOfTool), 'MCP tools must follow the public flags')
  if (publicFlags.agentGraphs) assert.ok(publicNames.includes('workspace.graph.templates'), 'public flags: graph tools on')
  else assert.deepEqual(graphTools(publicNames), [], 'public flags: no workspace.graph.* offered')
  const mcpFlags = { offered: names.length, graph: graphTools(names).length, publicOffered: publicNames.length, publicGraph: graphTools(publicNames).length,
    publicAbsent: allOn.filter(name => !publicNames.includes(name)).length }
  console.log('mcp tools by flags:', JSON.stringify(mcpFlags))
  for (const stub of stubs) assert.deepEqual(stub.hits, [], 'the MCP server asked the stub only for /api/features')
  // Deterministic activity fixture, rendered through the real polling/view UI.
  await app.evaluate(({ ipcMain }, root) => {
    ipcMain.removeHandler('graph:status')
    ipcMain.handle('graph:status', () => ({ runs: [{ root, runId: 'smoke-live-run', graph: 'Queue investigation', edges: { investigate: [], verify: ['investigate'] }, verifies: { verify: 'investigate' }, nodes: {
      investigate: { state: 'running', attempts: 0, agent: 'claude', brief: 'Investigate duplicate queue deliveries and record reproduction evidence.', latestPrompt: 'Inspect job 42 and report the cause before changing production.', promptAt: Date.now(), latestReport: 'Reproduced duplicate delivery after a worker timeout. Checking retry ownership.', reportAt: Date.now() },
      verify: { state: 'pending', attempts: 0, agent: 'codex', brief: 'Independently verify the reproduction and proposed repair.' },
    } }] }))
  }, root)
  await page.getByRole('button', { name: 'All graphs', exact: true }).click()
  await page.getByRole('button', { name: /Queue investigation.*scheduling/ }).last().click()
  const liveCanvas = page.getByRole('region', { name: 'Queue investigation canvas' })
  const toolbar = page.locator('[aria-label="Graph toolbar"]')
  await toolbar.waitFor()
  const controlsBounds = await toolbar.boundingBox()
  const canvasBounds = await liveCanvas.boundingBox()
  assert.ok(controlsBounds && canvasBounds && canvasBounds.y - controlsBounds.y < 140,
    'Run controls should not push the canvas down behind stacked navigation rows')
  // The inline canvas must consume the pane's remaining height, including on
  // tall windows where the former 620px cap left a large unused region.
  await page.waitForFunction(() => {
    const surface = document.querySelector('section[aria-label$=" canvas"]')
    if (!surface) return false
    let viewport = surface.parentElement
    while (viewport && !['auto', 'scroll'].includes(getComputedStyle(viewport).overflowY)) viewport = viewport.parentElement
    if (!viewport) return false
    const rect = surface.getBoundingClientRect(), bounds = viewport.getBoundingClientRect()
    const top = (rect.top - bounds.top) * viewport.clientHeight / bounds.height + viewport.scrollTop
    return Math.abs(surface.offsetHeight - Math.max(360, viewport.clientHeight - top - 16)) < 2
  })
  await liveCanvas.getByRole('button', { name: 'investigate: Working' }).click()
  await liveCanvas.getByRole('button', { name: 'Prompt', exact: true }).click()
  await page.screenshot({ path: join(tmpdir(), 'hormesis-graph-transparency.png') })
  assert.equal(await page.getByRole('region', { name: /canvas$/ }).count(), 1)
  await liveCanvas.getByRole('button', { name: 'Close inspector', exact: true }).click()
  const priorBounds = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0], bounds = win.getBounds()
    win.setBounds({ width: 980, height: 1150 })
    return bounds
  })
  await app.evaluate(({ ipcMain }, root) => {
    ipcMain.removeHandler('graph:status')
    const names = ['grouping', 'model_contract', 'rendering']
    const nodes = {}, edges = {}, verifies = {}
    for (const name of names) {
      for (const id of [name, `${name}_review`]) nodes[id] = { state: 'passed', attempts: 0, agent: 'claude', paneId: id, liveAgentState: 'idle', latestReport: 'The independent review passed. Checked the implementation against the acceptance criteria and confirmed the focused regression evidence.', reportAt: Date.now() }
      edges[`${name}_review`] = [name]
      verifies[`${name}_review`] = name
    }
    ipcMain.handle('graph:status', () => ({ runs: [{ root, runId: 'smoke-live-run', graph: 'Queue investigation', activityCheckedAt: Date.now(), finished: { ok: true, reason: 'completed', at: Date.now() }, nodes, edges, verifies }] }))
  }, root)
  await page.getByRole('button', { name: 'Check activity', exact: true }).click()
  await liveCanvas.getByRole('button', { name: 'grouping: Passed', exact: true }).waitFor()
  await page.waitForFunction(() => {
    const card = document.querySelector('[aria-label="grouping: Passed"]')
    const world = document.querySelector('[data-testid="canvas-world"]')
    if (!card || !world) return false
    const zoom = new DOMMatrix(getComputedStyle(world).transform).a
    return zoom >= .9 && card.getBoundingClientRect().top - world.parentElement.getBoundingClientRect().top < 60
  })
  await page.screenshot({ path: join(tmpdir(), 'hormesis-graph-readable.png') })
  await app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), priorBounds)

  const approvalPrefs = await page.evaluate(async () => {
    const initial = (await window.workspace.settings.get()).general.codexAutoReview
    await window.workspace.settings.setCodexAutoReview(false)
    const disabled = (await window.workspace.settings.get()).general.codexAutoReview
    await window.workspace.settings.setCodexAutoReview(true)
    return { initial, disabled }
  })
  assert.deepEqual(approvalPrefs, { initial: true, disabled: false })
  // Durable memory through the packaged IPC service and real renderer.
  const memoryFixture = await page.evaluate(async projectId => {
    const call = (action, params = {}) => window.workspace.memory.request({ action, params })
    const space = await call('createSpace', { name: 'DEMO · Shared business knowledge' })
    const proposal = await call('propose', { spaceId: space.id, baseVersion: 0, title: 'Support escalation', content: 'Escalate unresolved account access failures to the account owner.', kind: 'procedure', sources: ['demo:verified-run-1'], author: 'demo-worker', reason: 'Verified operating procedure' })
    const pending = await call('list', { spaceId: space.id })
    await call('review', { proposalId: proposal.id, decision: 'accept', reviewer: 'demo-reviewer', note: 'Checked the example source' })
    const role = await call('saveRole', { name: 'Support specialist', instructions: 'Use approved procedures and keep hypotheses explicit.', spaceIds: [space.id], essentialIds: [proposal.recordId], baseVersion: 0 })
    const context = await call('prepareContext', { roleId: role.id, task: 'Investigate account access failure' })
    const tab = await window.workspace.tabs.createViewPane({ viewKind: 'memory', domainId: projectId, title: 'Memory demo' })
    window.dispatchEvent(new CustomEvent('workspace-navigate', { detail: { domainId: projectId, tabId: tab.id } }))
    await window.workspace.settings.setAgentApproval('claude', 'never')
    await window.workspace.settings.setAgentApproval('codex', 'never')
    const policies = (await window.workspace.settings.get()).general.agentApprovals
    return { pendingRecords: pending.records.length, context, policies }
  }, fixtureProjectId)
  assert.equal(memoryFixture.pendingRecords, 0)
  assert.equal(memoryFixture.context.records.length, 1)
  assert.deepEqual(memoryFixture.policies, { claude: 'never', codex: 'never' })
  assert.ok(tools.some(tool => tool.name === 'workspace.memory'))
  assert.ok(tools.some(tool => tool.name === 'workspace.agentApprovals'))
  await page.getByRole('heading', { name: 'Memory', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Support escalation', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Roles & context', exact: true }).click()
  await page.getByRole('combobox', { name: 'Context role' }).selectOption(memoryFixture.context.role.id)
  await page.getByRole('textbox', { name: 'Context assignment' }).fill('Investigate account access failure')
  await page.getByRole('button', { name: 'Prepare context', exact: true }).click()
  await page.getByRole('heading', { name: 'Saved starting context' }).waitFor()
  await page.screenshot({ path: join(tmpdir(), 'hormesis-memory-smoke.png') })
  await page.reload()
  await page.waitForFunction(() => !!window.workspace?.memory)
  const saved = await page.evaluate(id => window.workspace.memory.request({ action: 'getContext', params: { id } }), memoryFixture.context.id)
  assert.deepEqual(saved, memoryFixture.context)
  // A realistic fleet size must not turn Home into a wall of idle cards.
  // This replaces discovery only in this isolated disposable smoke process.
  const dockFixture = await page.evaluate(async root => {
    const domain = (await window.workspace.listDomains())[0]
    const sessionId = await window.workspace.createTerminal({ cwd: root, domainId: domain.id, kind: 'shell' })
    await window.workspace.tabs.add({ sessionId, domainId: domain.id, cwd: root, title: 'Terminal dock smoke', paneKind: 'shell', tabId: 'smoke-0', paneId: 'smoke-0' })
    const siblingSession = await window.workspace.createTerminal({ cwd: root, domainId: domain.id, kind: 'shell' })
    await window.workspace.tabs.splitPane({ tabId: 'smoke-0', paneId: 'smoke-0', direction: 'right', newSessionId: siblingSession, newPaneKind: 'shell', newCwd: root })
    return { sessionId }
  }, root)
  // S1 (358): Home reads its agents from the packed 2 s poll (terminal:agent-panes-poll, shared/agent-panes-wire.ts;
  // stores/agentPaneStates.ts), no longer from terminal:agent-panes alone, so the fixture answers both with one fleet.
  // 98 panes: two working, one awaiting (its card says Waiting), the rest idle. Worker 2 was touched 2 min ago; Worker 3 3 h ago,
  // past Home's 2 h fold window (home/fold-rule.ts FOLD_WINDOW_DEFAULT_MS, liveStaysVisible).
  await app.evaluate(({ ipcMain }, fixture) => {
    const rows = Array.from({ length: 98 }, (_, n) => ({
      sessionId: n === 0 ? fixture.sessionId : `smoke-${n}`, paneId: `smoke-${n}`, tabId: `smoke-${n}`,
      projectId: n < 3 ? 'demo-birdbite' : 'demo-workspace',
      projectName: n < 3 ? 'DEMO · BirdBite' : 'DEMO · Workspace',
      title: n === 0 ? 'SIMULATED · Verify queue retries' : n === 1 ? 'SIMULATED · Choose release scope' : `SIMULATED · Worker ${n}`,
      provider: 'claude',
      state: n === 0 || n === 4 ? 'working' : n === 1 ? 'awaiting' : 'idle',
    }))
    ipcMain.removeHandler('terminal:agent-panes')
    ipcMain.handle('terminal:agent-panes', () => rows)
    ipcMain.removeHandler('terminal:agent-panes-poll')
    ipcMain.handle('terminal:agent-panes-poll', () => ({ etag: 'smoke-fleet', rows, instruments: {} }))
    ipcMain.removeHandler('tabs:recent-agents')
    ipcMain.handle('tabs:recent-agents', () => [{ tabId: 'smoke-2', domainId: 'demo-birdbite', projectName: 'DEMO · BirdBite', title: 'SIMULATED · Worker 2', sessionIds: ['smoke-2'], lastInteractionAt: Date.now() - 120_000 }, { tabId: 'smoke-3', domainId: 'demo-workspace', projectName: 'DEMO · Workspace', title: 'SIMULATED · Worker 3', sessionIds: ['smoke-3'], lastInteractionAt: Date.now() - 3 * 3_600_000 }])
    ipcMain.removeHandler('graph:status')
    ipcMain.handle('graph:status', () => ({ runs: [{
      runId: 'smoke-run', graph: 'SIMULATED · BirdBite queue repair', root: '/demo/BirdBite',
      domainId: 'demo-birdbite', activityCheckedAt: Date.now(), nodes: {
        Evidence: { state: 'passed', attempts: 1, latestReport: 'Duplicate delivery reproduced.' },
        'Verify queue retries': { state: 'running', attempts: 1, paneId: 'smoke-0', latestReport: 'Checking lease ownership and retry deduplication against the incident.', latestPrompt: 'Verify the repair independently; report test evidence.', liveAgentState: 'working' },
        'Integration check': { state: 'pending', attempts: 0 },
      }, edges: { 'Integration check': ['Verify queue retries'] }, verifies: { 'Verify queue retries': 'Evidence' },
    }] }))
  }, dockFixture)
  // The Home control is the sidebar brand (HomeBrand.tsx, 729: "Hormesis Workspace — Home"); Home is the region named
  // "Hormesis Home" (AgentInteractions.tsx). Cards are buttons named "<name> · <state>" (HomeActivityMap.tsx).
  await page.getByRole('button', { name: 'Hormesis Workspace — Home', exact: true }).first().click()
  const home = page.getByRole('region', { name: 'Hormesis Home', exact: true })
  await home.waitFor()
  const map = home.getByLabel('Workspace activity map')
  const card = name => map.getByRole('button', { name, exact: true })
  const workingCard = card('SIMULATED · Verify queue retries · Working')
  await workingCard.waitFor()
  await card('SIMULATED · Worker 4 · Working').waitFor()
  await card('SIMULATED · Worker 2 · Idle').waitFor()
  // The working card carries its graph step's mark (357 icons), named for the step and its run.
  await workingCard.getByRole('img', { name: 'Step Verify queue retries of SIMULATED · BirdBite queue repair', exact: true }).waitFor()
  // Only what works, waits or was touched recently is a card: the 94 untouched idle agents (Worker 3 with them) fold
  // into one count on their project, and its group's tally names what is drawn.
  const cards = (await map.locator('[data-home-agent]').evaluateAll(els => els.map(el => el.getAttribute('aria-label')))).sort()
  assert.deepEqual(cards, ['SIMULATED · Choose release scope · Waiting', 'SIMULATED · Verify queue retries · Working', 'SIMULATED · Worker 2 · Idle', 'SIMULATED · Worker 4 · Working'],
    'Home must draw the working, the waiting and the recently touched, not the idle fleet')
  await map.getByRole('button', { name: /^94 \S+ in DEMO · Workspace$/ }).waitFor()
  await map.getByRole('group', { name: 'Ungrouped: 1 working, 1 waiting, 1 idle', exact: true }).waitFor()
  await home.getByRole('button', { name: '2 working — click to frame them', exact: true }).waitFor()
  await page.screenshot({ path: join(tmpdir(), 'hormesis-home-smoke.png') })
  const camera = () => map.evaluate(el => {
    const [x, y, width] = el.getAttribute('viewBox').split(' ').map(Number)
    return { x, y, zoom: el.getBoundingClientRect().width / width }
  })
  const cameraBefore = await camera()
  await workingCard.click()
  await page.getByRole('button', { name: 'Close terminal preview' }).waitFor()
  const input = page.locator('.xterm:visible textarea')
  await input.waitFor({ state: 'visible' })
  assert.equal(await page.locator('.xterm:visible').count(), 1, 'Dock must show only the selected split leaf')
  const screenWidth = await page.locator('.xterm:visible').evaluate(el => el.getBoundingClientRect().width)
  const dockWidth = await page.getByRole('button', { name: 'Close terminal preview' }).evaluate(el => el.parentElement.parentElement.getBoundingClientRect().width)
  assert.ok(screenWidth > dockWidth * .9, 'Selected split leaf must fill the dock')
  const beforeTree = await page.evaluate(async () => (await window.workspace.tabs.get('smoke-0')).tree)

  await input.pressSequentially("echo HOME_DOCK_LIVE_PROOF")
  await input.press('Enter')
  await page.waitForFunction(async () => (await window.workspace.readScrollback('smoke-0')).data.includes('HOME_DOCK_LIVE_PROOF'))
  await page.screenshot({ path: join(tmpdir(), 'hormesis-home-selected-smoke.png') })
  const cameraAfter = await camera()
  assert.equal(cameraAfter.x, cameraBefore.x, 'Selection must preserve horizontal pan')
  assert.equal(cameraAfter.y, cameraBefore.y, 'Selection must preserve vertical pan')
  assert.ok(Math.abs(cameraAfter.zoom - cameraBefore.zoom) < .001, 'Dock opening must preserve zoom')
  const terminalCount = await page.locator('.xterm').count()
  await page.getByRole('button', { name: 'Close terminal preview' }).click()
  await workingCard.click()
  await page.getByRole('button', { name: 'Close terminal preview' }).waitFor()
  assert.equal(await page.locator('.xterm').count(), terminalCount, 'Reopening must reuse mounted terminals')
  const afterTree = await page.evaluate(async () => (await window.workspace.tabs.get('smoke-0')).tree)
  assert.deepEqual(afterTree, beforeTree, 'Docking must preserve split layout and session identities')
  await page.getByRole('button', { name: 'Close terminal preview' }).click()

  // Find on map and Message log fold into "⋯" when the toolbar is narrow (HomeMapToolbar.tsx): use them where they are.
  const toolbarControl = async (role, name) => {
    const inline = home.getByRole(role, { name, exact: true })
    if (await inline.count()) return inline
    const more = page.getByRole('group', { name: 'More map controls', exact: true })
    if (!await more.count()) await home.getByRole('button', { name: 'More map controls', exact: true }).click()
    return more.getByRole(role, { name, exact: true })
  }
  // Find on map (a combobox, home/FindBar.tsx) draws a folded agent the query names, in its slot, while the query stands.
  await (await toolbarControl('combobox', 'Search Home')).fill('Worker 97')
  await card('SIMULATED · Worker 97 · Idle').waitFor()
  await (await toolbarControl('combobox', 'Search Home')).fill('')
  await card('SIMULATED · Worker 97 · Idle').waitFor({ state: 'detached' })
  await (await toolbarControl('button', 'Message log')).click()
  await page.getByText('No linked reply', { exact: true }).waitFor()
  await page.getByLabel('Cross-project interaction map').waitFor()
  await page.screenshot({ path: join(tmpdir(), 'hormesis-interactions-smoke.png') })
  assert.ok(tools.some(tool => tool.name === 'workspace.agents.interactions'))
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ version: await app.evaluate(({ app }) => app.getVersion()),
    packaged: await app.evaluate(({ app }) => app.isPackaged), graphChecks: 'passed',
    mcpTools: tools.length, mcpFlags, rendererErrors: errors }))
} catch (error) {
  if (app) {
    const failedPage = await app.firstWindow().catch(() => null)
    if (failedPage) {
      await failedPage.screenshot({ path: join(tmpdir(), 'hormesis-packaged-failure.png') }).catch(() => {})
      console.error('Packaged UI at failure:', (await failedPage.locator('body').innerText().catch(() => '')).slice(0, 3500))
      // The roles and names the app really renders, for the next locator that drifts (S1: Home went stale unnoticed).
      console.error('Accessible tree at failure:', (await failedPage.locator('body').ariaSnapshot().catch(() => '')).slice(0, 8000))
    }
  }
  throw error
} finally {
  await client.close()
  for (const stub of stubs) await stub.close()
  if (app) await app.close()
  await rm(scratch, { recursive: true, force: true })
}
