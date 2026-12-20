import { describe, expect, it } from 'vitest'
import { parseStudy, recallLine, studyState, titleQuestion, upsertStudy } from '../src/reader/study'
import { HIGHLIGHTS_HEADING, parseHighlights, upsertHighlight } from '@octavo/shared'

describe('Chapter study: a question from the chapter title, no AI needed (design v7, screen 4)', () => {
  it('turns common chapter titles into a question', () => {
    expect(titleQuestion('Chapter II. Of the Principle which gives occasion to the Division of Labour')).toBe('What principle gives occasion to the division of labour?')
    expect(titleQuestion('Chapter III. That the Division of Labour is limited by the Extent of the Market')).toBe('Why is the division of labour limited by the extent of the market?')
    expect(titleQuestion('4. How Habits Form')).toBe('How do habits form?')
    expect(titleQuestion('Of Wages')).toBe('What does this chapter say about wages?')
    expect(titleQuestion('The Soil')).toBe('What does this chapter say about the soil?')
  })
  it('keeps acronyms', () => {
    expect(titleQuestion('Chapter 7: AI and the Law')).toBe('What does this chapter say about AI and the law?')
  })
  it('a chapter named only by its number (most novels) gets a plain question, not "about I?"', () => {
    for (const t of ['I', 'XIV', 'xiv.', '12', '12.', 'Chapter 3', 'CHAPTER IV.', 'Chapter 3:', 'Part II', ''])
      expect(titleQuestion(t), JSON.stringify(t)).toBe('What happens in this chapter, and why does it matter?')
  })
  it('a real word made of Roman-numeral letters is still a title', () => {
    expect(titleQuestion('Mix')).toBe('What does this chapter say about mix?')
    expect(titleQuestion('Civil Disobedience')).toBe('What does this chapter say about civil disobedience?')
  })
})

describe('the Chapter study section of the book note', () => {
  const ch = 'Chapter II. Of the Principle which gives occasion to the Division of Labour'
  const entry = {
    chapter: ch, readFor: ['What principle gives occasion to the division of labour?'], date: '2026-12-20',
    points: ['The division of labour grows out of a natural habit of trading.', 'You get help by showing people what they gain.'],
    compared: { source: 'AI summary', rows: [{ text: 'Division of labour comes from a propensity to truck, barter and exchange.', ok: true }, { text: 'Differences in talent are more the effect than the cause.', ok: false, link: '[[B.epub#cfi=x|↗]]' }] },
  }
  const block = [
    '## Chapter study',
    `### ${ch}`,
    '**Read for**',
    '- What principle gives occasion to the division of labour?',
    '**From memory** · 2026-12-20',
    '1. The division of labour grows out of a natural habit of trading.',
    '2. You get help by showing people what they gain.',
    '**Compared with** AI summary · 1 of 2 key points',
    '- [x] Division of labour comes from a propensity to truck, barter and exchange.',
    '- [ ] Differences in talent are more the effect than the cause. [[B.epub#cfi=x|↗]]',
  ].join('\n')

  it('goes after Highlights as its own section; new highlights still land in Highlights', () => {
    const hl = (id: string) => ({ id, color: 'yellow' as const, style: 'highlight' as const, created: 'c', anchor: { cfi: id, quote: { exact: id, prefix: '', suffix: '' } } })
    let md = upsertHighlight(`# B\n\n${HIGHLIGHTS_HEADING}\n`, hl('a1'), 'L')
    md = upsertStudy(md, entry)
    expect(md).toContain(`^oct-a1\n\n${block}\n`)
    md = upsertHighlight(md, hl('b2'), 'L')
    expect(md.indexOf('^oct-b2')).toBeLessThan(md.indexOf('## Chapter study'))
    expect(parseHighlights(md).map(h => h.id)).toEqual(['a1', 'b2'])
  })

  it('studying the same chapter again replaces its part; another chapter is added after it', () => {
    let md = upsertStudy('# B\n', entry)
    md = upsertStudy(md, { ...entry, points: ['Only one point now.'] })
    expect(md.match(/### Chapter II/g)).toHaveLength(1)
    expect(md).toContain('1. Only one point now.')
    md = upsertStudy(md, { chapter: 'Chapter III', readFor: ['Why?'] })
    expect(md.indexOf('### Chapter III')).toBeGreaterThan(md.indexOf('### Chapter II'))
  })

  it('a section of the reader own after Chapter study is kept', () => {
    const md = upsertStudy('# B\n\n## Highlights\n\n## My thoughts\n\nkeep me\n', entry)
    expect(md.endsWith('## My thoughts\n\nkeep me\n')).toBe(true)
    expect(md.indexOf('## Chapter study')).toBeLessThan(md.indexOf('## My thoughts'))
  })

  it('the recall line', () => {
    expect(recallLine(entry.compared.rows)).toBe('1 of 2 key points recalled')
  })
})

describe('review fix: Chapter study never overwrites what was written before', () => {
  const ch = 'Chapter II. Of the Principle'
  it('reads the chapter part back: questions, points, the comparison and its ticks', () => {
    const md = upsertStudy('# B\n', { chapter: ch, readFor: ['Q1?', 'My own question?'], points: ['P1'], date: '2026-12-20', compared: { source: 'My highlights', rows: [{ text: 'H1', ok: true, link: '[[B.pdf#page=3|↗]]' }, { text: 'H2', ok: false }] } })
    expect(parseStudy(md, ch)).toEqual({ chapter: ch, readFor: ['Q1?', 'My own question?'], points: ['P1'], date: '2026-12-20', compared: { source: 'My highlights', rows: [{ text: 'H1', ok: true, link: '[[B.pdf#page=3|↗]]' }, { text: 'H2', ok: false }] }, extra: [] })
    expect(parseStudy(md, 'Chapter III')).toBeNull()
  })
  it('lines the reader typed inside the part are kept when it is saved again', () => {
    let md = upsertStudy('# B\n', { chapter: ch, readFor: ['Q1?'] })
    md = md.replace('- Q1?', '- Q1?\nMy own thoughts on this chapter.')
    md = upsertStudy(md, { chapter: ch, readFor: ['Q1?'], points: ['P1'] })
    expect(md).toContain('My own thoughts on this chapter.')
    expect(md).toContain('1. P1')
  })
})

describe('review fix: reopening Study carries on from the note', () => {
  it('questions (the title one marked as such), points, ticks and the comparison source come back; After reading when points exist', () => {
    const ch = 'Chapter II. Of the Principle which gives occasion to the Division of Labour'
    const s = studyState({ chapter: ch, readFor: [titleQuestion(ch), 'Mine?'], points: ['P1'], compared: { source: 'AI summary', rows: [{ text: 'K', ok: true }] }, extra: [] }, ch)
    expect(s).toEqual({ qs: [{ text: titleQuestion(ch), source: 'title' }, { text: 'Mine?', source: 'yours' }], points: ['P1', '', ''], rows: [{ text: 'K', ok: true }], compare: 'ai', tab: 'after' })
  })
  it('nothing in the note yet: the question from the title, Before reading', () => {
    expect(studyState(null, 'Of Wages')).toEqual({ qs: [{ text: 'What does this chapter say about wages?', source: 'title' }], points: ['', '', ''], rows: [], compare: null, tab: 'before' })
  })
})
