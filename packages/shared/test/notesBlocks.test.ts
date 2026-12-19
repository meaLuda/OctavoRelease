import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHighlights, removeHighlight, renderHighlight, upsertHighlight, type Highlight } from '../src'

const hl = (over: Partial<Highlight> = {}): Highlight => ({
  id: 'abc123', color: 'yellow', style: 'highlight', label: 'Ch. 1', created: '2026-10-05T10:00:00.000Z',
  anchor: { cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:5)', quote: { exact: 'Hello world', prefix: 'say: ', suffix: ' end' } },
  ...over,
})

/** Parse every highlight, then save each back with its own link line: a note Octavo wrote must not change. */
const saveAll = (md: string) => parseHighlights(md).reduce((m, h) => upsertHighlight(m, h, h.link ?? ''), md)

describe('highlight block boundaries', () => {
  it('keeps the link line of each highlight', () => {
    const md = upsertHighlight('# B\n', hl(), '[[b.epub#cfi=x|↗]]')
    expect(parseHighlights(md)[0]!.link).toBe('[[b.epub#cfi=x|↗]]')
  })

  it('two highlight callouts with no blank line between them are both found, and saving the first keeps the second', () => {
    const a = renderHighlight(hl({ id: 'aaa' }), 'LA'), b = renderHighlight(hl({ id: 'bbb', color: 'blue' }), 'LB')
    const md = `## Highlights\n\n${a}\n${b}\n`
    expect(parseHighlights(md).map(h => h.id)).toEqual(['aaa', 'bbb'])
    const edited = upsertHighlight(md, { ...hl({ id: 'aaa' }), color: 'green' }, 'LA')
    expect(parseHighlights(edited).map(h => [h.id, h.color])).toEqual([['aaa', 'green'], ['bbb', 'blue']])
  })

  it('a block ends at the line after its meta line: quoted lines a reader added after it are kept when the highlight is saved', () => {
    const md = `${renderHighlight(hl(), 'L')}\n> my own line after the meta\n`
    expect(parseHighlights(md)[0]!.lines).toEqual([0, 4])
    expect(upsertHighlight(md, hl({ color: 'pink' }), 'L')).toContain('> my own line after the meta')
  })

  it('never crosses a blank line or a line without ">"', () => {
    const md = `> [!octavo-yellow] Ch\n> Hello\n\n> L\n> %%octavo:{"id":"x","p":"","s":"","c":"c"}%% ^oct-x\n`
    expect(parseHighlights(md)).toEqual([])
  })

  it('a callout without a meta line does not hide the highlight right after it', () => {
    const md = `> [!octavo-yellow] typed by hand\n> just a quote\n${renderHighlight(hl({ id: 'zzz' }), 'L')}\n`
    expect(parseHighlights(md).map(h => h.id)).toEqual(['zzz'])
  })

  it('a Think with block ([!octavo-think]) is not read as a highlight', () => {
    const md = `${renderHighlight(hl(), 'L')}\n\n> [!octavo-think]- Inversion: what would make this fail?\n> 1. Why?\n>    A:\n>\n> [About this method](https://untools.co/inversion) %%octavo-think:{"for":"abc123","m":"inversion"}%%\n`
    expect(parseHighlights(md).map(h => h.id)).toEqual(['abc123'])
  })

  it('removing a highlight still removes exactly its block', () => {
    const md = upsertHighlight(upsertHighlight('## Highlights\n', hl({ id: 'aaa' }), 'LA'), hl({ id: 'bbb' }), 'LB')
    expect(removeHighlight(md, 'aaa')).toBe(upsertHighlight('## Highlights\n', hl({ id: 'bbb' }), 'LB'))
  })
})

describe('golden: parse then save gives back exactly the same note', () => {
  it('for synthetic notes covering notes, tags, paragraphs, PDF anchors and folded callouts', () => {
    let md = '---\noctavo-id: abc\n---\n# Book\n\n## Highlights\n'
    md = upsertHighlight(md, hl({ id: 'a1', note: 'A thought\n\nsecond para', tags: ['idea'] }), '[[b.epub#cfi=1|↗]]')
    md = upsertHighlight(md, hl({ id: 'a2', anchor: { quote: { exact: 'Para one\n\nPara two', prefix: '', suffix: '' } } }), '[[b.epub#cfi=2|↗]]')
    md = upsertHighlight(md, hl({ id: 'a3', anchor: { pdf: { page: 3, beginIndex: 1, beginOffset: 2, endIndex: 3, endOffset: 4 }, quote: { exact: 'pdf text #1', prefix: '', suffix: '' } } }), '[[b.pdf#page=3|↗]]')
    md += '\n## My notes\n\nfree text\n'
    expect(saveAll(md)).toBe(md)
  })

  // Runs on a real vault copy when OCTAVO_GOLDEN_DIR is set (read only): every book note with Octavo highlights.
  const dir = process.env.OCTAVO_GOLDEN_DIR
  it.runIf(!!dir)('for every book note under OCTAVO_GOLDEN_DIR', () => {
    const notes: string[] = []
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        if (n.startsWith('.')) continue
        const p = join(d, n)
        if (statSync(p).isDirectory()) walk(p)
        else if (n.endsWith('.md') && readFileSync(p, 'utf8').includes('%%octavo:{')) notes.push(p)
      }
    }
    walk(dir!)
    expect(notes.length).toBeGreaterThan(0)
    for (const p of notes) {
      const md = readFileSync(p, 'utf8')
      expect(saveAll(md), p).toBe(md)
    }
    console.log(`golden: ${notes.length} book notes round-trip byte for byte`)
  })
})
