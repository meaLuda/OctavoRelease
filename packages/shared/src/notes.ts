import type { Highlight, HighlightColor, HighlightStyle } from './anchor'
import { isHighlightColor } from './links'
import { removeAttachments } from './attachments'

/**
 * Book-note highlight blocks. Each highlight is an Obsidian callout:
 *
 *   > [!octavo-yellow] Chapter 3 · p. 42
 *   > The highlighted text.
 *   >
 *   > A note the user typed.
 *   > [[book.epub#cfi=…&color=yellow|↗]]
 *   > %%octavo:{"id":"k3j2","cfi":"…","p":"prefix","s":"suffix",…}%% ^oct-k3j2
 *
 * The `%%…%%` comment is hidden in reading view and carries the anchor; the
 * visible text and note are read back from the callout so users can edit them.
 */
export const HIGHLIGHTS_HEADING = '## Highlights'
// [^\n], not `.`: a stray \r, U+2028 or U+2029 in a label or quote must not hide the highlight (it would be added again on every save)
const META_RE = /%%octavo:(\{[^\n]*\})%%/
const HEADER_RE = /^> \[!octavo-([a-z]+)\]([+-]?)\s?([^\n]*)$/

interface Meta {
  id: string
  cfi?: string
  pdf?: [number, number, number, number, number]
  p: string
  s: string
  st?: HighlightStyle
  c: string
  t?: string[]
  /** lines in the quote, written only when it has a blank line (paragraphs), which would otherwise read as the start of the note */
  n?: number
}

const quoteLines = (text: string) =>
  text.split('\n').map(l => `> ${l}`.trimEnd())

