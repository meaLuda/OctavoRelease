import { describe, expect, it } from 'vitest'
import { METHODS, methodById, removeHighlightWarning, thinkBlock, thinkTitle } from '../src/reader/think'

describe('Think with: the seven methods (design v7, screen 2)', () => {
  it('in the design order, with its names, hints and links (untools.co; Adler links to Wikipedia)', () => {
    expect(METHODS.map(m => [m.id, m.name, m.hint])).toEqual([
      ['second', 'Second-order thinking', 'And then what?'],
      ['inversion', 'Inversion', 'What would make this fail?'],
      ['first', 'First principles', 'What is it built on?'],
      ['ladder', 'Ladder of inference', 'From what is said to what is concluded'],
      ['iceberg', 'Iceberg model', 'Event, pattern, structure, belief'],
      ['abstraction', 'Abstraction laddering', 'Ask why to go up, how to go down'],
      ['adler', 'Adler\'s four questions', 'What is it about? Is it true? What of it?'],
    ])
    for (const m of METHODS.slice(0, 6)) expect(m.url, m.id).toBe(`https://untools.co/${m.id === 'second' ? 'second-order-thinking' : m.id === 'first' ? 'first-principles' : m.id === 'ladder' ? 'ladder-of-inference' : m.id === 'iceberg' ? 'iceberg-model' : m.id === 'abstraction' ? 'abstraction-laddering' : 'inversion'}`)
    expect(methodById('adler')!.url).toBe('https://en.wikipedia.org/wiki/How_to_Read_a_Book')
  })

  it('three questions each, in our own words, that fit any passage (no book-specific names)', () => {
    for (const m of METHODS) {
      expect(m.questions, m.id).toHaveLength(3)
      for (const q of m.questions) { expect(q.endsWith('?') || q.endsWith('.'), q).toBe(true); expect(q).not.toMatch(/Smith|Darcy|butcher/) }
    }
  })

  it('the callout title is the name and the hint, as the design writes it', () => {
    expect(thinkTitle(methodById('inversion')!)).toBe('Inversion: what would make this fail?')
    expect(thinkTitle(methodById('adler')!)).toBe('Adler\'s four questions: what is it about? Is it true? What of it?')
  })

  it('the block for a highlight: questions with empty answers, or the answers given', () => {
    const b = thinkBlock(methodById('inversion')!, 'k3j2')
    expect(b).toMatchObject({ for: 'k3j2', method: 'inversion', title: 'Inversion: what would make this fail?', about: 'https://untools.co/inversion' })
    expect(b.questions.every(q => q.a === '')).toBe(true)
    expect(thinkBlock(methodById('inversion')!, 'k3j2', ['yes', '', 'no']).questions.map(q => q.a)).toEqual(['yes', '', 'no'])
  })

  it('an unknown method id gives nothing (a saved setting from a newer version)', () => {
    expect(methodById('nope')).toBeUndefined()
  })
})

describe('asking before a highlight with Think with answers or a permanent note goes', () => {
  it('says what goes with it, in a sentence that reads', () => {
    expect(removeHighlightWarning({ answered: true, permanent: false })).toBe('Your Think with answers will be removed from the book note too.')
    expect(removeHighlightWarning({ answered: false, permanent: true })).toBe('The link to its permanent note will be removed from the book note too. The permanent note itself stays.')
    expect(removeHighlightWarning({ answered: true, permanent: true })).toBe('Your Think with answers and the link to its permanent note will be removed from the book note too. The permanent note itself stays.')
  })
  it('nothing to lose, no question', () => {
    expect(removeHighlightWarning({ answered: false, permanent: false })).toBeNull()
  })
})
