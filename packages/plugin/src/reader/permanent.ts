/**
 * Permanent note (design v7, screen 3): a short note in the reader's own words, its own file, linking back to the
 * passage. The book note gets a "Permanent note: [[…]]" line under the highlight (shared/attachments.ts).
 */
export interface PermanentInput { title: string; words: string; bookNote: string; highlightId: string; label?: string; quote: string; today: string }

const unsafe = /[\\/:*?"<>|#^[\]]+/g
export const permanentTitle = (t: string): string => t.replace(unsafe, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled'

/** `Notes/<Title>.md`; an empty folder means the vault root (the caller passes Obsidian's new-note folder). */
export const permanentPath = (folder: string, title: string): string => `${folder.replace(/\/+$/, '') ? `${folder.replace(/\/+$/, '')}/` : ''}${permanentTitle(title)}.md`

export function permanentNote(i: PermanentInput): string {
  const link = `[[${i.bookNote}#^oct-${i.highlightId}|${i.bookNote}${i.label ? `, ${i.label}` : ''}]]`
  return [
    '---',
    `source: ${JSON.stringify(link)}`,
    `created: ${i.today}`,
    '---',
    i.words.trim(),
    '',
    `From ${link}`,
    '',
    ...i.quote.split('\n').map(l => `> ${l}`.trimEnd()),
    '',
  ].join('\n')
}
