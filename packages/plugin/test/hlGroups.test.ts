import { describe, expect, it } from 'vitest'
import { chapterGroups, chapterOfLabel } from '../src/reader/hlGroups'

describe('Highlights panel grouped by chapter', () => {
  it('the chapter is the label before " · " (the page comes after it)', () => {
    expect(chapterOfLabel('Chapter II · p. 42')).toBe('Chapter II')
    expect(chapterOfLabel('p. 42')).toBe('')
    expect(chapterOfLabel(undefined)).toBe('')
  })
  it('consecutive highlights of one chapter form a group, in book order; no chapter → "Other highlights"', () => {
    const hs = [{ id: 'a', label: 'Ch I · p. 1' }, { id: 'b', label: 'Ch I · p. 3' }, { id: 'c', label: 'Ch II' }, { id: 'd' }]
    expect(chapterGroups(hs).map(g => [g.chapter, g.items.map(x => x.id)])).toEqual([['Ch I', ['a', 'b']], ['Ch II', ['c']], ['Other highlights', ['d']]])
  })
})
