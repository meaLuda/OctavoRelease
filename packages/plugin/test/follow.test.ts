import { describe, expect, it } from 'vitest'
import { closestBook, isPlaceholderId, mirrorFolder, notesFolderRename, placeholderFits, planNoteMove, planReorganize, titleKey } from '../src/library/follow'
import { cleanBookName } from '@octavo/shared'

const NOTES = 'Books/_Reading Notes', SCANNED = ['Books']

describe('mirror mode: where a book note lives', () => {
  it('mirrors the book folder under the notes folder', () => {
    expect(mirrorFolder('Books/03 Farming & Homesteading/Edible Forest Gardens Vol 1.pdf', NOTES, SCANNED)).toBe('Books/_Reading Notes/03 Farming & Homesteading')
    expect(mirrorFolder('Books/01 Faith & Scripture/Ancient Texts/Enoch.pdf', NOTES, SCANNED)).toBe('Books/_Reading Notes/01 Faith & Scripture/Ancient Texts')
  })
  it('a book directly in a scanned folder, or outside them, keeps its note in the notes folder', () => {
    expect(mirrorFolder('Books/Loose.epub', NOTES, SCANNED)).toBe(NOTES)
    expect(mirrorFolder('Elsewhere/x.epub', NOTES, SCANNED)).toBe(NOTES)
  })
  it('whole vault scanned: the book folder from the vault root', () => {
    expect(mirrorFolder('Reading/Fiction/x.epub', 'Notes', [])).toBe('Notes/Reading/Fiction')
  })
})

describe('moving a note after its book moved inside Obsidian', () => {
  const note = 'Books/_Reading Notes/03 Farming & Homesteading/Soil.md'
  it('moves the note when it is still where mirror mode put it for the old path', () => {
    expect(planNoteMove('Books/03 Farming & Homesteading/Soil.pdf', 'Books/07 Garden/Soil.pdf', note, NOTES, SCANNED)).toBe('Books/_Reading Notes/07 Garden/Soil.md')
  })
  it('is safe to repeat: a note already in place, or one the reader placed elsewhere, does not move', () => {
    expect(planNoteMove('Books/03 Farming & Homesteading/Soil.pdf', 'Books/07 Garden/Soil.pdf', 'Books/_Reading Notes/07 Garden/Soil.md', NOTES, SCANNED)).toBeNull()
    expect(planNoteMove('Books/03 Farming & Homesteading/Soil.pdf', 'Books/07 Garden/Soil.pdf', 'Projects/Soil.md', NOTES, SCANNED)).toBeNull()
  })
  it('a rename in the same folder does not move the note', () => {
    expect(planNoteMove('Books/03 Farming & Homesteading/Soil.pdf', 'Books/03 Farming & Homesteading/The Soil.pdf', note, NOTES, SCANNED)).toBeNull()
  })
  it('a renamed book folder moves its notes folder once (when it exists and the new one does not)', () => {
    expect(notesFolderRename('Books/06 Money', 'Books/06 Money & Investing', NOTES, SCANNED)).toEqual({ from: 'Books/_Reading Notes/06 Money', to: 'Books/_Reading Notes/06 Money & Investing' })
    expect(notesFolderRename('Books/_Reading Notes/x', 'Books/_Reading Notes/y', NOTES, SCANNED)).toBeNull()
    expect(notesFolderRename('Other/a', 'Other/b', NOTES, SCANNED)).toBeNull()
  })
})

