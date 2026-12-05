/** 201c "map type ramp". Founder, on judge 9d896b35 (25 Sep): "Groups/ Projects text is too small compared to agents, and
 *  agents is too big." PM ruling (the agent): it overrides the old "headers smaller than agent names" rule — project title >
 *  group label > agent name, clearly, about 1.5× from project to agent name, and agent cards / names smaller than
 *  release200. Item text stays ONE size across all agents (R-TYPE-ONE is about items, not headers). K12 still holds:
 *  every size is in world units and the camera scales the scene; nothing is counter-scaled to the screen.
 *  209 r3 (PM ruling): the 208 screen floor is dropped (K12: no screen floors), so the ramp is the same ratio at every zoom.
 *  273 (founder, 1 Oct 19:05: "text ≥ ~11 px until the switch"; A picked on judge 59c77dae) supersedes K12 for type: the
 *  name grows to read 11 px down to the 70 % switch and the titles grow on the SAME ramp (card-zoom.ts), so the ratios
 *  hold; below the switch the titles stay at the most the smallest saved bands hold (×4/3). */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { headerPresentation, CONTAINER_TITLE_PX } from './header-content'
import { CARD_TYPE_PX } from './card-layout'
import { CARD_ZOOM, cardTextScales, headerTextScale } from './card-zoom'
import { cardWidth, nameWidthPx, NAME_ROW_CHROME, PROVIDER_SLOT } from './card-width'

const ZOOMS = [2, 1.25, 1, .8, .7]
const BELOW_SWITCH = [.6, .45, .3, .2, .12]
/** The smallest header bands in the founder's saved layout (lapt-0924): a project's first group sits 38 world px under its
 *  top, a group's header strip is 42; both minus the 8 px of header insets. Saved positions never move (PM). */
const PROJECT_BAND = 30, GROUP_BAND = 34
const screen = (world: number, z: number) => world * z

describe('project title > group label > agent name, at every zoom', () => {
  it.each(ZOOMS)('ranks clearly at zoom %s, about 1.5× from project to agent name', z => {
    const p = headerPresentation(460, PROJECT_BAND, z, true), g = headerPresentation(448, GROUP_BAND, z, false)
    const project = screen(p.font, z), group = screen(g.font, z), agent = screen(CARD_TYPE_PX.name * cardTextScales(z).name, z)
    const at = `z ${z}: project ${project.toFixed(2)} · group ${group.toFixed(2)} · agent ${agent.toFixed(2)} px`
    expect(project / group, at).toBeGreaterThanOrEqual(1.1)
    expect(group / agent, at).toBeGreaterThanOrEqual(1.1)
    expect(project / agent, at).toBeGreaterThanOrEqual(1.4)
    // One ramp for name and titles, so ≈ 1.5× everywhere down to the switch.
    expect(project / agent, at).toBeLessThanOrEqual(1.6)
  })

  it.each(BELOW_SWITCH)('below the switch (zoom %s) the titles are frozen at their switch size and scale with the map (r2 F4)', z => {
    const p = headerPresentation(460, PROJECT_BAND, z, true), g = headerPresentation(448, GROUP_BAND, z, false)
    expect(z).toBeLessThan(CARD_ZOOM.freezeBelow)
    expect(p.font).toBeCloseTo(headerPresentation(460, PROJECT_BAND, CARD_ZOOM.freezeBelow, true).font, 9)
    expect(g.font).toBeCloseTo(headerPresentation(448, GROUP_BAND, CARD_ZOOM.freezeBelow, false).font, 9)
    expect(p.titleLine).toBeLessThanOrEqual(PROJECT_BAND)
  })

  it('273: a header title grows on the name’s ramp — its design size at and above 11 / 12 zoom, frozen below the switch', () => {
    for (const z of [...ZOOMS, ...BELOW_SWITCH]) {
      expect(headerPresentation(460, 400, z, true).font, `z ${z} project`).toBeCloseTo(CONTAINER_TITLE_PX.project * headerTextScale(z), 9)
      expect(headerPresentation(448, 400, z, false).font, `z ${z} group`).toBeCloseTo(CONTAINER_TITLE_PX.group * headerTextScale(z), 9)
    }
    expect(headerPresentation(460, PROJECT_BAND, 1, true).font).toBe(CONTAINER_TITLE_PX.project)
    expect(headerPresentation(448, GROUP_BAND, 1, false).font).toBe(CONTAINER_TITLE_PX.group)
  })

  it('the titles fit the smallest saved bands, so no saved position has to move', () => {
    expect(CONTAINER_TITLE_PX.project * 1.25).toBeLessThanOrEqual(PROJECT_BAND)
    expect(CONTAINER_TITLE_PX.group * 1.25).toBeLessThanOrEqual(GROUP_BAND)
  })
})

describe('agents: one smaller item size, still readable, names still never cut', () => {
  it('the one item name and status are smaller than release200 (13 / 11.2) and keep T2', () => {
    expect(CARD_TYPE_PX.name).toBeLessThan(13)
    expect(CARD_TYPE_PX.status).toBeLessThan(11.2)
    expect(CARD_TYPE_PX.name).toBeGreaterThanOrEqual(CARD_TYPE_PX.status + .5)
    expect(CARD_TYPE_PX.name, 'T2: ≥ 11.2 px wherever a card is drawn at z ≥ 1').toBeGreaterThan(11.2)
  })

  it('working.css draws exactly the one item size', () => {
    const css = readFileSync(join(__dirname, 'working.css'), 'utf8')
    // 332: through the type-scale tokens, each defined as exactly CARD_TYPE_PX (index.css).
    expect(css).toMatch(/\.home-tile-content > \.home-map-name \{ font-size: var\(--card-type-name\);/)
    expect(css).toMatch(/\.home-tile-content \.home-tile-state \{ font-size: var\(--card-type-state\);/)
    const tokens = readFileSync(join(__dirname, '../../index.css'), 'utf8')
    expect(tokens).toMatch(new RegExp(`--card-type-name: ${CARD_TYPE_PX.name}px;`))
    expect(tokens).toMatch(new RegExp(`--card-type-state: ${CARD_TYPE_PX.status}px;`))
  })

  it('R-NAME: a card still reserves at least its full name at the new size, ASCII or not', () => {
    // Any non-ASCII character is charged one full em at the CURRENT item size — never less than the glyph can paint.
    expect(nameWidthPx('漢')).toBeGreaterThanOrEqual(CARD_TYPE_PX.name)
    expect(nameWidthPx('ÉÉÉÉ')).toBeGreaterThanOrEqual(4 * CARD_TYPE_PX.name)
    for (const name of ['Hormesis Workpace PM', 'BirdBite PROD Lead — release integrator and reviewer', 'Zoë — Überprüfung 漢字', 'W'.repeat(40)])
      for (const lead of [true, false])
        expect(cardWidth(name, lead), `${name} lead ${lead}`).toBeGreaterThanOrEqual(Math.ceil(nameWidthPx(name.split(' — ')[0]) + NAME_ROW_CHROME + (lead ? 0 : PROVIDER_SLOT)))
  })
})
