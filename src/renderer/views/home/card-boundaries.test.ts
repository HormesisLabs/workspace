import { describe, expect, it } from 'vitest'
import { CARD_PX, NAME_SCREEN_PX, cardRows, tasksPx } from './card-layout'

describe('186 measured card content regressions', () => {
  it('budgets the polished 6px top and bottom insets as well as complete rows', () => {
    expect(tasksPx(1, 'rows', 1, false)).toBe(1 + 28 + 26 + 12)
  })
  it('budgets the measured 26px action row, including its border and padding', () => {
    expect(CARD_PX.actions).toBeGreaterThanOrEqual(26)
  })
  it('degrades rows when the measured 26px work badge and 3px seam are present', () => {
    const b = { prominent: true, selected: true, tileScreen: 1, contentPx: 120, tasks: 2, reservedPx: 29 }
    expect(cardRows(b).actions).not.toBe('row')
  })
  it('preserves the worker-name hierarchy above the 11.2px status tier', () => {
    expect(NAME_SCREEN_PX.worker).toBeGreaterThan(11.2)
  })
})

import { cardChromeY, cardInterior, relationInsetPx, compactChrome } from './card-interior'
import { insetRect } from './chrome-insets'
import { auxiliaryRows } from './card-layout'

describe('owned card interiors', () => {
  it('retains reservations on boxes smaller than the HUD 80px minimum', () => {
    expect(insetRect({left:0,top:0,right:50,bottom:30},{left:4,top:4,right:4,bottom:4})).toEqual({left:4,top:4,right:46,bottom:26})
  })
  it('keeps badge and surfaces paint four screen pixels inside at all supported scales', () => {
    for (const screen of [.3,.6,1,1.5]) {
      const y = cardChromeY(100,screen)
      expect((y-100)*screen-17/2).toBeCloseTo(4)
      expect((y-100)*screen-14/2).toBeGreaterThan(4)
    }
  })
  it('reserves beyond the measured relation disc without changing its outer owner', () => {
    const box={left:520,top:216,right:744,bottom:336}
    const inside=cardInterior(box,1,relationInsetPx(box,1))
    expect(inside.left).toBeGreaterThan(540) // measured disc right; old first Z started at 530
    expect(box).toEqual({left:520,top:216,right:744,bottom:336})
  })
  it('does not draw an extra relation disc over a compact representation with no free slot', () => {
    expect(relationInsetPx({left:0,top:0,right:80,bottom:14},1)).toBe(0)
  })
  it('drops optional rows whole rather than admitting them beyond the minimum content', () => {
    const b={tileScreen:.54,prominent:true,selected:true,contentPx:88,glyphPx:16.1,tasks:2}
    expect(auxiliaryRows(b,{work:true,run:true,pending:false}).work).toBe(false)
  })
})

describe('compact identity priority', () => {
  it('keeps a name when two counters consume the measured 102px Zoe chip', () => {
    expect(compactChrome(62, 1, 20, 62, 0).corner).toBe(false)
    expect(compactChrome(130, 1, 20, 62, 0).corner).toBe(true)
  })
  it('reserves the whole tail hit area or omits it', () => {
    expect(compactChrome(130,1,14,29,25).tail).toBe(false)
    expect(compactChrome(130,1,20,29,25)).toEqual({corner:true,tail:true,reserve:58})
  })
})

import { selectionMarkFits } from './SelectionLayer'
describe('selection decoration shares the content boundary contract', () => {
  it('omits the measured low-zoom child mark that paints over the Leads header', () => {
    const card={left:26.4,top:113.435,right:133.067,bottom:156.432}
    const header={left:25.598,top:99.8,right:159.197,bottom:110}
    expect(selectionMarkFits(card,'lead',[{key:'header',box:header}],1)).toBe(false)
  })
  it('keeps the near mark where the whole paint and clearance fit', () => {
    const card={left:143,top:194,right:401,bottom:330}
    expect(selectionMarkFits(card,'lead',[{key:'header',box:{left:52,top:146,right:508,bottom:180}},{key:'lead',box:card}],1)).toBe(true)
  })
})


describe('187 occupied card edges share the content reservation', () => {
  it('reserves all four painted port bands at different zooms without changing the owner', async () => {
    const { cardEdgeInsets, cardInterior } = await import('./card-interior')
    const box = { left: 20, top: 30, right: 1020, bottom: 530 }
    const original = { ...box }
    const edges = cardEdgeInsets(['left','top','right','bottom'], 17.125)
    for (const zoom of [.3,.6,1]) {
      const content = cardInterior(box, zoom, 0, edges)
      expect((content.left-box.left)*zoom).toBeCloseTo(17.125)
      expect((content.top-box.top)*zoom).toBeCloseTo(17.125)
      expect((box.right-content.right)*zoom).toBeCloseTo(17.125)
      expect((box.bottom-content.bottom)*zoom).toBeCloseTo(17.125)
      expect(box).toEqual(original)
    }
  })
  it('adds the relation slot after the occupied left edge and declines one that cannot fit vertically', async () => {
    const { cardEdgeInsets, cardInterior, relationInsetPx } = await import('./card-interior')
    const box = { left: 0, top: 0, right: 102, bottom: 20 }
    const edges = cardEdgeInsets(['left'], 12.75)
    const relation = relationInsetPx(box,1,edges)
    expect(relation).toBeGreaterThan(0)
    expect(cardInterior(box,1,relation,edges).left).toBeCloseTo(12.75+relation)
    expect(relationInsetPx(box,1,cardEdgeInsets(['top'],12.75))).toBe(0)
  })
})