export function renderHighlight(h: Highlight, link: string): string {
  const meta: Meta = { id: h.id, p: h.anchor.quote.prefix, s: h.anchor.quote.suffix, c: h.created }
  if (h.anchor.cfi) meta.cfi = h.anchor.cfi
  if (h.anchor.pdf) { const s = h.anchor.pdf; meta.pdf = [s.page, s.beginIndex, s.beginOffset, s.endIndex, s.endOffset] }
  if (h.style !== 'highlight') meta.st = h.style
  if (h.tags?.length) meta.t = h.tags
  const quote = quoteLines(h.anchor.quote.exact)
  if (quote.includes('>')) meta.n = quote.length
  const label = (h.label ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ') // a PDF outline title can carry line breaks
  const lines = [`> [!octavo-${h.color}] ${label}`.trimEnd(), ...quote]
  if (h.note) lines.push('>', ...quoteLines(h.note))
  if (h.tags?.length) lines.push(`> ${h.tags.map(t => `#${t}`).join(' ')}`)
  lines.push(`> ${link}`)
  // JSON may not contain "%%" — escape it
  lines.push(`> %%octavo:${JSON.stringify(meta).replace(/%%/g, '%\\u0025').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}%% ^oct-${h.id}`)
  return lines.join('\n')
}

export interface ParsedHighlight extends Highlight {
  /** line range of the callout in the note, [start, end) */
  lines: [number, number]
  /** the link line as written (the line before the meta line), so a block can be saved back unchanged */
  link?: string
}

export function parseHighlights(markdown: string): ParsedHighlight[] {
  const lines = markdown.split('\n')
  const out: ParsedHighlight[] = []
  for (let i = 0; i < lines.length; i++) {
    const head = HEADER_RE.exec(lines[i]!)
    if (!head) continue
    // The block ends at the earlier of the end of the quoted lines (or the next highlight header) and the line after
    // the meta line: two callouts with no blank line between them are two highlights, and lines a reader added
    // after the meta line are not part of the block (saving the highlight keeps them).
    let run = i + 1
    while (run < lines.length && lines[run]!.startsWith('>') && !HEADER_RE.test(lines[run]!)) run++
    const quoted = lines.slice(i + 1, run).map(l => l.replace(/^> ?/, ''))
    const metaIdx = quoted.findIndex(l => META_RE.test(l))
    if (metaIdx < 0) continue
    const j = i + 1 + metaIdx + 1
    const body = quoted.slice(0, metaIdx + 1)
    let meta: Meta
    try { meta = JSON.parse(META_RE.exec(body[metaIdx]!)![1]!) } catch { i = j - 1; continue }
    // content = everything before the link line (the line just before meta)
    const content = body.slice(0, Math.max(0, metaIdx - 1))
    // the tag line: written by Octavo (meta.t) or added below a note; a quote ending in "#1" or "#MeToo" stays text
    const tagLike = content.length && /^(#[\p{L}\p{N}_/-]+\s*)+$/u.test(content[content.length - 1]!)
    const tagLine = tagLike && (!meta.n || content.length - 1 > meta.n) && (meta.t?.length || content.indexOf('') >= 0 && content.indexOf('') < content.length - 1) ? content.pop() : undefined
    const blank = meta.n && meta.n <= content.length ? (content.length > meta.n ? meta.n : -1) : content.indexOf('')
    const exact = (blank < 0 ? content : content.slice(0, blank)).join('\n')
    const note = blank < 0 ? undefined : content.slice(blank + 1).join('\n').trim() || undefined
    const color: HighlightColor = isHighlightColor(head[1]) ? head[1] : 'yellow'
    const tags = tagLine ? tagLine.split(/\s+/).filter(Boolean).map(t => t.slice(1)) : meta.t
    out.push({
      id: meta.id,
      color,
      style: meta.st ?? 'highlight',
      label: head[3] || undefined,
      note,
      tags: tags?.length ? tags : undefined,
      created: meta.c,
      anchor: {
        cfi: meta.cfi,
        pdf: meta.pdf ? { page: meta.pdf[0], beginIndex: meta.pdf[1], beginOffset: meta.pdf[2], endIndex: meta.pdf[3], endOffset: meta.pdf[4] } : undefined,
        quote: { exact, prefix: meta.p, suffix: meta.s },
      },
      lines: [i, j],
      link: metaIdx > 0 ? body[metaIdx - 1]! : '',
    })
    i = j - 1
  }
  return out
}

/** Insert or replace a highlight block; new blocks go at the end of the Highlights section. */
export function upsertHighlight(markdown: string, h: Highlight, link: string): string {
  const block = renderHighlight(h, link)
  const existing = parseHighlights(markdown).find(x => x.id === h.id)
  const lines = markdown.split('\n')
  if (existing) {
    lines.splice(existing.lines[0], existing.lines[1] - existing.lines[0], ...block.split('\n'))
    return lines.join('\n')
  }
  let at = lines.findIndex(l => l.trim() === HIGHLIGHTS_HEADING)
  if (at < 0) {
    const trimmed = markdown.replace(/\s+$/, '')
    return `${trimmed}${trimmed ? '\n\n' : ''}${HIGHLIGHTS_HEADING}\n\n${block}\n`
  }
  // end of section = next heading of level <= 2, or EOF
  let end = lines.length
  for (let k = at + 1; k < lines.length; k++) if (/^#{1,2} /.test(lines[k]!)) { end = k; break }
  while (end > at + 1 && lines[end - 1]!.trim() === '') end--
  lines.splice(end, 0, '', ...block.split('\n'))
  return lines.join('\n')
}

const LINK_LINE_RE = /^> ?(?:\[\[[^\]]*\|↗\]\]|\[↗\]\([^)]*\))\s*$/

/**
 * Points a highlight's ↗ link at the book again, changing only that line: the rest of the block (a folded marker, a
 * line the reader typed) stays exactly as written. Unchanged when the highlight or its link line isn't found.
 */
export function relinkHighlight(markdown: string, id: string, link: string): string {
  const h = parseHighlights(markdown).find(x => x.id === id)
  if (!h) return markdown
  const lines = markdown.split('\n')
  // the ↗ line nearest the meta line (the last line of the block)
  for (let k = h.lines[1] - 2; k > h.lines[0]; k--) {
    if (!LINK_LINE_RE.test(lines[k]!)) continue
    if (lines[k] === `> ${link}`) return markdown
    lines[k] = `> ${link}`
    return lines.join('\n')
  }
  return markdown
}

/** Removes a highlight and what belongs to it (Think with blocks, the permanent-note link line; never the permanent note). */
export function removeHighlight(markdown: string, id: string): string {
  if (!parseHighlights(markdown).some(x => x.id === id)) return markdown
  markdown = removeAttachments(markdown, id)
  const h = parseHighlights(markdown).find(x => x.id === id)!
  const lines = markdown.split('\n')
  let [s, e] = h.lines
  // also drop one adjacent blank line
  if (lines[e]?.trim() === '') e++
  else if (s > 0 && lines[s - 1]?.trim() === '') s--
  lines.splice(s, e - s)
  return lines.join('\n')
}

export function newHighlightId(): string {
  const a = new Uint8Array(5)
  crypto.getRandomValues(a)
  return Array.from(a, b => b.toString(36).padStart(2, '0')).join('').slice(0, 8)
}
