import { describe, expect, it } from 'vitest'
import { emptyFilter, folderLine, folderShelves, folderShelfLabel, makeSmartCollection, matchesFilter, moveItem, upNextOrder } from '../src/library/organise'

const P = (path: string) => ({ path })
const books = [
  P('Books/01 Faith & Scripture/Bible.epub'), P('Books/01 Faith & Scripture/Bibles & Translations/KJV.pdf'), P('Books/01 Faith & Scripture/Ancient Texts/Enoch.pdf'),
  P('Books/03 Farming & Homesteading/Edible Forest Gardens Vol 1.pdf'), P('Books/03 Farming & Homesteading/Soil.pdf'),
  P('Books/02 Health & Herbal Medicine/Herbs.epub'),
  P('Books/11 Lists & Guides/List.pdf'), P('Books/_Archive/Old.epub'),
  P('Books/Loose book.epub'), // directly in the scanned folder: All only
  P('Elsewhere/Outside.epub'), // outside the scanned folders: no folder shelf
]

describe('folder shelves', () => {
  it('one shelf per top-level folder under the scanned folders, numbered ones in their order, then the rest; counts include subfolders', () => {
    expect(folderShelves(books, ['Books'])).toEqual([
      { key: 'f:Books/01 Faith & Scripture', path: 'Books/01 Faith & Scripture', label: 'Faith & Scripture', count: 3 },
      { key: 'f:Books/02 Health & Herbal Medicine', path: 'Books/02 Health & Herbal Medicine', label: 'Health & Herbal Medicine', count: 1 },
      { key: 'f:Books/03 Farming & Homesteading', path: 'Books/03 Farming & Homesteading', label: 'Farming & Homesteading', count: 2 },
      { key: 'f:Books/11 Lists & Guides', path: 'Books/11 Lists & Guides', label: 'Lists & Guides', count: 1 },
      { key: 'f:Books/_Archive', path: 'Books/_Archive', label: '_Archive', count: 1 },
    ])
  })

  it('folders that hold no books (notes, covers) never show', () => {
    expect(folderShelves([P('Books/03 Farming/Soil.pdf')], ['Books']).map(s => s.label)).toEqual(['Farming'])
  })

  it('whole vault scanned (no folders chosen): the vault top-level folders', () => {
    expect(folderShelves([P('Books/a.epub'), P('Reading/b.pdf'), P('c.epub')], []).map(s => [s.path, s.count])).toEqual([['Books', 1], ['Reading', 1]])
  })

  it('the label hides a leading number like "03 " and nothing else', () => {
    expect(folderShelfLabel('03 Farming & Homesteading')).toBe('Farming & Homesteading')
    expect(folderShelfLabel('1984 Novels')).toBe('1984 Novels')
    expect(folderShelfLabel('Business')).toBe('Business')
  })

  it('the folder line: count, and how many sit in subfolders', () => {
    expect(folderLine(books, 'Books/01 Faith & Scripture')).toEqual({ count: 3, sub: [{ name: 'Ancient Texts', count: 1 }, { name: 'Bibles & Translations', count: 1 }] })
    expect(folderLine(books, 'Books/03 Farming & Homesteading')).toEqual({ count: 2, sub: [] })
  })

  it('a folder shelf saved as a smart collection becomes a folder filter that reproduces it', () => {
    const sc = makeSmartCollection('Faith', emptyFilter(), 'f:Books/01 Faith & Scripture', [], 1)
    expect(sc.filter.folders).toEqual(['Books/01 Faith & Scripture'])
    expect(sc.filter.status).toBeUndefined()
    const fb = (path: string) => ({ path, format: 'epub', tags: [], collections: [], status: 'new' })
    expect(books.filter(b => matchesFilter(fb(b.path), sc.filter))).toHaveLength(3)
  })
})

describe('Up next', () => {
  it('the chosen order first, then "Want to read" books not yet ordered; books that are gone are dropped', () => {
    expect(upNextOrder(['b', 'c', 'd'], ['c', 'gone', 'b'])).toEqual(['c', 'b', 'd'])
  })
  it('a book that is no longer "Want to read" leaves Up next', () => {
    expect(upNextOrder(['a'], ['b', 'a'])).toEqual(['a'])
  })
  it('reorder: move one item to a new place (drag, Move up, Move down)', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b'])
    expect(moveItem(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c'])
    expect(moveItem(['a', 'b', 'c'], 1, 9)).toEqual(['a', 'c', 'b'])
  })
})
