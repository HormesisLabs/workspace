import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createGraph, listGraphs, graphsDir, expandComponents, loadGraphText, componentDirs } from './library'

/**
 * createGraph is how an AGENT builds a graph, so its two guarantees are the
 * ones that protect a human: nothing invalid ever lands on disk, and nothing
 * on disk is replaced without being asked.
 */
const ROOT = mkdtempSync(join(tmpdir(), 'hw-lib-'))
const valid = { name: 'g', nodes: { a: { agent: 'claude', brief: 'A' } } }

beforeEach(() => rmSync(graphsDir(ROOT), { recursive: true, force: true }))
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))

describe('createGraph', () => {
  it('writes a valid graph and lists it back', () => {
    const r = createGraph(ROOT, 'ship', valid)
    expect(r.ok).toBe(true)
    expect(existsSync(join(graphsDir(ROOT), 'ship.json'))).toBe(true)
    const [entry] = listGraphs(ROOT)
    expect(entry.id).toBe('ship')
    expect(entry.graph?.name).toBe('g')
    expect(entry.errors).toEqual([])
  })

  it('NEVER writes an invalid graph', () => {
    const r = createGraph(ROOT, 'bad', { name: 'g', nodes: { a: { agent: 'gpt', brief: '' } } })
    expect(r.ok).toBe(false)
    expect(existsSync(join(graphsDir(ROOT), 'bad.json'))).toBe(false)
    expect((r as { errors: string[] }).errors.length).toBeGreaterThan(0)
  })

  it('refuses to overwrite unless asked, and reports it as a conflict', () => {
    createGraph(ROOT, 'ship', valid)
    writeFileSync(join(graphsDir(ROOT), 'ship.json'), JSON.stringify({ ...valid, name: 'human-edited' }))
    const r = createGraph(ROOT, 'ship', valid)
    expect(r.ok).toBe(false)
    expect((r as { conflict?: boolean }).conflict).toBe(true)
    // the human's edit survived
    expect(JSON.parse(readFileSync(join(graphsDir(ROOT), 'ship.json'), 'utf8')).name).toBe('human-edited')
    expect(createGraph(ROOT, 'ship', valid, { overwrite: true }).ok).toBe(true)
  })

  it('rejects ids that could escape the graphs directory', () => {
    for (const id of ['../x', 'a/b', '.hidden', '', 'x'.repeat(65)]) {
      expect(createGraph(ROOT, id, valid).ok, id).toBe(false)
    }
  })
})

describe('listGraphs', () => {
  it('lists a broken file as broken rather than dropping it', () => {
    mkdirSync(graphsDir(ROOT), { recursive: true })
    writeFileSync(join(graphsDir(ROOT), 'broken.json'), '{ not json')
    const [entry] = listGraphs(ROOT)
    expect(entry.id).toBe('broken')
    expect(entry.graph).toBeNull()
    expect(entry.errors.join()).toMatch(/invalid JSON/)
  })

  it('precomputes edges with verifies folded in as a dependency', () => {
    createGraph(ROOT, 'v', {
      name: 'v',
      nodes: {
        impl: { agent: 'claude', brief: 'I' },
        check: { agent: 'codex', brief: 'C', verifies: 'impl' },
      },
    })
    const [entry] = listGraphs(ROOT)
    expect(entry.edges.check).toEqual(['impl'])
    expect(entry.verifies).toEqual({ check: 'impl' })
  })

  it('returns [] for a project with no graphs directory', () => {
    expect(listGraphs(join(ROOT, 'nowhere'))).toEqual([])
  })
})

describe('components (`uses`)', () => {
  const compDir = () => componentDirs(ROOT)[0]
  const writeComponent = (name: string, body: unknown) => {
    mkdirSync(compDir(), { recursive: true })
    writeFileSync(join(compDir(), `${name}.json`), JSON.stringify(body))
  }

  it('builds a node from a component, with the node\'s own fields winning', () => {
    writeComponent('verify-ts', {
      agent: 'claude',
      brief: 'Review the target. End with VERDICT.',
      gate: 'npx tsc --noEmit && npx vitest run',
    })
    const { graph, errors } = loadGraphText(
      JSON.stringify({
        name: 'g',
        nodes: {
          impl: { agent: 'claude', brief: 'I' },
          check: { uses: 'verify-ts', verifies: 'impl', agent: 'codex' },
        },
      }),
      ROOT,
    )
    expect(errors).toEqual([])
    expect(graph!.nodes.check.gate).toBe('npx tsc --noEmit && npx vitest run')
    expect(graph!.nodes.check.brief).toMatch(/VERDICT/)
    expect(graph!.nodes.check.agent).toBe('codex') // override wins
    expect(graph!.nodes.check.verifies).toBe('impl')
    expect('uses' in graph!.nodes.check).toBe(false) // fully expanded
  })

  it('names the node AND the component when a reference is missing', () => {
    const { errors } = expandComponents(
      { name: 'g', nodes: { check: { uses: 'nope', agent: 'claude', brief: 'x' } } },
      ROOT,
    )
    expect(errors.join()).toMatch(/node "check"/)
    expect(errors.join()).toMatch(/component "nope" not found/)
  })

  it('refuses nested components', () => {
    // One level only: chains are where "which file did this brief come from"
    // stops being answerable.
    writeComponent('outer', { uses: 'inner', agent: 'claude', brief: 'x' })
    const { errors } = expandComponents({ name: 'g', nodes: { a: { uses: 'outer' } } }, ROOT)
    expect(errors.join()).toMatch(/cannot nest/)
  })

  it('a broken component is reported, and the graph still fails closed', () => {
    mkdirSync(compDir(), { recursive: true })
    writeFileSync(join(compDir(), 'broken.json'), '{ nope')
    const { graph, errors } = loadGraphText(
      JSON.stringify({ name: 'g', nodes: { a: { uses: 'broken' } } }),
      ROOT,
    )
    expect(graph).toBeNull()
    expect(errors.join()).toMatch(/not valid JSON/)
  })

  it('createGraph validates the EXPANDED graph, so a bad component reference never lands on disk', () => {
    const r = createGraph(ROOT, 'c', { name: 'c', nodes: { a: { uses: 'missing' } } })
    expect(r.ok).toBe(false)
    expect(existsSync(join(graphsDir(ROOT), 'c.json'))).toBe(false)
  })
})
