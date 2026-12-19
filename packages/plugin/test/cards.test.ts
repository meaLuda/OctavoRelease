import { describe, expect, it } from 'vitest'
import { appendCardParagraphs, cardCounts, cardFragments, clozeParagraph, hasCard, highlightsWithCards } from '../src/reader/cards'

const HL = 'It is not from the benevolence of the butcher, the brewer, or the baker, that we expect our dinner, but from their regard to their own interest.'
const LINK = '[[The Wealth of Nations#^oct-k3j2|↗]]'

describe('Blank word card (Spaced Repetition cloze)', () => {
  it('the word as ==word== in its part of the sentence, with the link to the highlight (design v7, screen 3)', () => {
    expect(clozeParagraph(HL, HL.lastIndexOf('interest'), 'interest', LINK)).toBe('…but from their regard to their own ==interest==. [[The Wealth of Nations#^oct-k3j2|↗]]')
  })
  it('a short highlight is used whole', () => {
    expect(clozeParagraph('Trade runs on self-interest.', 14, 'self-interest', LINK)).toBe('Trade runs on ==self-interest==. [[The Wealth of Nations#^oct-k3j2|↗]]')
  })
  it('the chosen occurrence is the one blanked, not the first', () => {
    expect(clozeParagraph('Interest is interest.', 12, 'interest', 'L')).toBe('Interest is ==interest==. L')
  })

  it('appends each card as its own paragraph, a blank line on both sides; a new file gets the flashcards tag', () => {
    const out = appendCardParagraphs('', 'The Wealth of Nations', ['…their own ==interest==. L'])
    expect(out).toBe('---\ntags:\n  - flashcards\n---\n# The Wealth of Nations cards\n\n…their own ==interest==. L\n')
  })
  it('after the old Q::A lines and Spaced Repetition schedule lines, which stay untouched', () => {
    const old = '---\ntags:\n  - flashcards\n---\n# B cards\n\nWhy?::Because.\n<!--SR:!2026-12-20,3,250-->'
    expect(appendCardParagraphs(old, 'B', ['A ==b== c. L'])).toBe(`${old}\n\nA ==b== c. L\n`)
  })
  it('the same card twice is written once', () => {
    const once = appendCardParagraphs('', 'B', ['A ==b== c. L'])
    expect(appendCardParagraphs(once, 'B', ['A ==b== c. L'])).toBe(once)
  })

  it('counts cards (cloze paragraphs and Q::A lines) and the ones due today or new', () => {
    const md = '---\ntags:\n  - flashcards\n---\n# B cards\n\nQ1::A1\n<!--SR:!2026-12-01,3,250-->\nQ2::A2\n<!--SR:!2027-01-30,9,250-->\n\nA ==b== c. L\n\nD ==e==. L2\n<!--SR:!2026-12-19,1,230-->\n'
    expect(cardCounts(md, '2026-12-20')).toEqual({ cards: 4, due: 3 })
  })

  it('knows which highlights have a card (for the small "card" mark on the highlight)', () => {
    const md = 'A ==b== c. [[B#^oct-k3j2|↗]]\n\nD ==e==. [[B#^oct-zz9|↗]]\nQ::A'
    expect([...highlightsWithCards(md)].sort()).toEqual(['k3j2', 'zz9'])
  })
})

describe('the "card" mark on a highlight', () => {
  it('a highlight has a card when a blank card was made from its text', () => {
    const md = '---\ntags:\n  - flashcards\n---\n# B cards\n\nQ::A\n\n…but from their regard to their own ==interest==. [[B#^oct-k3j2|↗]]\n<!--SR:!2026-12-20,3,250-->\n'
    const frags = cardFragments(md)
    expect(frags).toEqual(['but from their regard to their own interest.'])
    expect(hasCard(HL, frags)).toBe(true)
    expect(hasCard('Another highlight altogether.', frags)).toBe(false)
  })
})
