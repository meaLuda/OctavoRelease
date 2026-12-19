/**
 * Book notes that follow their book (pure, unit-tested): where a note belongs in mirror mode, when a note moves after
 * its book moved inside Obsidian (only if it is still where mirror mode put it, and never twice), the Reorganize
 * preview, and how a note is found again for a book renamed outside Obsidian (a placeholder id by size plus title)
 * or a book that has gone missing (the closest title by shared words).
 */
const parent = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const under = (p: string, folder: string) => !folder || p === folder || p.startsWith(`${folder}/`)
const join = (...parts: string[]) => parts.filter(Boolean).join('/')

/** The scanned folder a book sits in ('' for the vault root when the whole vault is scanned), or null if outside them. */
function rootOf(bookPath: string, scanned: string[]): string | null {
  const roots = scanned.map(r => r.replace(/\/$/, '')).filter(Boolean)
  if (!roots.length) return ''
  return roots.find(r => bookPath.startsWith(`${r}/`)) ?? null
}

/** Mirror mode: the note's folder mirrors the book's folder below its scanned folder, inside the notes folder. */
export function mirrorFolder(bookPath: string, notesFolder: string, scanned: string[]): string {
  const root = rootOf(bookPath, scanned)
  if (root === null) return notesFolder
  const rel = parent(root ? bookPath.slice(root.length + 1) : bookPath)
  return join(notesFolder, rel)
}

/**
 * Where a note moves after its book moved inside Obsidian (mirror mode), or null. It moves only while it is still
 * where mirror mode put it for the book's old path, and not when it is already in place: safe to run twice, so a
 * second device receiving the same change does nothing.
 */
export function planNoteMove(oldBook: string, newBook: string, notePath: string, notesFolder: string, scanned: string[]): string | null {
  const from = mirrorFolder(oldBook, notesFolder, scanned), to = mirrorFolder(newBook, notesFolder, scanned)
  if (from === to || parent(notePath) !== from) return null
  return join(to, base(notePath))
}

/** A renamed book folder: the matching notes folder to rename once, before the per-file moves (or null). */
export function notesFolderRename(oldFolder: string, newFolder: string, notesFolder: string, scanned: string[]): { from: string; to: string } | null {
  if (under(oldFolder, notesFolder) || under(newFolder, notesFolder)) return null
  if (rootOf(`${oldFolder}/x`, scanned) === null || rootOf(`${newFolder}/x`, scanned) === null) return null
  const from = mirrorFolder(`${oldFolder}/x`, notesFolder, scanned), to = mirrorFolder(`${newFolder}/x`, notesFolder, scanned)
  return from === to || from === notesFolder ? null : { from, to }
}

export interface NoteMove { from: string; to: string }

/**
 * "Reorganize book notes…": the moves that put each book note where the layout says (mirror: next to its book's
 * folder; single: in the notes folder). Notes outside the notes folder were placed by the reader and are left alone;
 * a move onto an existing file is listed as a clash, never made.
 */
export function planReorganize(notes: Array<{ note: string; book: string }>, layout: 'single' | 'mirror', notesFolder: string, scanned: string[], exists: (path: string) => boolean): { moves: NoteMove[]; clashes: NoteMove[] } {
  const moves: NoteMove[] = [], clashes: NoteMove[] = []
  for (const n of notes) {
    if (!under(parent(n.note), notesFolder)) continue
    const folder = layout === 'mirror' ? mirrorFolder(n.book, notesFolder, scanned) : notesFolder
    if (parent(n.note) === folder) continue
    const m = { from: n.note, to: join(folder, base(n.note)) }
    ;(exists(m.to) ? clashes : moves).push(m)
  }
  return { moves, clashes }
}

/** Ids made up when a book had none yet: from its file size (Library) or the import time. */
export const isPlaceholderId = (id: string): boolean => /^(lib|import)-/.test(id)

/** A title's words, for comparing titles written differently ("Vol. 1" and "Vol 1"). */
export const titleKey = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** A Library note's `lib-<size>` id fits a book of that size whose title is the note's title. */
export function placeholderFits(noteId: string, bookSize: number, noteTitle: string, bookTitles: string[]): boolean {
  if (noteId !== `lib-${bookSize.toString(36)}`) return false
  const t = titleKey(noteTitle)
  return !!t && bookTitles.some(b => titleKey(b) === t)
}

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'to', 'for', 'vol', 'volume', 'book', 'part', 'edition'])
const words = (s: string) => new Set(titleKey(s).split(' ').filter(w => w && !STOP.has(w)))

/**
 * The book whose title best covers the note's title, or null. A file name often adds the author, the year or more words
 * ("The Market Gardener - Jean-Martin Fortier (2019)"), so it counts how much of the note's title the book has: at least
 * three quarters of it and two words or more; otherwise half both ways, so one shared word is never enough.
 */
export function closestBook<T extends { path: string; title: string }>(noteTitle: string, books: T[]): T | null {
  // a note's title often carries the subtitle ("Toyota Production System: Beyond Large-Scale Production") while the
  // file is named with the main title only: the main title is tried too
  const main = noteTitle.split(/\s*[:—–]\s*|\s+-\s+/)[0] ?? noteTitle
  const wants = [words(noteTitle), ...(main !== noteTitle ? [words(main)] : [])].filter(w => w.size)
  if (!wants.length) return null
  let best: T | null = null, cover = 0, precise = 0
  for (const b of books) {
    const have = words(b.title)
    for (const want of wants) {
      let shared = 0
      for (const w of want) if (have.has(w)) shared++
      const c = shared / want.size, p = have.size ? shared / have.size : 0
      if (!((c >= 0.75 && shared >= 2) || (c >= 0.5 && p >= 0.5))) continue
      if (c > cover || (c === cover && p > precise)) { best = b; cover = c; precise = p }
    }
  }
  return best
}
