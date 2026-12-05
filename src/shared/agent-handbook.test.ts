import { describe, expect, it } from 'vitest'
import { HANDBOOK_ROLES, firstBriefBlock, handbookSections, roleForSpawn, selectGuide, type HandbookFiles } from './agent-handbook'

const files: HandbookFiles = {
  index: '# Index\n\nroles\n',
  roles: {
    everyone: '# Everyone\n\n## Reaching the human\ntoast\n\n## Safety\nno secrets\n',
    lead: '# Lead\n\n## Plan and staff\nlanes\n',
    worker: '# Worker\n\n## Start\nread\n\n## Deliver\npatch\n',
    checker: '# Checker\n\n## Verdict\nPASS or FAIL\n',
    monitor: '# Monitor\n\n## Cadence\nslow\n',
    secretary: '# Secretary\n\n## Answer from the record\ncite\n',
  },
}

describe('selectGuide', () => {
  it('no arguments → the index', () => {
    expect(selectGuide(files, {})).toEqual({ ok: true, role: null, section: null, sections: [], text: '# Index\n\nroles' })
  })

  it('a role → that whole file with its section headings', () => {
    const r = selectGuide(files, { role: 'Worker' })
    expect(r).toMatchObject({ ok: true, role: 'worker', section: null, sections: ['Start', 'Deliver'] })
    expect(r.ok && r.text).toBe(files.roles.worker.trimEnd())
  })

  it('a role + section → only that section, by heading, case- and punctuation-insensitive, prefix allowed', () => {
    const exact = selectGuide(files, { role: 'everyone', section: 'reaching the HUMAN' })
    expect(exact).toMatchObject({ ok: true, section: 'Reaching the human', text: '## Reaching the human\ntoast' })
    expect(exact.ok && exact.text).not.toContain('Safety')
    expect(selectGuide(files, { role: 'worker', section: 'deliv' })).toMatchObject({ ok: true, section: 'Deliver', text: '## Deliver\npatch' })
  })

  it('refuses an unknown role, an unknown section and a section without a role, naming what exists', () => {
    expect(selectGuide(files, { role: 'founder' })).toMatchObject({ ok: false, roles: HANDBOOK_ROLES })
    expect(selectGuide(files, { role: 'worker', section: 'nope' })).toMatchObject({ ok: false, sections: ['Start', 'Deliver'] })
    expect(selectGuide(files, { section: 'Start' })).toMatchObject({ ok: false, error: 'section needs a role' })
  })
})

describe('handbookSections', () => {
  it('splits on ## only (### stays inside its section) and drops the # title', () => {
    expect(handbookSections('# T\nintro\n## A\na\n### A.1\nx\n## B\nb\n')).toEqual([
      { heading: 'A', text: '## A\na\n### A.1\nx' },
      { heading: 'B', text: '## B\nb' },
    ])
  })
})

describe('roleForSpawn', () => {
  it.each([
    [{ lead: true }, 'lead'],
    [{ group: 'Lead' }, 'lead'],
    [{ verifies: true, group: 'Lead' }, 'checker'],
    [{ role: 'Reviewer' }, 'checker'],
    [{ role: 'Release verifier' }, 'checker'],
    [{ role: 'QA' }, 'checker'],
    [{ role: 'Fleet monitor' }, 'monitor'],
    [{ role: 'Backend', group: 'Backend' }, 'worker'],
    [{ group: 'Testing' }, 'worker'],
    [{}, 'worker'],
  ] as const)('%o → %s', (spawn, role) => {
    expect(roleForSpawn(spawn)).toBe(role)
  })
})

describe('firstBriefBlock', () => {
  it('carries the whole role file and says how to get the rest', () => {
    const block = firstBriefBlock(files, 'checker')
    expect(block).toContain(files.roles.checker.trimEnd())
    expect(block).toContain("workspace.guide({ role: 'everyone' })")
    expect(block).not.toContain('# Worker')
  })
})