describe('Reorganize book notes (preview first)', () => {
  const notes = [
    { note: 'Books/_Reading Notes/Soil.md', book: 'Books/03 Farming & Homesteading/Soil.pdf' },
    { note: 'Books/_Reading Notes/03 Farming & Homesteading/Forest.md', book: 'Books/03 Farming & Homesteading/Forest.pdf' },
    { note: 'Projects/My own place.md', book: 'Books/05 Business & Leadership/Lead.epub' },
    { note: 'Books/_Reading Notes/Clash.md', book: 'Books/07 Garden/Clash.pdf' },
  ]
  it('mirror: lists the notes that are not where they belong; notes the reader placed elsewhere are left alone; clashes are listed', () => {
    const plan = planReorganize(notes, 'mirror', NOTES, SCANNED, p => p === 'Books/_Reading Notes/07 Garden/Clash.md')
    expect(plan.moves).toEqual([{ from: 'Books/_Reading Notes/Soil.md', to: 'Books/_Reading Notes/03 Farming & Homesteading/Soil.md' }])
    expect(plan.clashes).toEqual([{ from: 'Books/_Reading Notes/Clash.md', to: 'Books/_Reading Notes/07 Garden/Clash.md' }])
  })
  it('one folder: mirrored notes go back to the notes folder', () => {
    expect(planReorganize(notes, 'single', NOTES, SCANNED, () => false).moves).toEqual([{ from: 'Books/_Reading Notes/03 Farming & Homesteading/Forest.md', to: 'Books/_Reading Notes/Forest.md' }])
  })
})

describe('reconnecting a book renamed outside Obsidian', () => {
  it('placeholder ids made by the Library or an import', () => {
    expect(isPlaceholderId('lib-1ab2c')).toBe(true)
    expect(isPlaceholderId('import-1700000000000')).toBe(true)
    expect(isPlaceholderId('9f2c4d6e8a0b1c3d')).toBe(false)
  })
  it('a lib-<size> note fits a book of the same size and the same title, never another title', () => {
    const size = 1234567
    const id = `lib-${size.toString(36)}`
    expect(placeholderFits(id, size, 'Edible Forest Gardens Vol 1', ['Edible Forest Gardens, Vol. 1'])).toBe(true)
    expect(placeholderFits(id, size + 1, 'Edible Forest Gardens Vol 1', ['Edible Forest Gardens Vol 1'])).toBe(false)
    expect(placeholderFits(id, size, 'Another Book', ['Edible Forest Gardens Vol 1'])).toBe(false)
    expect(placeholderFits('import-1', size, 'Edible Forest Gardens Vol 1', ['Edible Forest Gardens Vol 1'])).toBe(false)
  })
  it('titles compare by their words', () => {
    expect(titleKey('Edible Forest Gardens, Vol. 1')).toBe(titleKey('edible forest gardens vol 1'))
  })
})

describe('Find missing books: the closest match by shared words', () => {
  const books = [{ path: 'Books/03 F/Edible Forest Gardens Volume One.pdf', title: 'Edible Forest Gardens Volume One' }, { path: 'Books/x/Soil.pdf', title: 'The Soil' }, { path: 'Books/y/Forest Notes.pdf', title: 'Forest Notes' }]
  it('picks the book sharing the most words with the note title', () => {
    expect(closestBook('Edible Forest Gardens Vol 1', books)?.path).toBe('Books/03 F/Edible Forest Gardens Volume One.pdf')
  })
  it('nothing when no book shares enough words', () => {
    expect(closestBook('Wealth of Nations', books)).toBeNull()
  })
  it('QA fix: a file name that adds the author, the year and more words still matches its note (found on the real-vault copy)', () => {
    const name = 'The Market Gardener - Jean-Martin Fortier (2019) (old copy).epub'
    const shelf = [{ path: `Books/03/${name}`, title: cleanBookName(name).title || name }, { path: 'Books/x/Gardening Basics.pdf', title: 'Gardening Basics' }, ...books]
    expect(closestBook('The Market Gardener', shelf)?.path).toBe(`Books/03/${name}`)
  })
  it('QA fix: a note titled with its subtitle finds the file named with the main title only (found on the real-vault copy)', () => {
    const name = 'Toyota Production System - Taiichi Ohno (1988) (old copy).epub'
    const shelf = [{ path: `Books/05/${name}`, title: cleanBookName(name).title || name }, { path: 'Books/x/Production Notes.pdf', title: 'Production Notes' }, ...books]
    expect(closestBook('Toyota Production System: Beyond Large-Scale Production', shelf)?.path).toBe(`Books/05/${name}`)
  })
  it('QA fix: one shared word out of a long title is still not a match', () => {
    expect(closestBook('Business', [{ path: 'b.pdf', title: 'The Great Game of Business' }])).toBeNull()
    expect(closestBook('The Market Gardener', [{ path: 'g.pdf', title: 'The Gardener’s Year' }])).toBeNull()
  })
})
