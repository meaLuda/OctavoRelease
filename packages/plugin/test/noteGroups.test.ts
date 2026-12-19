import { describe, expect, it } from 'vitest'
import { groupNoteByChapter } from '../src/reader/noteGroups'
import { parseHighlights, parseThinks, upsertHighlight, upsertThink, type Highlight } from '@octavo/shared'

const hl = (id: string, label: string): Highlight => ({ id, color: 'yellow', style: 'highlight', created: 'c', label, anchor: { cfi: id, quote: { exact: `q ${id}`, prefix: '', suffix: '' } } })
const note = () => {
  let md = '# B\n\n## Highlights\n'
  md = upsertHighlight(md, hl('a', 'Ch I · p. 1'), 'L')
  md = upsertHighlight(md, hl('b', 'Ch I · p. 2'), 'L')
  md = upsertThink(md, { for: 'b', method: 'inversion', title: 'Inversion', questions: [{ q: 'Q', a: 'A' }] })
  md = upsertHighlight(md, hl('c', 'Ch II · p. 9'), 'L')
  return `${md}\n## My notes\n\nkeep\n`
}

describe('Group a book note by chapter (opt-in, previewed)', () => {
  it('adds a ### heading before each chapter of highlights; highlights, think blocks and other sections are unchanged', () => {
    const r = groupNoteByChapter(note())
    expect(r.headings).toBe(2)
    expect(r.md).toContain('## Highlights\n\n### Ch I\n\n> [!octavo-yellow] Ch I · p. 1')
    expect(r.md).toContain('### Ch II\n\n> [!octavo-yellow] Ch II · p. 9')
    expect(parseHighlights(r.md).map(h => h.id)).toEqual(['a', 'b', 'c'])
    expect(parseThinks(r.md)[0]!.questions[0]!.a).toBe('A')
    expect(r.md.endsWith('## My notes\n\nkeep\n')).toBe(true)
  })
  it('running it again changes nothing', () => {
    const once = groupNoteByChapter(note()).md
    expect(groupNoteByChapter(once)).toEqual({ md: once, headings: 2, changed: false })
  })
})
