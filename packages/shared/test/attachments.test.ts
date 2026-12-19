import { describe, expect, it } from 'vitest'
import {
  addThink, attachmentsOf, findAttachments, insertAttachment, parseHighlights, parseThinks, permanentLinkLine, relinkHighlight, removeAttachments, removeHighlight,
  renderHighlight, renderThink, upsertHighlight, upsertThink, type Highlight, type ThinkBlock,
} from '../src'

const hl = (over: Partial<Highlight> = {}): Highlight => ({
  id: 'k3j2', color: 'yellow', style: 'highlight', label: 'Chapter II', created: '2026-12-20T10:00:00.000Z',
  anchor: { cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:9)', quote: { exact: 'It is not from the benevolence of the butcher…', prefix: '', suffix: '' } },
  ...over,
})
const LINK = '[[The Wealth of Nations.epub#cfi=x|↗]]'
const think = (over: Partial<Omit<ThinkBlock, 'lines'>> = {}): Omit<ThinkBlock, 'lines'> => ({
  for: 'k3j2', method: 'inversion', title: 'Inversion: what would make this fail?', about: 'https://untools.co/inversion',
  questions: [{ q: 'When would appealing to self-interest not get you your dinner?', a: 'When the other person has nothing to gain.' }, { q: 'Where is the opposite true?', a: '' }],
  ...over,
})
const note = () => upsertHighlight('# The Wealth of Nations\n\n## Highlights\n', hl(), LINK)

describe('Think with block', () => {
  it('renders folded, with answers on A: lines and the method link carrying the meta', () => {
    expect(renderThink(think())).toBe([
      '> [!octavo-think]- Inversion: what would make this fail?',
      '> 1. When would appealing to self-interest not get you your dinner?',
      '>    A: When the other person has nothing to gain.',
      '> 2. Where is the opposite true?',
      '>    A:',
      '>',
      '> [About this method](https://untools.co/inversion) %%octavo-think:{"for":"k3j2","m":"inversion"}%%',
    ].join('\n'))
  })

  it('is written after one blank line below its highlight, and parses back', () => {
    const md = upsertThink(note(), think())
    expect(md).toContain(`^oct-k3j2\n\n> [!octavo-think]-`)
    const [t] = parseThinks(md)
    expect(t).toMatchObject({ for: 'k3j2', method: 'inversion', title: 'Inversion: what would make this fail?', about: 'https://untools.co/inversion' })
    expect(t!.questions).toEqual(think().questions)
  })

  it('saving answers replaces the same block (same highlight and method); another method gets its own block', () => {
    let md = upsertThink(note(), think())
    md = upsertThink(md, think({ questions: [{ q: 'Q1', a: 'yes' }] }))
    expect(parseThinks(md)).toHaveLength(1)
    expect(parseThinks(md)[0]!.questions).toEqual([{ q: 'Q1', a: 'yes' }])
    md = upsertThink(md, think({ method: 'feynman', title: 'Feynman', questions: [{ q: 'Explain it simply', a: '' }] }))
    expect(parseThinks(md).map(x => x.method)).toEqual(['inversion', 'feynman'])
  })

  it('survives highlight edits (colour, note) and is not read as a highlight', () => {
    let md = upsertThink(note(), think())
    md = upsertHighlight(md, hl({ color: 'blue', note: 'my note' }), LINK)
    expect(parseHighlights(md).map(h => [h.id, h.color])).toEqual([['k3j2', 'blue']])
    expect(parseThinks(md)[0]!.questions[0]!.a).toBe('When the other person has nothing to gain.')
  })

  it('a new highlight goes after the previous highlight and its attachments', () => {
    let md = upsertThink(note(), think())
    md = upsertHighlight(md, hl({ id: 'zz9', anchor: { cfi: 'c', quote: { exact: 'Second', prefix: '', suffix: '' } } }), LINK)
    const think0 = md.indexOf('[!octavo-think]'), second = md.indexOf('^oct-zz9')
    expect(think0).toBeGreaterThan(0)
    expect(second).toBeGreaterThan(think0)
  })
})

describe('permanent note link', () => {
  it('is a paragraph after a blank line, after any think block', () => {
    let md = upsertThink(note(), think())
    md = insertAttachment(md, 'k3j2', permanentLinkLine('Notes/Trade runs on what the other side gains', 'Trade runs on what the other side gains', 'k3j2'))
    expect(md).toContain('%%octavo-think:{"for":"k3j2","m":"inversion"}%%\n\nPermanent note: [[Notes/Trade runs on what the other side gains|Trade runs on what the other side gains]] %%octavo-for:k3j2%%')
    expect(findAttachments(md, 'k3j2').map(a => a.kind)).toEqual(['think', 'link'])
  })
})

