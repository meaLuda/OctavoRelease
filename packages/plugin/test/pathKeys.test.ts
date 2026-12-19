import { describe, expect, it } from 'vitest'
import { renamePathKeys, renameShelfKey } from '../src/library/pathKeys'
import { emptyFilter } from '../src/library/organise'

const lib = () => ({
  folders: ['Books'],
  hidden: ['Books/03 Farming/Hidden.pdf'],
  pinned: ['Books/05 Business/Lead.epub', 'Books/03 Farming/Forest.pdf'],
  upNext: ['Books/03 Farming/Forest.pdf', 'Books/06 Money/Cash.epub'],
  continueDismissed: { 'Books/03 Farming/Forest.pdf': 42 } as Record<string, number>,
  smart: [{ id: 's1', name: 'Farm', filter: { ...emptyFilter(), folders: ['Books/03 Farming'] } }, { id: 's2', name: 'Other', filter: { ...emptyFilter(), folders: ['Books/06 Money'] } }],
})

describe('pins, Up next and hidden survive renames', () => {
  it('a book moved or renamed keeps its pin, Up next place, hidden state and dismissal', () => {
    const r = renamePathKeys(lib(), 'Books/03 Farming/Forest.pdf', 'Books/07 Garden/Forest Gardens.pdf', false)
    expect(r.changed).toBe(true)
    expect(r.lib.pinned).toEqual(['Books/05 Business/Lead.epub', 'Books/07 Garden/Forest Gardens.pdf'])
    expect(r.lib.upNext).toEqual(['Books/07 Garden/Forest Gardens.pdf', 'Books/06 Money/Cash.epub'])
    expect(r.lib.continueDismissed).toEqual({ 'Books/07 Garden/Forest Gardens.pdf': 42 })
  })

  it('a book nobody pinned or hid changes nothing (no save)', () => {
    const before = lib()
    const r = renamePathKeys(before, 'Books/x.epub', 'Books/y.epub', false)
    expect(r.changed).toBe(false)
    expect(r.lib).toEqual(before)
  })

  it('a renamed folder moves every key under it once, and its folder filters in saved smart collections', () => {
    const r = renamePathKeys(lib(), 'Books/03 Farming', 'Books/03 Farming & Homesteading', true)
    expect(r.changed).toBe(true)
    expect(r.lib.hidden).toEqual(['Books/03 Farming & Homesteading/Hidden.pdf'])
    expect(r.lib.pinned[1]).toBe('Books/03 Farming & Homesteading/Forest.pdf')
    expect(r.lib.upNext[0]).toBe('Books/03 Farming & Homesteading/Forest.pdf')
    expect(r.lib.smart[0]!.filter.folders).toEqual(['Books/03 Farming & Homesteading'])
    expect(r.lib.smart[1]!.filter.folders).toEqual(['Books/06 Money'])
    // the per-file events Obsidian sends after a folder rename then find nothing left to change
    expect(renamePathKeys(r.lib, 'Books/03 Farming/Forest.pdf', 'Books/03 Farming & Homesteading/Forest.pdf', false).changed).toBe(false)
  })

  it('a folder whose name only starts the same is not touched ("Books/03 Farm" vs "Books/03 Farming")', () => {
    const r = renamePathKeys(lib(), 'Books/03 Farm', 'Books/X', true)
    expect(r.changed).toBe(false)
  })

  it('renaming a scanned folder updates the library folders', () => {
    expect(renamePathKeys(lib(), 'Books', 'Library', true).lib.folders).toEqual(['Library'])
  })
})

describe('folder shelf keys', () => {
  it('f:<path> follows its folder (and a subfolder shelf follows a parent rename)', () => {
    expect(renameShelfKey('f:Books/03 Farming', 'Books/03 Farming', 'Books/03 Farm & Home')).toBe('f:Books/03 Farm & Home')
    expect(renameShelfKey('f:Books/03 Farming/Seeds', 'Books/03 Farming', 'Books/03 Farm & Home')).toBe('f:Books/03 Farm & Home/Seeds')
    expect(renameShelfKey('f:Books/06 Money', 'Books/03 Farming', 'Books/X')).toBe('f:Books/06 Money')
    expect(renameShelfKey('finished', 'Books', 'X')).toBe('finished')
  })
})
