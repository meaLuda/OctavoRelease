import { describe, expect, it } from 'vitest'

describe('BookLibrary.ensureNote', () => {
  it('creates exactly one note when the same book is opened twice at once', async () => {
    const { BookLibrary } = await import('../src/library/BookLibrary')
    const files = new Map<string, any>()
    let creates = 0
    const app: any = {
      vault: {
        getAbstractFileByPath: (p: string) => files.get(p) ?? null,
        getMarkdownFiles: () => [],
        createFolder: async (p: string) => { files.set(p, { path: p }) },
        create: async (p: string) => { creates++; await new Promise(r => setTimeout(r, 10)); const f = { path: p }; files.set(p, f); return f },
      },
      fileManager: { generateMarkdownLink: () => '[[b.epub]]' },
      metadataCache: { getFileCache: () => null },
    }
    const lib = new BookLibrary(app, () => ({ booksFolder: 'Books' } as any))
    const book: any = { path: 'Library/b.epub', basename: 'b', extension: 'epub' }
    const meta = { id: 'x', title: 'B', format: 'epub' }
    const [a, b] = await Promise.all([lib.ensureNote(book, meta), lib.ensureNote(book, meta)])
    expect(a).toBe(b)
    expect(creates).toBe(1)
  })

  it('reuses a just-created note the metadata cache has not indexed yet (no "X 2.md")', async () => {
    const { BookLibrary } = await import('../src/library/BookLibrary')
    const { TFile } = await import('obsidian')
    const mk = (path: string, body: string) => Object.assign(new TFile(), { path, body, extension: 'md' })
    const files = new Map<string, any>([['Books/B.md', mk('Books/B.md', '---\noctavo-id: x\nbook: "[[b.epub]]"\n---\n')]])
    let creates = 0
    const app: any = {
      vault: {
        getAbstractFileByPath: (p: string) => files.get(p) ?? (p === 'Books' ? { path: p } : null),
        getMarkdownFiles: () => [...files.values()].filter(f => f.extension === 'md'),
        cachedRead: async (f: any) => f.body,
        createFolder: async () => {},
        create: async (p: string) => { creates++; const f = mk(p, ''); files.set(p, f); return f },
      },
      fileManager: { generateMarkdownLink: () => '[[b.epub]]' },
      metadataCache: { getFileCache: () => null, getFirstLinkpathDest: () => null },
    }
    const lib = new BookLibrary(app, () => ({ booksFolder: 'Books' } as any))
    const book: any = { path: 'Library/b.epub', basename: 'b', extension: 'epub' }
    const note = await lib.ensureNote(book, { id: 'x', title: 'B', format: 'epub' })
    expect(note.path).toBe('Books/B.md')
    expect(creates).toBe(0)
    expect(lib.noteFor(book)?.path).toBe('Books/B.md')
  })
  it('an imported note is adopted by the same title, not by a title that only contains it ("Dune" vs "Dune Messiah")', async () => {
    const { BookLibrary } = await import('../src/library/BookLibrary')
    const { TFile } = await import('obsidian')
    const mk = (path: string, title: string) => Object.assign(new TFile(), { path, extension: 'md', title })
    const notes = [mk('Books/Dune Messiah.md', 'Dune Messiah'), mk('Books/The Great Gatsby A Novel.md', 'The Great Gatsby: A Novel')]
    const adopted: string[] = []
    const app: any = {
      vault: {
        getAbstractFileByPath: (p: string) => (p === 'Books' ? { path: p } : null),
        getMarkdownFiles: () => notes,
        createFolder: async () => {},
        create: async (p: string) => mk(p, ''),
      },
      fileManager: { generateMarkdownLink: () => '[[x]]', processFrontMatter: async (f: any) => { adopted.push(f.path) } },
      metadataCache: { getFileCache: (f: any) => ({ frontmatter: { title: f.title } }), getFirstLinkpathDest: () => null },
    }
    const lib = new BookLibrary(app, () => ({ booksFolder: 'Books', stats: { finishedByYear: {} } } as any))
    const dune = await lib.ensureNote({ path: 'L/Dune.epub', basename: 'Dune', extension: 'epub' } as any, { id: 'd', title: 'Dune', format: 'epub' })
    expect(dune.path).toBe('Books/Dune.md')
    const gatsby = await lib.ensureNote({ path: 'L/gatsby.epub', basename: 'gatsby', extension: 'epub' } as any, { id: 'g', title: 'The Great Gatsby', format: 'epub' })
    expect(gatsby.path).toBe('Books/The Great Gatsby A Novel.md')
    expect(adopted).toEqual(['Books/The Great Gatsby A Novel.md'])
  })
})