describe('removing a highlight', () => {
  it('removes its think block and permanent-note link too, and nothing else', () => {
    const other = hl({ id: 'zz9', anchor: { cfi: 'c', quote: { exact: 'Second', prefix: '', suffix: '' } } })
    const before = upsertHighlight(note(), other, LINK)
    let md = upsertThink(before, think())
    md = insertAttachment(md, 'k3j2', permanentLinkLine('Notes/P', 'P', 'k3j2'))
    md = upsertThink(md, think({ for: 'zz9', questions: [{ q: 'Other', a: '' }] }))
    const out = removeHighlight(md, 'k3j2')
    expect(parseHighlights(out).map(h => h.id)).toEqual(['zz9'])
    expect(findAttachments(out).map(a => a.for)).toEqual(['zz9'])
    expect(out).not.toContain('Permanent note')
    expect(removeHighlight(upsertThink(before, think({ for: 'zz9', questions: [{ q: 'Other', a: '' }] })), 'zz9')).toBe(removeHighlight(before, 'zz9'))
  })

  it('says whether there is something to lose (answers or a permanent-note link), so Octavo can ask first', () => {
    expect(attachmentsOf(note(), 'k3j2')).toEqual({ think: 0, answered: false, permanent: false })
    expect(attachmentsOf(upsertThink(note(), think({ questions: [{ q: 'Q', a: '' }] })), 'k3j2')).toEqual({ think: 1, answered: false, permanent: false })
    expect(attachmentsOf(upsertThink(note(), think()), 'k3j2')).toEqual({ think: 1, answered: true, permanent: false })
    expect(attachmentsOf(insertAttachment(note(), 'k3j2', permanentLinkLine('N', 'N', 'k3j2')), 'k3j2').permanent).toBe(true)
  })

  it('removeAttachments leaves the highlight in place', () => {
    const md = upsertThink(note(), think())
    expect(removeAttachments(md, 'k3j2')).toBe(note())
  })
})

describe('rendered highlight is unchanged by attachments support', () => {
  it('a plain note has no attachments', () => {
    expect(findAttachments(`${renderHighlight(hl(), LINK)}\n`)).toEqual([])
  })
})

describe('review fix: Think with never erases answers', () => {
  it('adding a method that is already under the highlight leaves it as it is (answers and extra answer lines kept)', () => {
    let md = upsertThink(note(), think())
    md = md.replace('>    A: When the other person has nothing to gain.', '>    A: When the other person has nothing to gain.\n>       And a second line of my answer.')
    const r = addThink(md, think({ questions: [{ q: 'When would appealing to self-interest not get you your dinner?', a: '' }] }))
    expect(r).toEqual({ md, added: false })
  })
  it('a method not yet there is added', () => {
    const r = addThink(note(), think())
    expect(r.added).toBe(true)
    expect(parseThinks(r.md)).toHaveLength(1)
  })
  it('an answer that runs onto more lines is read whole', () => {
    const md = upsertThink(note(), think()).replace('>    A: When the other person has nothing to gain.', '>    A: When the other person has nothing to gain.\n>       And a second line.')
    expect(parseThinks(md)[0]!.questions[0]!.a).toBe('When the other person has nothing to gain.\nAnd a second line.')
  })
})

describe('review fix: reconnecting a book changes only the ↗ link line', () => {
  const NEW = '[[Books/Moved/The Wealth of Nations.epub#cfi=x|↗]]'
  it('a folded highlight stays folded, and a line typed between the link and the meta stays', () => {
    const md = note().replace('> [!octavo-yellow] Chapter II', '> [!octavo-yellow]- Chapter II').replace(`> ${LINK}\n`, `> ${LINK}\n> my own line\n`)
    const out = relinkHighlight(md, 'k3j2', NEW)
    expect(out).toBe(md.replace(`> ${LINK}\n`, `> ${NEW}\n`))
  })
  it('a markdown-style ↗ link is replaced too; an unchanged link leaves the note as it is', () => {
    const mdLink = '[↗](The%20Wealth%20of%20Nations.epub#cfi=x)'
    const md = upsertHighlight('# B\n\n## Highlights\n', hl(), mdLink)
    expect(relinkHighlight(md, 'k3j2', NEW)).toBe(md.replace(`> ${mdLink}\n`, `> ${NEW}\n`))
    expect(relinkHighlight(note(), 'k3j2', LINK)).toBe(note())
  })
})
