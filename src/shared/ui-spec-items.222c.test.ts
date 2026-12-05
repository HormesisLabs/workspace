import { describe, expect, it } from 'vitest'
import { validateUISpec, type UINode } from './uiSpec'
import { imageForItem, itemForImage, specItems } from './ui-spec-items'

/** 222c: which parts of an agent component a gallery image selects. Generic; the first case has the shape of the 26 Sep review. */

const verdict = (row: string, file: string) => ({ type: 'row', children: [
  { type: 'link', text: 'Open image', path: `/w/fe/rows/${file}` },
  { type: 'button', label: 'Approve', action: 'verdict', params: { row, choice: 'approve', file } },
] })
const review = validateUISpec({ root: { type: 'stack', children: [
  { type: 'heading', text: 'Review — approve row by row' }, { type: 'text', text: '3 rows' }, { type: 'divider' },
  { type: 'row', children: [{ type: 'heading', text: '01 · Thread list' }] }, { type: 'text', text: 'one row per thread' }, verdict('01', '01-thread-list.png'), { type: 'divider' },
  { type: 'row', children: [{ type: 'heading', text: '02 · Phone deck' }] }, verdict('02', '02-phone-deck.png'), { type: 'divider' },
  { type: 'heading', text: '03 · Search on top' }, verdict('03', '03-search-on-top.png'),
] } })!.root
const keys = (root: UINode) => specItems(root).map(p => p.item.key)

describe('specItems', () => {
  it('runs between dividers that name an image file are the items; the intro, naming none, is not', () => {
    expect(keys(review)).toEqual(['01-thread-list', '02-phone-deck', '03-search-on-top'])
    const [first] = specItems(review)
    expect([first.start, first.end]).toEqual([3, 6])
  })
  it('explicit `item` keys win, anywhere in the tree, and survive validation', () => {
    const root = validateUISpec({ root: { type: 'stack', children: [
      { type: 'stack', item: '03', children: [{ type: 'text', text: 'a' }] },
      { type: 'row', children: [{ type: 'stack', item: '04', children: [] }] },
    ] } })!.root
    expect(specItems(root).map(p => [p.item.key, p.whole])).toEqual([['03', true], ['04', true]])
  })
  it('an ordinary component has no items', () => {
    const root = validateUISpec({ root: { type: 'stack', children: [{ type: 'metric', label: 'MRR', value: '$4k' }, { type: 'button', label: 'Refresh', action: 'r' }] } })!.root
    expect(specItems(root)).toEqual([])
  })
  it('with no image names, divider runs link by order', () => {
    const root = validateUISpec({ root: { type: 'stack', children: [{ type: 'text', text: 'a' }, { type: 'divider' }, { type: 'text', text: 'b' }] } })!.root
    expect(keys(root)).toEqual(['item-1', 'item-2'])
  })
})

describe('pairing', () => {
  const items = specItems(review).map(p => p.item)
  const files = ['/w/fe/rows/01-thread-list.png', '/w/fe/rows/02-phone-deck.png', '/w/fe/rows/02b-extra.png', '/w/fe/rows/03-search-on-top.png']
  it('by file name, whatever the order; an image no item names selects nothing (never a neighbour by position)', () => {
    expect(itemForImage(items, files[3], 3)).toBe(2)
    expect(itemForImage(items, files[2], 2)).toBe(-1)
    expect(imageForItem(files, items, 2)).toBe(3)
  })
  it('an explicit key matches a file that starts with it and a separator', () => {
    const ex = [{ key: '03', refs: [], explicit: true }, { key: '3', refs: [], explicit: true }]
    expect(itemForImage(ex, '/x/03-search.png', 0)).toBe(0)
    expect(itemForImage(ex, '/x/030-other.png', 0)).toBe(-1)
    expect(imageForItem(['/x/01.png', '/x/03_search.PNG'], ex, 0)).toBe(1)
  })
  it('order fallback only when nothing names an image', () => {
    const plain = [{ key: 'item-1', refs: [], explicit: false }, { key: 'item-2', refs: [], explicit: false }]
    expect(itemForImage(plain, '/x/anything.png', 1)).toBe(1)
    expect(itemForImage(plain, '/x/anything.png', 5)).toBe(-1)
    expect(imageForItem(['/x/a.png', '/x/b.png'], plain, 1)).toBe(1)
  })
})
