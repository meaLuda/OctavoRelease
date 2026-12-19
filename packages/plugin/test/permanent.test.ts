import { describe, expect, it } from 'vitest'
import { permanentNote, permanentPath } from '../src/reader/permanent'

describe('Permanent note (design v7, screen 3)', () => {
  it('source and created in the frontmatter, the reader own words, then where it came from with the quote', () => {
    expect(permanentNote({ title: 'Trade runs on what the other side gains', words: 'People help you most reliably when helping you also helps them.', bookNote: 'The Wealth of Nations', highlightId: 'k3j2', label: 'Chapter II', quote: 'It is not from the benevolence of the butcher…\nsecond line', today: '2026-12-20' })).toBe([
      '---',
      'source: "[[The Wealth of Nations#^oct-k3j2|The Wealth of Nations, Chapter II]]"',
      'created: 2026-12-20',
      '---',
      'People help you most reliably when helping you also helps them.',
      '',
      'From [[The Wealth of Nations#^oct-k3j2|The Wealth of Nations, Chapter II]]',
      '',
      '> It is not from the benevolence of the butcher…',
      '> second line',
      '',
    ].join('\n'))
  })
  it('a highlight without a label links with the book name only', () => {
    expect(permanentNote({ title: 'T', words: 'W', bookNote: 'Book', highlightId: 'x', quote: 'Q', today: '2026-12-20' })).toContain('From [[Book#^oct-x|Book]]')
  })
  it('the file: the folder (or the vault root), the title without characters Obsidian rejects', () => {
    expect(permanentPath('Notes', 'Trade: runs on #gains?')).toBe('Notes/Trade runs on gains.md')
    expect(permanentPath('', 'A title')).toBe('A title.md')
  })
})
