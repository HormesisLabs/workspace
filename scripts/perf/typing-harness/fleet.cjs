/**
 * Synthetic fleet for the typing-latency harness. Shapes mirror the real
 * preload contracts (tabs.snapshot, listDomains, agentPanes) closely enough for
 * the production renderer to render a large sidebar, status bar and Recent
 * list. Deterministic: no private data, no randomness outside a seeded PRNG.
 */
'use strict'

const GROUPS = ['Lead', 'Frontend', 'Backend', 'Testing', 'Infra', 'Research', 'Docs', 'Ops']

function prng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function buildFleet({ domains = 6, tabs = 200, live = 58, working = 20 } = {}) {
  const now = Date.now()
  const domainRows = []
  for (let d = 0; d < domains; d++) {
    domainRows.push({
      id: `dom-${d}`, parentId: null, name: `Project ${d}`, icon: null, description: null,
      projectPath: `/tmp/hw-typing-harness/project-${d}`, isActive: true, pressure: 0, momentum: 0,
      healthStatus: 'healthy', healthData: null, lastSignalAt: null, lastCommitAt: null,
      railwayProjectId: null, railwayServiceId: null, railwayEnvironmentId: null, colorId: null,
      iconDataUrl: null, defaultPaneKind: 'claude', muteToasts: false, createdAt: new Date(now).toISOString(), updatedAt: null,
    })
  }
  const tabMap = {}
  const tabsByDomain = {}
  const activeTabByDomain = {}
  const panes = []
  for (let i = 0; i < tabs; i++) {
    const domainId = `dom-${i % domains}`
    const isLive = i < live
    const tabId = `tab-${i}`
    const paneId = `pane-${i}`
    const sessionId = isLive ? `sess-${i}` : `dead-${i}`
    const leaf = {
      id: paneId, kind: 'leaf', sessionId, paneKind: 'claude', cwd: `/tmp/hw-typing-harness/project-${i % domains}`,
      cols: 120, rows: 40, title: `Agent ${i}`, claudeSessionId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      ...(isLive ? {} : { archived: { at: now - 3600_000, reason: 'suspend' } }),
    }
    tabMap[tabId] = {
      id: tabId, domainId, cwd: leaf.cwd, title: `Agent ${i}`, tree: leaf, activePaneId: paneId,
      group: GROUPS[i % GROUPS.length], lastInteractionAt: now - i * 60_000,
    }
    ;(tabsByDomain[domainId] ??= []).push(tabId)
    if (!(domainId in activeTabByDomain)) activeTabByDomain[domainId] = tabId
    if (isLive) panes.push({ i, tabId, paneId, sessionId, domainId, working: i > 0 && i <= working })
  }
  return { domains: domainRows, snapshot: { tabs: tabMap, tabsByDomain, activeTabByDomain }, panes }
}

/** Claude-TUI-like output: spinner status repaint with cursor movement and SGR
 *  colour, occasional streamed prose lines, box-drawing prompt frame. */
function makeOutputGenerator(seed) {
  const rnd = prng(seed)
  const spin = ['✻', '✽', '✶', '✳', '✢', '·']
  const words = 'the agent reads files runs tests edits code checks output and reports progress while the fleet keeps working'.split(' ')
  let frame = 0
  return {
    spinner() {
      frame++
      return `\x1b[2K\r\x1b[38;5;174m${spin[frame % spin.length]}\x1b[39m \x1b[1mWorking…\x1b[22m \x1b[2m(${frame}s · ↑ ${(frame * 37) % 9000} tokens · esc to interrupt)\x1b[22m`
    },
    prose(lines) {
      let out = ''
      for (let l = 0; l < lines; l++) {
        let line = '\x1b[2K\r  '
        for (let w = 0; w < 14; w++) line += (rnd() < 0.1 ? `\x1b[36m${words[(rnd() * words.length) | 0]}\x1b[39m ` : `${words[(rnd() * words.length) | 0]} `)
        out += line + '\r\n'
      }
      return out
    },
    promptFrame(cols = 118) {
      return `\x1b[2K\r╭${'─'.repeat(cols)}╮\r\n\x1b[2K\r│ > ${' '.repeat(cols - 3)}│\r\n\x1b[2K\r╰${'─'.repeat(cols)}╯\x1b[3A`
    },
  }
}

module.exports = { buildFleet, makeOutputGenerator, GROUPS }
