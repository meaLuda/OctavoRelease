/**
 * Chapter study (design v7, screen 4), pure: a question to read for from the chapter title (no AI needed), and the
 * "## Chapter study" section of the book note, after Highlights (a level-2 heading ends the Highlights section, so
 * new highlights still go there). One "### <chapter>" part per chapter, replaced when studied again.
 */
export interface StudyRow { text: string; ok: boolean; link?: string }
export interface StudyEntry {
  chapter: string
  readFor?: string[]
  points?: string[]
  date?: string
  compared?: { source: string; rows: StudyRow[] }
}

/** Sentence case for a title: words lowercased, acronyms (AI, OCR) and "I" kept. */
const sentence = (s: string) => s.split(/\s+/).map(w => (/^[A-Z]{2,}$/.test(w) || w === 'I' ? w : w.toLowerCase())).join(' ')

/** Asked when the title says nothing to ask about (a chapter named only by its number). */
export const PLAIN_QUESTION = 'What happens in this chapter, and why does it matter?'

/** A Roman numeral written in one case ("XIV", "xiv"); "Mix" is a word. */
const roman = (s: string) => (s === s.toUpperCase() || s === s.toLowerCase()) && /^(?=[mdclxvi])m{0,4}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i.test(s)

/** "Of the Principle which gives occasion to the Division of Labour" → "What principle gives occasion to the division of labour?" */
export function titleQuestion(title: string): string {
  const t = title.replace(/^(chapter|part|book|section)\s+[\divxlcdm]+\s*[.:)]?\s*/i, '').replace(/^\d+\s*[.:)]\s*/, '').replace(/[.:]+$/, '').trim()
  // a chapter named only by its number, as in most novels, says nothing to ask about
  if (!t || /^\d+$/.test(t) || roman(t)) return PLAIN_QUESTION
  let m = /^of\s+(?:the\s+)?(\S+)\s+(?:which|that)\s+(.+)$/i.exec(t)
  if (m) return `What ${sentence(m[1])} ${sentence(m[2])}?`
  m = /^that\s+(.+?)\s+(is|are|was|were|has|have)\s+(.+)$/i.exec(t)
  if (m) return `Why ${m[2].toLowerCase()} ${sentence(m[1])} ${sentence(m[3])}?`
  m = /^how\s+to\s+(.+)$/i.exec(t)
  if (m) return `How do you ${sentence(m[1])}?`
  m = /^how\s+(.+)\s+(\S+)$/i.exec(t)
  if (m) return `How do ${sentence(m[1])} ${sentence(m[2])}?`
  m = /^of\s+(.+)$/i.exec(t)
  return `What does this chapter say about ${sentence(m ? m[1] : t)}?`
}

export const recallLine = (rows: StudyRow[]): string => `${rows.filter(r => r.ok).length} of ${rows.length} key points recalled`

export function renderStudy(e: StudyEntry): string[] {
  const out = [`### ${e.chapter.replace(/\s+/g, ' ').trim()}`]
  if (e.readFor?.length) out.push('**Read for**', ...e.readFor.map(q => `- ${q}`))
  if (e.points?.length) out.push(`**From memory**${e.date ? ` · ${e.date}` : ''}`, ...e.points.map((p, i) => `${i + 1}. ${p}`))
  if (e.compared?.rows.length) {
    const ok = e.compared.rows.filter(r => r.ok).length
    out.push(`**Compared with** ${e.compared.source} · ${ok} of ${e.compared.rows.length} key points`,
      ...e.compared.rows.map(r => `- [${r.ok ? 'x' : ' '}] ${r.text}${r.link ? ` ${r.link}` : ''}`))
  }
  return out
}

const HEADING = '## Chapter study'
const level2 = (l: string) => /^#{1,2} /.test(l)

