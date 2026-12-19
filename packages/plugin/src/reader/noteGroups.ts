import { parseHighlights, HIGHLIGHTS_HEADING } from '@octavo/shared'
import { chapterOfLabel } from './hlGroups'

/**
 * "Group book note by chapter" (opt-in, previewed before anything changes): a "### <chapter>" heading before each
 * chapter's highlights in the Highlights section, so Obsidian can fold them. Highlights, their Think with blocks and
 * other sections stay as they are. Headings it wrote before are replaced, so running it again changes nothing.
 */
export function groupNoteByChapter(md: string): { md: string; headings: number; changed: boolean } {
  const hs = parseHighlights(md)
  const chapters = new Set(hs.map(h => chapterOfLabel(h.label) || 'Other highlights'))
  let lines = md.split('\n')
  const at = lines.findIndex(l => l.trim() === HIGHLIGHTS_HEADING)
  if (at < 0 || !hs.length) return { md, headings: 0, changed: false }
  // drop the chapter headings written before (only those naming a chapter of these highlights), with the blank line after
  let end = lines.length
  for (let k = at + 1; k < lines.length; k++) if (/^#{1,2} /.test(lines[k])) { end = k; break }
  const kept: string[] = []
  for (let k = 0; k < lines.length; k++) {
    const m = /^### (.+)$/.exec(lines[k])
    if (k > at && k < end && m && chapters.has(m[1].trim())) { if (lines[k + 1]?.trim() === '') k++; continue }
    kept.push(lines[k])
  }
  lines = kept
  const fresh = parseHighlights(lines.join('\n'))
  const inserts: Array<[number, string]> = []
  let prev = ''
  for (const h of fresh) {
    const ch = chapterOfLabel(h.label) || 'Other highlights'
    if (ch !== prev) inserts.push([h.lines[0], ch])
    prev = ch
  }
  for (const [line, ch] of inserts.reverse()) lines.splice(line, 0, `### ${ch}`, '')
  const out = lines.join('\n')
  return { md: out, headings: inserts.length, changed: out !== md }
}
