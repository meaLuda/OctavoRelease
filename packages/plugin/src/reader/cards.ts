import { cardsFileHeader } from '../ai/hosted'

/**
 * Blank word cards (design v7, screen 3) for the Spaced Repetition plugin, whose "==highlight== as cloze" option is on
 * by default: one paragraph per card, the word as ==word==, and a link back to the highlight (`#^oct-<id>`), which is
 * also how Octavo marks the highlight as having a card. Written to `<Title> cards.md` (the file the AI flashcards use);
 * the quote in the book note is never changed. Spaced Repetition's `<!--SR:…-->` schedule lines are left alone.
 */
const SHORT = 120
const STOPS = /[.;:!?]\s|,\s/g

/** "…but from their regard to their own ==interest==. [[Book#^oct-id|↗]]": the clause around the word, blanked. */
export function clozeParagraph(text: string, index: number, word: string, link: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const at = Math.max(0, Math.min(index, flat.length))
  let start = 0, end = flat.length
  if (flat.length > SHORT) {
    for (const m of flat.matchAll(STOPS)) { const after = (m.index ?? 0) + m[0].length; if (after <= at) start = after }
    const tail = /[.;!?](\s|$)/.exec(flat.slice(at + word.length))
    if (tail) end = at + word.length + (tail.index ?? 0) + 1
  }
  const part = flat.slice(start, end)
  const rel = at - start
  const blanked = part.slice(0, rel) + `==${part.slice(rel, rel + word.length)}==` + part.slice(rel + word.length)
  return `${start > 0 ? '…' : ''}${blanked.trim()} ${link}`.trim()
}

/** Adds card paragraphs (a blank line on both sides) that the file doesn't have yet; a new file is tagged flashcards. */
export function appendCardParagraphs(existing: string, title: string, paragraphs: string[]): string {
  const have = new Set(existing.split('\n').map(l => l.trim()))
  const fresh = [...new Set(paragraphs.map(p => p.trim()))].filter(p => p && !have.has(p))
  if (!existing.trim()) return `${cardsFileHeader(title)}${fresh.join('\n\n')}\n`
  if (!fresh.length) return existing
  return `${existing.replace(/\s+$/, '')}\n\n${fresh.join('\n\n')}\n`
}

const SR = /^<!--SR:(.*)-->$/
/** Cards in a cards file (cloze paragraphs and Q::A lines) and how many are due today or new. */
export function cardCounts(md: string, today: string): { cards: number; due: number } {
  const lines = md.replace(/^---\n[\s\S]*?\n---\n?/, '').split('\n')
  let cards = 0, due = 0
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim()
    if (!l || l.startsWith('#') || SR.test(l)) continue
    if (!l.includes('::') && !/==[^=]+==/.test(l)) continue
    cards++
    const sched = SR.exec(lines[i + 1]?.trim() ?? '')?.[1]
    const dates = sched ? [...sched.matchAll(/!(\d{4}-\d{2}-\d{2})/g)].map(m => m[1]) : []
    if (!dates.length || dates.some(d => d <= today)) due++
  }
  return { cards, due }
}

/** Highlight ids that have a card (their `#^oct-<id>` link is in the cards file). */
export function highlightsWithCards(md: string): Set<string> {
  return new Set([...md.matchAll(/#\^oct-([A-Za-z0-9_-]+)/g)].map(m => m[1]))
}

const flat = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/** The text of each Blank word card (cloze marks, the "…" and the link taken out), to find the highlight it came from. */
export function cardFragments(md: string): string[] {
  return md.replace(/^---\n[\s\S]*?\n---\n?/, '').split('\n').map(l => l.trim())
    .filter(l => /==[^=]+==/.test(l) && !l.startsWith('<!--'))
    .map(l => flat(l.replace(/\s*\[\[[^\]]*\]\]\s*$/, '').replace(/==/g, '').replace(/^…/, '')))
    .filter(Boolean)
}

/** A highlight shows the "card" mark when a card was made from its text. */
export const hasCard = (quote: string, fragments: string[]): boolean => { const q = flat(quote); return fragments.some(f => q.includes(f)) }
