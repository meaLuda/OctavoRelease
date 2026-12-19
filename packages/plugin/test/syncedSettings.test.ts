import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettings, mergeSyncedStats } from '../src/settings'

describe('settings saved by another device', () => {
  it('keeps both devices\' reading stats: the larger count per day, year and book', () => {
    const desktop = { minutesByDay: { '2026-11-18': 40, '2026-11-19': 10 }, finishedByYear: { '2026': 4 }, minutesByBook: { a: 100 } }
    const phone = { minutesByDay: { '2026-11-19': 30 }, finishedByYear: { '2026': 5 }, minutesByBook: { a: 90, b: 30 } }
    expect(mergeSyncedStats(desktop, phone)).toEqual({
      minutesByDay: { '2026-11-18': 40, '2026-11-19': 30 },
      finishedByYear: { '2026': 5 },
      minutesByBook: { a: 100, b: 30 },
    })
  })

  it('copes with an older settings file that has no stats', () => {
    const mine = { minutesByDay: { d: 1 }, finishedByYear: {}, minutesByBook: {} }
    expect(mergeSyncedStats(mine, undefined)).toEqual(mine)
  })
})

describe('new settings (library order, notes, Simple mode, Think with)', () => {
  it('an older settings file gets every new default', () => {
    const s = mergeSettings({ booksFolder: 'Books', library: { folders: ['Books'], hidden: ['x.pdf'] } as any })
    expect(s.library).toMatchObject({ folders: ['Books'], hidden: ['x.pdf'], folderShelves: true, hideFinished: false, pinned: [], upNext: [], mode: 'grid' })
    expect(s.notes).toEqual({ layout: 'single', reconnect: true, clampLong: true, permanentFolder: '' })
    expect(s.simple).toEqual({ on: false, four: ['note', 'copyLink', 'define', 'think'] })
    expect(s.think).toEqual({ mode: 'note', method: 'inversion' })
  })

  it('a partial notes, simple or think block keeps the defaults for what it lacks', () => {
    const s = mergeSettings({ notes: { layout: 'mirror' } as any, simple: { on: true } as any, think: { method: 'feynman' } as any })
    expect(s.notes).toEqual({ layout: 'mirror', reconnect: true, clampLong: true, permanentFolder: '' })
    expect(s.simple).toEqual({ on: true, four: ['note', 'copyLink', 'define', 'think'] })
    expect(s.think).toEqual({ mode: 'note', method: 'feynman' })
  })

  it('settings saved by another device: its pins, Up next order, notes and Simple mode choices win', () => {
    const phone = { library: { ...DEFAULT_SETTINGS.library, pinned: ['Books/a.epub'], upNext: ['Books/c.pdf', 'Books/b.epub'] }, notes: { layout: 'mirror', reconnect: false, clampLong: true, permanentFolder: 'Notes' }, simple: { on: true, four: ['note', 'define', 'think', 'copy'] } }
    const s = mergeSettings(phone as any)
    expect(s.library.pinned).toEqual(['Books/a.epub'])
    expect(s.library.upNext).toEqual(['Books/c.pdf', 'Books/b.epub'])
    expect(s.notes).toEqual(phone.notes)
    expect(s.simple).toEqual(phone.simple)
  })

  it('a bad Simple-mode four (wrong length or not a list) falls back to the default four', () => {
    expect(mergeSettings({ simple: { on: true, four: 'note' } as any }).simple.four).toEqual(['note', 'copyLink', 'define', 'think'])
  })

  it('the defaults are not shared between loads (no accidental mutation)', () => {
    const a = mergeSettings({}), b = mergeSettings({})
    a.library.pinned.push('x'); a.simple.four.push('y')
    expect(b.library.pinned).toEqual([]); expect(b.simple.four).toHaveLength(4)
    expect(DEFAULT_SETTINGS.library.pinned).toEqual([])
  })
})