/** The chapter's part of the note: [start, end) lines, or null. */
function partRange(lines: string[], chapter: string): [number, number] | null {
  const sec = lines.findIndex(l => l.trim() === HEADING)
  if (sec < 0) return null
  let end = lines.length
  for (let k = sec + 1; k < lines.length; k++) if (level2(lines[k] ?? '')) { end = k; break }
  const title = `### ${chapter.replace(/\s+/g, ' ').trim()}`
  const at = lines.findIndex((l, k) => k > sec && k < end && l.trim() === title)
  if (at < 0) return null
  let stop = end
  for (let k = at + 1; k < end; k++) if (/^#{1,3} /.test(lines[k] ?? '')) { stop = k; break }
  while (stop > at + 1 && (lines[stop - 1] ?? '').trim() === '') stop--
  return [at, stop]
}

/**
 * The chapter's study as written in the note (to carry on from it), with the lines Octavo doesn't write itself
 * (`extra`, kept when the part is saved again). Null when the chapter has no part yet.
 */
export function parseStudy(md: string, chapter: string): (StudyEntry & { extra: string[] }) | null {
  const lines = md.split('\n')
  const r = partRange(lines, chapter)
  if (!r) return null
  const e: StudyEntry & { extra: string[] } = { chapter, extra: [] }
  const readFor: string[] = [], points: string[] = [], rows: StudyRow[] = []
  let mode: 'read' | 'memory' | 'compared' | null = null
  for (const l of lines.slice(r[0] + 1, r[1])) {
    if (l.trim() === '**Read for**') { mode = 'read'; e.readFor = readFor; continue }
    const mem = /^\*\*From memory\*\*(?: · (.+))?$/.exec(l.trim())
    if (mem) { mode = 'memory'; e.points = points; if (mem[1]) e.date = mem[1]; continue }
    const cmp = /^\*\*Compared with\*\* (.+?) · \d+ of \d+ key points$/.exec(l.trim())
    if (cmp) { mode = 'compared'; e.compared = { source: cmp[1] ?? '', rows }; continue }
    const item = mode === 'read' ? /^- (.+)$/.exec(l) : null
    if (item?.[1]) { readFor.push(item[1]); continue }
    const point = mode === 'memory' ? /^\d+\. (.+)$/.exec(l) : null
    if (point?.[1]) { points.push(point[1]); continue }
    const row = mode === 'compared' ? /^- \[([ xX])\] (.+?)(?: (\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)))?$/.exec(l) : null
    if (row?.[2]) { rows.push({ text: row[2], ok: row[1] !== ' ', ...(row[3] ? { link: row[3] } : {}) }); continue }
    if (l.trim()) e.extra.push(l)
  }
  return e
}

/** Writes the chapter's part of the "## Chapter study" section (made after Highlights the first time). */
export function upsertStudy(md: string, e: StudyEntry): string {
  const part = renderStudy(e)
  const lines = md.split('\n')
  let sec = lines.findIndex(l => l.trim() === HEADING)
  if (sec < 0) {
    const hl = lines.findIndex(l => l.trim() === '## Highlights')
    if (hl < 0) return `${md.replace(/\s+$/, '')}${md.trim() ? '\n\n' : ''}${HEADING}\n${part.join('\n')}\n`
    let end = lines.length
    for (let k = hl + 1; k < lines.length; k++) if (level2(lines[k])) { end = k; break }
    while (end > hl + 1 && lines[end - 1].trim() === '') end--
    const insert = ['', HEADING, ...part]
    if (end >= lines.length) insert.push('')
    lines.splice(end, 0, ...insert)
    return lines.join('\n')
  }
  let end = lines.length
  for (let k = sec + 1; k < lines.length; k++) if (level2(lines[k])) { end = k; break }
  const r = partRange(lines, e.chapter)
  if (r) {
    // lines the reader typed inside the part stay, after what Octavo writes
    const extra = parseStudy(md, e.chapter)?.extra ?? []
    lines.splice(r[0], r[1] - r[0], ...part, ...extra)
    return lines.join('\n')
  }
  while (end > sec + 1 && lines[end - 1].trim() === '') end--
  lines.splice(end, 0, ...part)
  return lines.join('\n')
}

/** The Study panel's state for a chapter: carried on from the note when it has the chapter's part. */
export function studyState(saved: (StudyEntry & { extra?: string[] }) | null, chapter: string): {
  qs: Array<{ text: string; source: 'title' | 'yours' | 'ai' }>; points: string[]; rows: StudyRow[]; compare: 'hl' | 'ai' | null; tab: 'before' | 'after'
} {
  const fromTitle = titleQuestion(chapter)
  const qs = saved?.readFor?.length
    ? saved.readFor.map(text => ({ text, source: text === fromTitle ? 'title' as const : 'yours' as const }))
    : [{ text: fromTitle, source: 'title' as const }]
  const points = [...(saved?.points ?? []), '', '', ''].slice(0, Math.max(3, saved?.points?.length ?? 0))
  const rows = saved?.compared?.rows ?? []
  const compare = saved?.compared ? (saved.compared.source === 'AI summary' ? 'ai' as const : 'hl' as const) : null
  return { qs, points, rows, compare, tab: saved?.points?.length || rows.length ? 'after' : 'before' }
}
