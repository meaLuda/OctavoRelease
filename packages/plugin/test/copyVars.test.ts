import { describe, expect, it } from 'vitest'
import { renderTemplate } from '@octavo/shared'
import { copyVars, type CopySource } from '../src/reader/copy'
import type OctavoPlugin from '../src/main'

const plugin = {
  app: { fileManager: { generateMarkdownLink: (f: { path: string }, _from: string, sub: string, label: string) => `[[${f.path}${sub}|${label}]]` } },
  library: { getProps: () => ({}) },
  settings: { defaultColor: 'yellow' },
} as unknown as OctavoPlugin

const src = { book: { path: 'Books/Emma.epub' }, note: null, title: 'Emma', text: 'Emma Woodhouse, handsome, clever, and rich', subpath: '#cfi=epubcfi(/6/4)' } as unknown as CopySource

describe('Copy as variables', () => {
  it('{{link}} is labelled with the quote, {{link_arrow}} with ↗ and the same target', () => {
    const v = copyVars(plugin, src)
    expect(v.link).toBe('[[Books/Emma.epub#cfi=epubcfi(/6/4)|Emma Woodhouse, handsome, clever, and rich]]')
    expect(renderTemplate('{{text}} {{link_arrow}}', v)).toBe('Emma Woodhouse, handsome, clever, and rich [[Books/Emma.epub#cfi=epubcfi(/6/4)|↗]]')
  })
})
