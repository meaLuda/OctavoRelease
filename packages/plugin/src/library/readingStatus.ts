/**
 * The book note's status as reading moves, the same for EPUB and PDF: the end marks it finished (once); a "Want to
 * read" book (Up next) becomes Reading, so it leaves Up next and shows in Continue reading. Null: no change.
 */
export function statusOnProgress(current: unknown, atEnd: boolean): 'finished' | 'reading' | null {
  if (atEnd) return current === 'finished' ? null : 'finished'
  return current === 'want' ? 'reading' : null
}