describe('BookLibrary: notes follow the book', () => {
  /** A small fake vault: notes with frontmatter, links that resolve only to books that exist. */
  async function vault(notes: Array<{ path: string; fm: Record<string, unknown>; body?: string }>, books: string[], settings: Record<string, unknown> = {}) {
    const { BookLibrary } = await import('../src/library/BookLibrary')
    const { TFile } = await import('obsidian')
    const files = new Map<string, any>()
    const mkNote = (path: string, fm: Record<string, unknown>, body = '') => Object.assign(new TFile(), { path, extension: 'md', basename: path.split('/').pop()!.replace(/\.md$/, ''), fm, body, stat: { ctime: 1, size: 1 } })
    for (const n of notes) files.set(n.path, mkNote(n.path, n.fm, n.body))
    for (const b of books) files.set(b, Object.assign(new TFile(), { path: b, extension: b.split('.').pop(), basename: b.split('/').pop()!.replace(/\.[^.]+$/, ''), name: b.split('/').pop(), stat: { size: 1234567, ctime: 1 } }))
    let creates = 0
    const renamed: Array<[string, string]> = []
    const app: any = {
      vault: {
        getAbstractFileByPath: (p: string) => files.get(p) ?? (/^(Books|Books\/_Reading Notes)$/.test(p) ? { path: p } : null),
        getMarkdownFiles: () => [...files.values()].filter(f => f.extension === 'md'),
        cachedRead: async (f: any) => f.body,
        createFolder: async () => {},
        create: async (p: string, body: string) => { creates++; const f = mkNote(p, {}, body); files.set(p, f); return f },
        process: async (f: any, fn: (s: string) => string) => { f.body = fn(f.body) },
      },
      fileManager: {
        generateMarkdownLink: (f: any, _src: string, sub = '', alias?: string) => `[[${f.path}${sub}${alias ? `|${alias}` : ''}]]`,
        processFrontMatter: async (f: any, fn: (fm: any) => void) => { fn(f.fm) },
        renameFile: async (f: any, to: string) => { renamed.push([f.path, to]); files.delete(f.path); f.path = to; files.set(to, f) },
      },
      metadataCache: {
        getFileCache: (f: any) => (f.fm ? { frontmatter: f.fm } : null),
        getFirstLinkpathDest: (link: string) => files.get(link) && files.get(link).extension !== 'md' ? files.get(link) : null,
      },
    }
    const s = { booksFolder: 'Books/_Reading Notes', library: { folders: ['Books'] }, notes: { layout: 'single', reconnect: true }, stats: { finishedByYear: {} }, ...settings }
    const lib = new BookLibrary(app, () => s as any)
    return { lib, files, app, renamed, creates: () => creates }
  }
  const SIZE36 = (1234567).toString(36)

  it('a Library note with a placeholder id finds its book again after a rename in Finder: no "Title 2.md"', async () => {
    const v = await vault([{ path: 'Books/_Reading Notes/Edible Forest Gardens Vol 1.md', fm: { 'octavo-id': `lib-${SIZE36}`, book: '[[Books/Old name.pdf]]', title: 'Edible Forest Gardens Vol 1' } }], ['Books/03 Farming/Edible Forest Gardens Vol 1.pdf'])
    const book = v.files.get('Books/03 Farming/Edible Forest Gardens Vol 1.pdf')
    const note = await v.lib.ensureNote(book, { id: '9f2c4d6e8a0b1c3d', title: 'Edible Forest Gardens Vol 1', format: 'pdf' })
    expect(note.path).toBe('Books/_Reading Notes/Edible Forest Gardens Vol 1.md')
    expect(v.creates()).toBe(0)
  })

  it('reconnecting fixes the book link and every highlight link, keeps the id, and says what it did', async () => {
    const { renderHighlight } = await import('@octavo/shared')
    const h = { id: 'k3j2', color: 'yellow' as const, style: 'highlight' as const, created: 'c', anchor: { pdf: { page: 3, beginIndex: 1, beginOffset: 0, endIndex: 1, endOffset: 4 }, quote: { exact: 'Soil', prefix: '', suffix: '' } } }
    const body = `---\nx\n---\n## Highlights\n\n${renderHighlight(h, '[[Books/Old name.pdf#page=3|↗]]')}\n`
    const v = await vault([{ path: 'Books/_Reading Notes/Soil.md', fm: { 'octavo-id': `lib-${SIZE36}`, book: '[[Books/Old name.pdf]]', title: 'Soil' }, body }], ['Books/Farming/Soil.pdf'])
    const said: Array<[string, number]> = []
    v.lib.onReconnected = (title, links) => said.push([title, links])
    const note: any = await v.lib.ensureNote(v.files.get('Books/Farming/Soil.pdf'), { id: 'realhash', title: 'Soil', format: 'pdf' })
    expect(note.fm.book).toBe('[[Books/Farming/Soil.pdf]]')
    expect(note.fm['octavo-id']).toBe(`lib-${SIZE36}`) // no id upgrade: synced stats merge by largest value
    expect(note.body).toContain('[[Books/Farming/Soil.pdf#page=3')
    expect(note.body).not.toContain('Old name')
    expect(said).toEqual([['Soil', 1]])
  })

  it('two books with the same file name in different folders keep their own notes', async () => {
    const v = await vault([{ path: 'Books/_Reading Notes/Notes.md', fm: { 'octavo-id': 'aaaa', book: '[[Books/A/Notes.pdf]]', title: 'Notes' } }], ['Books/A/Notes.pdf', 'Books/B/Notes.pdf'])
    const other = await v.lib.ensureNote(v.files.get('Books/B/Notes.pdf'), { id: 'bbbb', title: 'Notes', format: 'pdf' })
    expect(other.path).toBe('Books/_Reading Notes/Notes 2.md')
  })

  it('mirror mode: a new note goes to the folder mirroring its book', async () => {
    const v = await vault([], ['Books/03 Farming & Homesteading/Edible.pdf'], { notes: { layout: 'mirror', reconnect: true } })
    const note = await v.lib.ensureNote(v.files.get('Books/03 Farming & Homesteading/Edible.pdf'), { id: 'x', title: 'Edible', format: 'pdf' })
    expect(note.path).toBe('Books/_Reading Notes/03 Farming & Homesteading/Edible.md')
  })

  it('mirror mode: a book moved inside Obsidian takes its note along, once', async () => {
    const v = await vault([{ path: 'Books/_Reading Notes/03 Farming/Soil.md', fm: { 'octavo-id': 'x', book: '[[Books/07 Garden/Soil.pdf]]', title: 'Soil' } }], ['Books/07 Garden/Soil.pdf'], { notes: { layout: 'mirror', reconnect: true } })
    v.lib.reindex()
    expect(await v.lib.moveNoteForBook('Books/03 Farming/Soil.pdf', 'Books/07 Garden/Soil.pdf')).toBe('Books/_Reading Notes/07 Garden/Soil.md')
    expect(await v.lib.moveNoteForBook('Books/03 Farming/Soil.pdf', 'Books/07 Garden/Soil.pdf')).toBeNull()
    expect(v.renamed).toEqual([['Books/_Reading Notes/03 Farming/Soil.md', 'Books/_Reading Notes/07 Garden/Soil.md']])
  })

  it('one-folder mode never moves notes', async () => {
    const v = await vault([{ path: 'Books/_Reading Notes/Soil.md', fm: { 'octavo-id': 'x', book: '[[Books/07 Garden/Soil.pdf]]', title: 'Soil' } }], ['Books/07 Garden/Soil.pdf'])
    v.lib.reindex()
    expect(await v.lib.moveNoteForBook('Books/03 Farming/Soil.pdf', 'Books/07 Garden/Soil.pdf')).toBeNull()
  })
})
