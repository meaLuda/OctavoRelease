import { ItemView, Menu, Notice, Platform, TFile, WorkspaceLeaf, moment, normalizePath, setIcon, loadPdfJs, debounce, type ViewStateResult } from 'obsidian'
import { besideLeaf, canPopout } from '../platform'
import { cleanBookName, isJunkTitle, normalizeAuthors, tidyTitle } from '@octavo/shared'
import { makeBook, type Book } from '@octavo/foliate/view.js'
import type OctavoPlugin from '../main'
import { BOOK_EXTENSIONS } from './BookLibrary'
import { metaCache, metaKey } from './metaCache'
import { CollectionModal, TextPromptModal } from '../reader/modals'
import { parseStub, STUB_MAX } from '../cloud/stub'
import { openPdfDocument } from '../pdf/source'
import type { PdfjsLibModule } from '../pdf/pdfjs'
import { propText } from './dedupe'
import {
  FACETS, FACET_LABEL, collectionEdit, describeFilter, emptyFilter, facetCount, facetValues, folderLine, folderShelves, folderShelfLabel, inFolder,
  isEmptyFilter, makeSmartCollection, matchesFilter, moveItem, normalizeFilter, renameCollectionInSmart, seriesOf, tagsOf, toggleFacet, upNextOrder,
  type Facet, type LibFilter,
} from './organise'
import { FolderSuggestModal, RateModal } from './libraryModals'
import { proBadge } from '../cloud/proUi'
import { FacetSuggestModal, onContextOrLongPress } from './filterUi'
import { askToConfirm } from '../compat'
import { FolderPickModal } from './FolderPickModal'
import { renameShelfKey } from './pathKeys'

export const LIBRARY_VIEW = 'octavo-library'
/** This device's last Library shelf (app.saveLocalStorage is per vault). */
const SHELF_KEY = 'octavo-library-shelf'

/** A cover placeholder remembers its book until the cover is extracted. */
type ItemEl = Element & { __item?: BookItem }

type Shelf = 'all' | 'reading' | 'want' | 'finished' | 'new' | `c:${string}` | `s:${string}` | `f:${string}`

interface BookItem {
  file: TFile
  path: string
  note: TFile | null
  title: string
  author?: string
  status: 'reading' | 'want' | 'finished' | 'abandoned' | 'new'
  progress: number
  lastRead: number
  added: number
  collections: string[]
  tags: string[]
  series?: string
  highlights: number
  /** 1 to 5, from the note's `rating`; 0 = not rated */
  rating: number
  cover: string | null // resource URL or blob URL
  format: string
  cloud: boolean
}

/**
 * The Octavo Library: a calm, Apple-Books-style shelf of the books in your
 * vault. Every entry is backed by a normal book note (properties = data), so
 * collections and statuses also work in Bases, search and Dataview.
 */
export class LibraryView extends ItemView {
  private shelf: Shelf = 'all'
  private query = ''
  /** Facet filter (folder, tag, series, author, format) shown as removable pills. */
  private filter: LibFilter = emptyFilter()
  /** Smart collection whose filters are loaded for editing ("Update" replaces its spec). */
  private editingSmart: string | null = null
  private items: BookItem[] = []
  /** One image URL per cover (by file version), reused across redraws instead of a new one each time. */
  private coverUrls = new Map<string, string>()
  private queue: BookItem[] = []
  private working = false
  private io: IntersectionObserver | null = null
  private bodyEl!: HTMLElement
  private refreshSoon = debounce(() => this.refresh(), 400, true)
  /** Select mode: a plain click ticks a book (Cmd/Ctrl-click still opens it in a new tab). Paths of the ticked books. */
  private selecting = false
  private selected = new Set<string>()
  /** The shelf was set by the workspace (setState); otherwise a fresh Library starts from this device's last shelf. */
  private shelfRestored = false

  constructor(leaf: WorkspaceLeaf, private plugin: OctavoPlugin) { super(leaf) }
  getViewType() { return LIBRARY_VIEW }

  // The shelf is part of the view's state (kept with the workspace layout) and, per device, in local storage.
  getState(): Record<string, unknown> { return { ...super.getState(), shelf: this.shelf } }
  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const shelf = (state as { shelf?: unknown } | null)?.shelf
    if (typeof shelf === 'string' && shelf) { this.shelf = shelf as Shelf; this.shelfRestored = true }
    await super.setState(state, result)
    if (this.bodyEl) this.render()
  }
  private setShelf(id: Shelf) {
    this.shelf = id
    this.app.saveLocalStorage(SHELF_KEY, id)
    this.app.workspace.requestSaveLayout()
    this.render()
  }
  getDisplayText() { return 'Library' }
  getIcon() { return 'octavo' }

  async onOpen() {
    await this.plugin.ready
    if (!this.shelfRestored) { const saved: unknown = this.app.loadLocalStorage(SHELF_KEY); if (typeof saved === 'string' && saved) this.shelf = saved as Shelf }
    this.contentEl.empty()
    this.contentEl.addClass('octavo-library')
    this.bodyEl = this.contentEl.createDiv({ cls: 'octavo-lib' })
    this.registerEvent(this.app.metadataCache.on('changed', f => { if (this.plugin.library.bookForNote(f)) this.refreshSoon() }))
    // Watch folders: books dropped (or moved) into the scanned folders appear without reopening the library.
    // A copy can arrive empty and grow, so a book file's first 'modify' also counts (PDF size threshold).
    const watched = (f: unknown): f is TFile => this.plugin.settings.library.watch && f instanceof TFile && this.isBookExt(f)
    this.registerEvent(this.app.vault.on('create', f => { if (watched(f) && this.isCandidate(f)) this.refreshSoon() }))
    // a book listed while still empty (a copy in progress) is redrawn once it has content, for its cover and placeholder check
    this.registerEvent(this.app.vault.on('modify', f => { if (watched(f) && (!this.items.some(i => i.file === f) ? this.isCandidate(f) : this.items.some(i => i.file === f && (i.cloud || !i.cover)))) this.refreshSoon() }))
    this.registerEvent(this.app.vault.on('delete', () => this.refreshSoon()))
    this.registerEvent(this.app.vault.on('rename', () => this.refreshSoon()))
    this.refresh()
    FolderPickModal.maybeAsk(this.plugin, () => this.refresh())
  }

  /** A folder was renamed in the vault: a folder shelf on it (or under it) follows. */
  folderRenamed(from: string, to: string) {
    const next = renameShelfKey(this.shelf, from, to) as Shelf
    if (next !== this.shelf) { this.shelf = next; this.refreshSoon() }
  }

  async onClose() {
    this.io?.disconnect()
    for (const u of this.coverUrls.values()) URL.revokeObjectURL(u)
    this.coverUrls.clear()
  }

  // ───────────────────────── data ─────────────────────────

  private isBookExt(f: TFile): boolean {
    return (BOOK_EXTENSIONS as readonly string[]).includes(f.extension) || f.extension === 'pdf'
  }

  /** Small files read to tell a Cloud placeholder from a tiny or still-arriving book (path → [mtime, is placeholder]). */
  private stubCheck = new Map<string, [number, boolean]>()

  /** A Cloud placeholder: small, and its text says so. Until a small file is read it counts as one; then the library redraws. */
  private isStub(f: TFile): boolean {
    if (f.stat.size === 0 || f.stat.size > STUB_MAX) return false
    const known = this.stubCheck.get(f.path)
    if (known && known[0] === f.stat.mtime) return known[1]
    this.stubCheck.set(f.path, [f.stat.mtime, true])
    void this.app.vault.read(f).then(t => {
      const stub = !!parseStub(t)
      this.stubCheck.set(f.path, [f.stat.mtime, stub])
      if (!stub) this.refreshSoon()
    }).catch(() => {})
    return true
  }

  private isCandidate(f: TFile): boolean {
    const lib = this.plugin.settings.library
    if (lib.hidden.includes(f.path)) return false
    if (!this.isBookExt(f)) return false
    if (lib.folders.length && !lib.folders.some(d => f.path.startsWith(normalizePath(d) + '/'))) {
      return !!this.plugin.library.noteFor(f)
    }
    if (f.extension === 'pdf') {
      // PDFs: books, not receipts. Small PDFs count only once you've opened them as a book.
      return !!this.plugin.library.noteFor(f) || f.stat.size >= lib.minPdfMB * 1024 * 1024 || this.isStub(f)
    }
    return true
  }

  private collect(): BookItem[] {
    const out: BookItem[] = []
    for (const f of this.app.vault.getFiles()) {
      if (!this.isCandidate(f)) continue
      const note = this.plugin.library.noteFor(f)
      const fm = note ? this.plugin.library.getProps(note) : {}
      const clean = cleanBookName(f.name)
      const coverFile = note ? this.linkTarget(fm.cover, note.path) : null
      const status = (typeof fm.status === 'string' && ['reading', 'want', 'finished', 'abandoned'].includes(fm.status) ? fm.status : note ? 'reading' : 'new') as BookItem['status']
      const lastRead = fm['last-read'] ? moment(propText(fm['last-read'])).valueOf() : 0
      out.push({
        file: f, note, path: f.path,
        title: propText(fm.title ?? clean.title),
        author: normalizeAuthors(fm.author) ?? clean.author,
        status: status === 'reading' && !(Number(fm.progress) > 0) && !lastRead ? 'new' : status,
        progress: Number(fm.progress) || 0,
        lastRead,
        added: f.stat.ctime,
        collections: toList(fm.collections),
        tags: tagsOf(fm.tags),
        series: seriesOf(fm.series),
        highlights: Number(fm.highlights) || 0,
        rating: Math.max(0, Math.min(5, Math.round(Number(fm.rating) || 0))),
        cover: coverFile ? this.app.vault.getResourcePath(coverFile) : null,
        format: f.extension,
        cloud: this.isStub(f),
      })
    }
    return out
  }

  private linkTarget(v: unknown, source: string): TFile | null {
    if (typeof v !== 'string') return null
    const m = /\[\[([^\]|#]+)/.exec(v)
    return this.app.metadataCache.getFirstLinkpathDest(m ? m[1] : v, source)
  }

  refresh() {
    this.items = this.collect()
    this.render()
  }

  // ───────────────────────── render ─────────────────────────

  private render() {
    const root = this.bodyEl
    const lib = this.plugin.settings.library
    root.empty()
    this.io?.disconnect()
    this.io = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { this.io?.unobserve(e.target); this.enqueue((e.target as ItemEl).__item) } }, { root: this.contentEl, rootMargin: '400px' })

    // header
    const head = root.createDiv({ cls: 'octavo-lib-head' })
    const titleWrap = head.createDiv({ cls: 'octavo-lib-titlewrap' })
    titleWrap.createEl('h1', { cls: 'octavo-lib-title', text: 'Library' })
    titleWrap.createDiv({ cls: 'octavo-lib-count', text: `${this.items.length} book${this.items.length === 1 ? '' : 's'}` })
    const tools = head.createDiv({ cls: 'octavo-lib-tools' })
    const search = tools.createEl('input', { cls: 'octavo-lib-search', attr: { type: 'search', placeholder: 'Search title or author', 'aria-label': 'Search library' } })
    search.value = this.query
    search.oninput = () => { this.query = search.value; this.renderShelf(grid) }
    const sort = tools.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Sort' } })
    for (const [v, l] of [['recent', 'Recently read'], ['added', 'Recently added'], ['title', 'Title'], ['author', 'Author'], ['progress', 'Progress']] as const) {
      const o = sort.createEl('option', { text: l, value: v }); if (v === lib.sort) o.selected = true
    }
    sort.onchange = () => { lib.sort = sort.value as typeof lib.sort; void this.plugin.saveSettings(); this.renderShelf(grid) }
    // Grid | Compact | List (design v7, screen 8)
    const views = tools.createDiv({ cls: 'octavo-seg octavo-lib-views', attr: { role: 'group', 'aria-label': 'View' } })
    for (const [v, l] of [['grid', 'Grid'], ['compact', 'Compact'], ['list', 'List']] as const) {
      const b = views.createEl('button', { text: l, cls: lib.mode === v ? 'is-active' : '', attr: { 'aria-pressed': String(lib.mode === v) } })
      b.onclick = () => { lib.mode = v; void this.plugin.saveSettings(); this.render() }
    }
    const sel = tools.createEl('button', { cls: `octavo-lib-select${this.selecting ? ' is-active' : ''}`, text: this.selecting ? 'Done' : 'Select' })
    sel.onclick = () => this.toggleSelecting()
    const cloudLib = tools.createEl('button', { cls: 'octavo-lib-cloudlib', attr: { 'aria-label': 'Cloud library' } })
    setIcon(cloudLib.createSpan({ cls: 'octavo-lib-chip-icon' }), 'book-open')
    cloudLib.createSpan({ text: 'Cloud library' })
    if (this.plugin.proBadgeShown('library')) proBadge(cloudLib)
    cloudLib.onclick = () => void this.plugin.cloudLibrary()
    const add = tools.createEl('button', { cls: 'mod-cta octavo-lib-add', text: 'Add books' })
    add.onclick = () => void this.addBooks()

    // continue reading
    // a book dismissed with × stays out of Continue reading until it is read again
    const dismissed = this.plugin.settings.library.continueDismissed ?? {}
    const recent = this.items.filter(i => i.status === 'reading' && i.lastRead && !(dismissed[i.file.path] >= i.lastRead)).sort((a, b) => b.lastRead - a.lastRead).slice(0, 3)
    if (recent.length && !this.query) {
      const cont = root.createDiv({ cls: 'octavo-lib-continue' })
      cont.createDiv({ cls: 'octavo-lib-section', text: 'Continue reading' })
      const row = cont.createDiv({ cls: 'octavo-lib-continue-row' })
      for (const it of recent) {
        const card = row.createDiv({ cls: 'octavo-lib-hero', attr: { role: 'button', tabindex: '0' } })
        this.coverEl(card.createDiv({ cls: 'octavo-lib-hero-cover' }), it)
        const info = card.createDiv({ cls: 'octavo-lib-hero-info' })
        info.createDiv({ cls: 'octavo-lib-hero-title', text: it.title })
        if (it.author) info.createDiv({ cls: 'octavo-lib-hero-author', text: it.author })
        const bar = info.createDiv({ cls: 'octavo-lib-bar' }); bar.setCssProps({ '--p': `${it.progress * 100}%` })
        info.createDiv({ cls: 'octavo-lib-hero-meta', text: `${Math.round(it.progress * 100)}% · ${moment(it.lastRead).fromNow()}` })
        const resume = info.createEl('button', { cls: 'mod-cta', text: 'Resume' })
        resume.onclick = e => { e.stopPropagation(); this.openBook(it, false) }
        const x = card.createEl('button', { cls: 'clickable-icon octavo-lib-hero-close', attr: { 'aria-label': 'Remove from continue reading' } })
        setIcon(x, 'x')
        x.onclick = async e => {
          e.stopPropagation()
          const lib = this.plugin.settings.library
          lib.continueDismissed = { ...(lib.continueDismissed ?? {}), [it.file.path]: it.lastRead }
          await this.plugin.saveSettings()
          this.render()
        }
        this.wireCard(card, it)
      }
    }

    if (!this.query && this.shelf === 'all') this.renderBoxes(root)

    // shelves: status, then folders (design v7: All · Reading · Not started · Finished | folders), then collections
    const chips = root.createDiv({ cls: 'octavo-lib-chips', attr: { role: 'tablist' } })
    const count = (f: (i: BookItem) => boolean) => this.items.filter(f).length
    const shelves: Array<[Shelf, string, number]> = [
      ['all', 'All', this.items.length],
      ['reading', 'Reading', count(i => i.status === 'reading')],
      ['want', 'Want to read', count(i => i.status === 'want')],
      ['new', 'Not started', count(i => i.status === 'new')],
      ['finished', 'Finished', count(i => i.status === 'finished')],
    ]
    const folders = lib.folderShelves ? folderShelves(this.items, lib.folders) : []
    if (this.shelf.startsWith('f:') && !folders.some(f => f.key === this.shelf)) this.shelf = 'all'
    const cols = [...new Set(this.items.flatMap(i => i.collections))].sort()
    for (const c of cols) shelves.push([`c:${c}`, c, count(i => i.collections.includes(c))])
    const smart = lib.smart ?? []
    if (this.shelf.startsWith('s:') && !smart.some(x => `s:${x.id}` === this.shelf)) this.shelf = 'all'
    for (const x of smart) shelves.push([`s:${x.id}`, x.name, count(i => matchesFilter(i, x.filter))])
    const chip = (id: Shelf, label: string, n: number, icon?: string, title?: string) => {
      const kind = id.startsWith('c:') ? ' is-collection' : id.startsWith('s:') ? ' is-smart' : id.startsWith('f:') ? ' is-folder' : ''
      const b = chips.createEl('button', { cls: `octavo-lib-chip${this.shelf === id ? ' is-active' : ''}${kind}`, attr: { role: 'tab', 'aria-selected': String(this.shelf === id), 'data-shelf': id, ...(title ? { title } : {}) } })
      if (icon) setIcon(b.createSpan({ cls: 'octavo-lib-chip-icon' }), icon)
      b.createSpan({ text: label })
      b.createSpan({ cls: 'octavo-lib-chip-n', text: String(n) })
      b.onclick = () => this.setShelf(id)
      if (id.startsWith('c:')) onContextOrLongPress(b, e => this.collectionMenu(id.slice(2), e))
      if (id.startsWith('s:')) onContextOrLongPress(b, e => this.smartMenu(id.slice(2), e))
    }
    for (const [id, label, n] of shelves.slice(0, 5)) {
      // Want to read lives in the Up next box now; its chip shows only while it is the open shelf
      if (id === 'want' && this.shelf !== 'want') continue
      if (n === 0 && id !== 'all' && id !== this.shelf) continue
      chip(id, label, n, id === 'finished' ? 'check' : undefined)
    }
    if (folders.length) {
      chips.createSpan({ cls: 'octavo-lib-chip-sep', attr: { 'aria-hidden': 'true' } })
      for (const f of folders) chip(f.key, f.label, f.count, 'folder', f.path)
    }
    for (const [id, label, n] of shelves.slice(5)) chip(id, label, n, id.startsWith('c:') ? 'folder-heart' : 'sparkles')
    const newCol = chips.createEl('button', { cls: 'octavo-lib-chip is-ghost', attr: { 'aria-label': 'New collection' } })
    setIcon(newCol, 'plus')
    newCol.onclick = () => void this.newCollection(cols)
    const hide = chips.createEl('label', { cls: 'octavo-lib-hidefinished' })
    const cb = hide.createEl('input', { attr: { type: 'checkbox', 'aria-label': 'Hide finished' } })
    cb.checked = lib.hideFinished
    hide.createSpan({ text: 'Hide finished' })
    cb.onchange = () => { lib.hideFinished = cb.checked; void this.plugin.saveSettings(); this.render() }

    // "Books › Business · 3 books, 1 of them in Investment"
    if (this.shelf.startsWith('f:')) {
      const path = this.shelf.slice(2)
      const fl = folderLine(this.items, path)
      const line = root.createDiv({ cls: 'octavo-lib-folderline' })
      setIcon(line.createSpan({ cls: 'octavo-lib-chip-icon' }), 'folder')
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      if (parent) { line.createSpan({ text: parent.split('/').map(folderShelfLabel).join(' › ') }); setIcon(line.createSpan({ cls: 'octavo-lib-chip-icon' }), 'chevron-right') }
      line.createEl('b', { text: folderShelfLabel(path.split('/').pop() ?? path) })
      const inSubs = fl.sub.reduce((n, x) => n + x.count, 0)
      line.createSpan({ text: ` · ${fl.count} book${fl.count === 1 ? '' : 's'}${inSubs ? `, ${inSubs} of them in ${fl.sub.map(x => folderShelfLabel(x.name)).join(', ')}` : ''}` })
    }

    this.renderFilterBar(root)

    const grid = root.createDiv({ cls: `octavo-lib-grid is-${lib.mode === 'list' ? 'list' : 'grid'}${lib.mode === 'compact' ? ' is-compact' : ''}${this.selecting ? ' is-selecting' : ''}` })
    grid.setCssProps({ '--card': `${lib.mode === 'compact' ? Math.round(lib.size * 0.62) : lib.size}px` })
    this.renderShelf(grid)

    if (lib.mode === 'grid') {
      const zoom = root.createDiv({ cls: 'octavo-lib-zoom' })
      const minus = zoom.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Smaller covers' } }); setIcon(minus, 'minus')
      const plus = zoom.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Larger covers' } }); setIcon(plus, 'plus')
      minus.onclick = () => { lib.size = Math.max(100, lib.size - 20); grid.setCssProps({ '--card': `${lib.size}px` }); void this.plugin.saveSettings() }
      plus.onclick = () => { lib.size = Math.min(260, lib.size + 20); grid.setCssProps({ '--card': `${lib.size}px` }); void this.plugin.saveSettings() }
    }
    if (this.selecting) this.renderBulkBar(root)
  }

  // ───────────────────────── pinned, Up next, select ─────────────────────────

  private byPath(path: string) { return this.items.find(i => i.path === path) }

  /** The "Want to read" books in the reader's order (Up next). */
  private upNext(): BookItem[] {
    const want = this.items.filter(i => i.status === 'want').map(i => i.path)
    return upNextOrder(want, this.plugin.settings.library.upNext).map(p => this.byPath(p)!).filter(Boolean)
  }

  /** Pinned and Up next, side by side above the shelves (design v7, screen 8). */
  private renderBoxes(root: HTMLElement) {
    const lib = this.plugin.settings.library
    const pinned = lib.pinned.map(p => this.byPath(p)).filter((x): x is BookItem => !!x)
    const queue = this.upNext()
    if (!pinned.length && !queue.length) return
    const two = root.createDiv({ cls: 'octavo-lib-boxes' })
    if (pinned.length) {
      const box = two.createDiv({ cls: 'octavo-lib-box' })
      const h = box.createDiv({ cls: 'octavo-lib-box-title' }); setIcon(h.createSpan({ cls: 'octavo-lib-chip-icon' }), 'pin'); h.createSpan({ text: 'Pinned' })
      const list = box.createDiv({ cls: 'octavo-lib-pinned' })
      for (const it of pinned) {
        const card = list.createDiv({ cls: 'octavo-lib-pcard', attr: { role: 'button', tabindex: '0' } })
        this.coverEl(card.createDiv({ cls: 'octavo-lib-pcover' }), it)
        const info = card.createDiv({ cls: 'octavo-lib-pinfo' })
        info.createEl('b', { text: it.title })
        if (it.author) info.createSpan({ text: it.author })
        if (it.progress > 0) info.createDiv({ cls: 'octavo-lib-bar' }).setCssProps({ '--p': `${it.progress * 100}%` })
        info.createSpan({ text: it.status === 'finished' ? 'Finished' : it.progress > 0 ? `${Math.round(it.progress * 100)}%${it.lastRead ? ` · ${moment(it.lastRead).fromNow()}` : ''}` : 'Not started' })
        this.wireCard(card, it)
      }
    }
    if (queue.length) {
      const box = two.createDiv({ cls: 'octavo-lib-box' })
      const h = box.createDiv({ cls: 'octavo-lib-box-title' }); setIcon(h.createSpan({ cls: 'octavo-lib-chip-icon' }), 'list-ordered'); h.createSpan({ text: 'Up next' })
      h.createSpan({ cls: 'octavo-lib-box-hint', text: Platform.isMobile ? 'move up or down to reorder' : 'drag to reorder' })
      const save = async (order: BookItem[]) => { lib.upNext = order.map(i => i.path); await this.plugin.saveSettings(); this.render() }
      queue.forEach((it, i) => {
        const row = box.createDiv({ cls: 'octavo-lib-qrow', attr: { role: 'button', tabindex: '0', draggable: Platform.isMobile ? 'false' : 'true' } })
        row.createSpan({ cls: 'octavo-lib-qnum', text: String(i + 1) })
        this.coverEl(row.createDiv({ cls: 'octavo-lib-qcover' }), it)
        const info = row.createDiv({ cls: 'octavo-lib-qinfo' })
        info.createEl('b', { text: it.title })
        if (it.author) info.createSpan({ text: it.author })
        if (Platform.isMobile) {
          // no drag on phones: Move up and Move down
          for (const [icon, label, to] of [['arrow-up', 'Move up', i - 1], ['arrow-down', 'Move down', i + 1]] as const) {
            if (to < 0 || to >= queue.length) continue
            const b = row.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': `${label}: ${it.title}` } }); setIcon(b, icon)
            b.onclick = e => { e.stopPropagation(); void save(moveItem(queue, i, to)) }
          }
        } else {
          setIcon(row.createSpan({ cls: 'octavo-lib-grip', attr: { 'aria-hidden': 'true' } }), 'grip-vertical')
          row.ondragstart = e => { e.dataTransfer?.setData('application/x-octavo-upnext', String(i)); e.dataTransfer?.setData('text/plain', it.title); row.addClass('is-dragging') }
          row.ondragend = () => row.removeClass('is-dragging')
          row.ondragover = e => { if (e.dataTransfer?.types.includes('application/x-octavo-upnext')) { e.preventDefault(); row.addClass('is-drop') } }
          row.ondragleave = () => row.removeClass('is-drop')
          row.ondrop = e => {
            const from = Number(e.dataTransfer?.getData('application/x-octavo-upnext'))
            row.removeClass('is-drop')
            if (!Number.isInteger(from) || from === i) return
            e.preventDefault()
            void save(moveItem(queue, from, i))
          }
        }
        row.onclick = e => this.openBook(it, e.metaKey || e.ctrlKey)
        row.oncontextmenu = e => { e.preventDefault(); this.menu(it, e) }
      })
    }
  }

  private toggleSelecting() {
    this.selecting = !this.selecting
    this.selected.clear()
    this.render()
  }

  /** "3 selected · Pin · Up next · Add to collection · Move to folder · Mark finished · Done" (design v7, screen 8). */
  private renderBulkBar(root: HTMLElement) {
    const bar = root.createDiv({ cls: 'octavo-lib-bulkbar', attr: { role: 'toolbar', 'aria-label': 'Selected books' } })
    bar.createEl('b', { text: `${this.selected.size} selected` })
    const picked = () => [...this.selected].map(p => this.byPath(p)).filter((x): x is BookItem => !!x)
    const act = (icon: string, label: string, run: (books: BookItem[]) => Promise<void> | void) => {
      const b = bar.createEl('button', { attr: { 'aria-label': label } })
      setIcon(b.createSpan({ cls: 'octavo-lib-chip-icon' }), icon); b.createSpan({ text: label })
      b.disabled = !this.selected.size
      b.onclick = async () => { const books = picked(); if (books.length) { await run(books); this.selected.clear(); this.refreshSoon(); this.render() } }
    }
    act('pin', 'Pin', books => this.pin(books, true))
    act('list-ordered', 'Up next', books => this.addUpNext(books))
    act('folder-heart', 'Add to collection', async books => {
      const name = (await new TextPromptModal(this.app, 'Add to collection', '', 'Collection name, e.g. Study').result())?.trim()
      if (name) for (const it of books) await this.editCollections(it, cs => [...new Set([...cs, name])], false)
    })
    act('folder', 'Move to folder', books => this.moveToFolder(books))
    act('check', 'Mark finished', async books => { for (const it of books) await this.setStatus(it, 'finished') })
    const done = bar.createEl('button', { text: 'Done' })
    done.onclick = () => this.toggleSelecting()
  }

  private async pin(books: BookItem[], on: boolean) {
    const lib = this.plugin.settings.library
    const paths = books.map(b => b.path)
    lib.pinned = on ? [...lib.pinned, ...paths.filter(p => !lib.pinned.includes(p))] : lib.pinned.filter(p => !paths.includes(p))
    await this.plugin.saveSettings()
  }

  /**
   * Up next is the "Want to read" status in an order of the reader's own: a book not started becomes Want to read and
   * joins the end of the list. Reading or Finished books keep their status (said once, not changed).
   */
  private async addUpNext(books: BookItem[]) {
    const lib = this.plugin.settings.library
    const kept = books.filter(b => b.status === 'reading' || b.status === 'finished')
    for (const it of books) {
      if (kept.includes(it)) continue
      if (it.status !== 'want') await this.setStatus(it, 'want')
      if (!lib.upNext.includes(it.path)) lib.upNext = [...lib.upNext, it.path]
    }
    await this.plugin.saveSettings()
    if (kept.length) new Notice(kept.length === 1 ? `“${kept[0].title}” is already ${kept[0].status === 'finished' ? 'finished' : 'being read'}, so it stays as it is.` : `${kept.length} books are already being read or finished, so they stay as they are.`)
  }

  private async removeUpNext(it: BookItem) {
    const lib = this.plugin.settings.library
    lib.upNext = lib.upNext.filter(p => p !== it.path)
    await this.setStatus(it, 'new')
    await this.plugin.saveSettings()
  }

  /** Moves books with Obsidian's own rename (links are updated, or Obsidian asks, as its settings say). */
  private async moveToFolder(books: BookItem[]) {
    const from = books.length === 1 ? (books[0].path.includes('/') ? books[0].path.slice(0, books[0].path.lastIndexOf('/')) : '') : undefined
    const folder = await new FolderSuggestModal(this.app, from).result()
    if (!folder) return
    let n = 0
    const failed: string[] = []
    for (const it of books) {
      const to = normalizePath(`${folder.isRoot() ? '' : `${folder.path}/`}${it.file.name}`)
      if (to === it.file.path) continue
      if (this.app.vault.getAbstractFileByPath(to)) { failed.push(`${it.title} (a file with that name is already there)`); continue }
      try { await this.app.fileManager.renameFile(it.file, to); n++ } catch (e) { failed.push(`${it.title} (${(e as Error).message})`) }
    }
    new Notice(`Moved ${n} book${n === 1 ? '' : 's'} to ${folder.isRoot() ? 'the vault root' : folder.path}.${failed.length ? ` Not moved: ${failed.join(', ')}.` : ''}`, failed.length ? 0 : undefined)
  }

  private async rate(it: BookItem) {
    const r = await new RateModal(this.app, it.title, it.rating).result()
    if (r === null) return
    try {
      const note = await this.ensureNote(it)
      await this.plugin.library.setProps(note, { rating: r || undefined })
      it.rating = r
    } catch (e) { new Notice(`Could not rate “${it.title}”: ${(e as Error).message}`) }
    this.refreshSoon()
  }

  private visible(): BookItem[] {
    const q = this.query.trim().toLowerCase()
    const s = this.shelf
    const lib = this.plugin.settings.library
    const list = this.items.filter(i =>
      (s === 'all' || (s.startsWith('c:') ? i.collections.includes(s.slice(2)) : s.startsWith('s:') ? this.matchesSmart(i, s.slice(2)) : s.startsWith('f:') ? inFolder(i.path, s.slice(2)) : i.status === s)) &&
      !(lib.hideFinished && s !== 'finished' && i.status === 'finished') &&
      matchesFilter(i, this.filter) &&
      (!q || i.title.toLowerCase().includes(q) || (i.author ?? '').toLowerCase().includes(q) || i.file.basename.toLowerCase().includes(q)))
    const by: Record<typeof lib.sort, (a: BookItem, b: BookItem) => number> = {
      recent: (a, b) => b.lastRead - a.lastRead || b.added - a.added,
      added: (a, b) => b.added - a.added,
      title: (a, b) => a.title.localeCompare(b.title),
      author: (a, b) => (a.author ?? '~').localeCompare(b.author ?? '~') || a.title.localeCompare(b.title),
      progress: (a, b) => b.progress - a.progress,
    }
    return list.sort(by[lib.sort])
  }

  private matchesSmart(i: BookItem, id: string): boolean {
    const sc = (this.plugin.settings.library.smart ?? []).find(x => x.id === id)
    return !sc || matchesFilter(i, sc.filter)
  }

  // ───────────────────────── filters & smart collections ─────────────────────────

  /** "Filter" button, active filters as removable pills, and Save / Update smart collection. */
  private renderFilterBar(root: HTMLElement) {
    const bar = root.createDiv({ cls: 'octavo-lib-filters' })
    const n = facetCount(this.filter)
    const btn = bar.createEl('button', { cls: `octavo-lib-filter-btn${n ? ' is-active' : ''}`, attr: { 'aria-label': 'Filter books', 'aria-haspopup': 'menu' } })
    setIcon(btn.createSpan({ cls: 'octavo-lib-chip-icon' }), 'filter')
    btn.createSpan({ text: n ? `Filter · ${n}` : 'Filter' })
    btn.onclick = e => this.filterMenu(e)
    for (const k of FACETS) for (const v of this.filter[k]) {
      const pill = bar.createEl('button', { cls: 'octavo-lib-pill', attr: { 'aria-label': `Remove filter ${FACET_LABEL[k]}: ${v}`, 'data-facet': k, 'data-value': v } })
      pill.createSpan({ cls: 'octavo-lib-pill-k', text: FACET_LABEL[k] })
      pill.createSpan({ cls: 'octavo-lib-pill-v', text: k === 'folders' ? (v.split('/').pop() ?? v) : v })
      setIcon(pill.createSpan({ cls: 'octavo-lib-pill-x' }), 'x')
      pill.onclick = () => { this.filter = toggleFacet(this.filter, k, v); this.render() }
    }
    const editing = this.editingSmart ? (this.plugin.settings.library.smart ?? []).find(x => x.id === this.editingSmart) : undefined
    if (editing) {
      const up = bar.createEl('button', { cls: 'octavo-lib-pill is-action mod-cta octavo-lib-smart-update', text: `Update “${editing.name}”` })
      up.onclick = () => void this.updateSmart(editing.id)
      const cancel = bar.createEl('button', { cls: 'octavo-lib-pill is-action', text: 'Cancel' })
      cancel.onclick = () => { this.editingSmart = null; this.filter = emptyFilter(); this.render() }
      return
    }
    if (!n) return
    const save = bar.createEl('button', { cls: 'octavo-lib-pill is-action octavo-lib-smart-save', attr: { 'aria-label': 'Save as smart collection' } })
    setIcon(save.createSpan({ cls: 'octavo-lib-chip-icon' }), 'sparkles')
    save.createSpan({ text: 'Save as smart collection' })
    save.onclick = () => void this.saveSmart()
    const clear = bar.createEl('button', { cls: 'octavo-lib-pill is-action', text: 'Clear' })
    clear.onclick = () => { this.filter = emptyFilter(); this.render() }
  }

  private filterMenu(e: MouseEvent) {
    const m = new Menu()
    const icons: Record<Facet, string> = { folders: 'folder', tags: 'tag', series: 'library', authors: 'user', formats: 'file-type' }
    for (const k of FACETS) {
      const values = facetValues(this.items, k)
      const n = this.filter[k].length
      m.addItem(i => i.setTitle(`${FACET_LABEL[k]}${n ? ` (${n})` : ''}`).setIcon(icons[k]).setDisabled(!values.length).onClick(() => this.pickFacet(k)))
    }
    if (facetCount(this.filter)) {
      m.addSeparator()
      m.addItem(i => i.setTitle('Clear filters').setIcon('x').onClick(() => { this.filter = emptyFilter(); this.render() }))
    }
    m.showAtMouseEvent(e)
  }

  /** Open the picker for one facet (also used by QA). Picking a value toggles it. */
  pickFacet(k: Facet) {
    new FacetSuggestModal(this.app, k, facetValues(this.items, k), this.filter[k], v => { this.filter = toggleFacet(this.filter, k, v); this.render() }).open()
  }

  private async saveSmart() {
    const lib = this.plugin.settings.library
    const name = (await new TextPromptModal(this.app, 'Save as smart collection', '', 'Name, e.g. Unread sci-fi').result())?.trim()
    if (!name) return
    const sc = makeSmartCollection(name, this.filter, this.shelf, lib.smart ?? [])
    lib.smart = [...(lib.smart ?? []), sc]
    await this.plugin.saveSettings()
    this.filter = emptyFilter()
    this.shelf = `s:${sc.id}`
    new Notice(`Saved smart collection “${sc.name}”: ${describeFilter(sc.filter)}`)
    this.render()
  }

  private async updateSmart(id: string) {
    const lib = this.plugin.settings.library
    const old = lib.smart.find(x => x.id === id)
    if (!old) return
    const shelf = this.shelf.startsWith('s:') ? 'all' : this.shelf
    const next = { ...makeSmartCollection(old.name, this.filter, shelf, []), id }
    if (isEmptyFilter(next.filter)) { new Notice('Add at least one filter first.'); return }
    lib.smart = lib.smart.map(x => (x.id === id ? next : x))
    await this.plugin.saveSettings()
    this.editingSmart = null
    this.filter = emptyFilter()
    this.shelf = `s:${id}`
    this.render()
  }

  private smartMenu(id: string, e: MouseEvent) {
    const lib = this.plugin.settings.library
    const sc = lib.smart.find(x => x.id === id)
    if (!sc) return
    const m = new Menu()
    m.addItem(i => i.setTitle(describeFilter(sc.filter)).setIcon('sparkles').setDisabled(true))
    m.addSeparator()
    m.addItem(i => i.setTitle('Edit filters').setIcon('filter').onClick(() => {
      const f = normalizeFilter(sc.filter)
      this.filter = { folders: f.folders, tags: f.tags, series: f.series, authors: f.authors, formats: f.formats }
      this.shelf = f.collections?.[0] ? `c:${f.collections[0]}` : (f.status as Shelf | undefined) ?? 'all'
      this.editingSmart = id
      this.render()
    }))
    m.addItem(i => i.setTitle('Rename smart collection').setIcon('pencil').onClick(async () => {
      const name = (await new TextPromptModal(this.app, 'Rename smart collection', sc.name, 'Name').result())?.trim()
      if (!name || name === sc.name) return
      lib.smart = lib.smart.map(x => (x.id === id ? { ...x, name } : x))
      await this.plugin.saveSettings(); this.render()
    }))
    m.addItem(i => i.setTitle('Delete smart collection').setIcon('trash').onClick(async () => {
      lib.smart = lib.smart.filter(x => x.id !== id)
      if (this.shelf === `s:${id}`) this.shelf = 'all'
      if (this.editingSmart === id) this.editingSmart = null
      await this.plugin.saveSettings(); this.render()
      new Notice(`Deleted smart collection “${sc.name}”. No books were changed.`)
    }))
    m.showAtMouseEvent(e)
  }

  private collectionMenu(name: string, e: MouseEvent) {
    const m = new Menu()
    m.addItem(i => i.setTitle('Rename collection').setIcon('pencil').onClick(async () => {
      const next = (await new TextPromptModal(this.app, `Rename “${name}”`, name, 'New name').result())?.trim()
      if (next && next !== name) await this.renameCollection(name, next)
    }))
    m.addItem(i => i.setTitle('Delete collection').setIcon('trash').onClick(async () => {
      const n = this.items.filter(it => it.collections.some(c => c.toLowerCase() === name.toLowerCase())).length
      const ok = await askToConfirm(this.app, `Delete “${name}”?`, `Removes the collection from ${n} book note${n === 1 ? '' : 's'}. The books themselves stay in your library.`, 'Delete collection')
      if (ok) await this.renameCollection(name, null)
    }))
    m.showAtMouseEvent(e)
  }

  /** Rename (to = string) or delete (to = null) a collection in every book note that has it, and in smart collections. */
  async renameCollection(from: string, to: string | null) {
    let n = 0
    // every book note, hidden books and books outside the chosen folders included, not just the ones on screen
    for (const { note } of this.plugin.library.allBooks()) {
      const change = collectionEdit(this.plugin.library.getProps(note).collections, from, to)
      if (!change) continue
      await this.plugin.library.setProps(note, change)
      const it = this.items.find(i => i.note === note)
      if (it) it.collections = change.collections ?? []
      n++
    }
    const lib = this.plugin.settings.library
    lib.smart = renameCollectionInSmart(lib.smart ?? [], from, to)
    await this.plugin.saveSettings()
    if (this.shelf === `c:${from}`) this.shelf = to ? `c:${to}` : 'all'
    new Notice(to ? `Renamed “${from}” to “${to}” in ${n} book${n === 1 ? '' : 's'}.` : `Deleted “${from}” from ${n} book${n === 1 ? '' : 's'}.`)
    this.render()
    this.refreshSoon()
  }

  private renderShelf(grid: HTMLElement) {
    grid.empty()
    const list = this.visible()
    if (!list.length) {
      const empty = grid.createDiv({ cls: 'octavo-empty' })
      empty.setText(this.items.length ? 'No books match.' : 'Your library is empty. Add EPUB or PDF books to your vault, or use “Add books”.')
      return
    }
    const lib = this.plugin.settings.library
    if (lib.mode === 'list') { this.renderTable(grid, list); return }
    for (const it of list) {
      const card = grid.createDiv({ cls: `octavo-lib-card${this.selected.has(it.path) ? ' is-selected' : ''}`, attr: { role: 'button', tabindex: '0', draggable: 'true', 'aria-label': `${it.title}${it.author ? ` by ${it.author}` : ''}`, ...(this.selecting ? { 'aria-pressed': String(this.selected.has(it.path)) } : {}) } })
      const cover = card.createDiv({ cls: 'octavo-lib-cover' })
      this.coverEl(cover, it)
      if (it.status === 'finished') cover.createDiv({ cls: 'octavo-lib-done', text: 'Finished' })
      else if (it.progress > 0) cover.createDiv({ cls: 'octavo-lib-bar is-overlay' }).setCssProps({ '--p': `${it.progress * 100}%` })
      if (it.cloud) setIcon(cover.createDiv({ cls: 'octavo-lib-cloud', attr: { 'aria-label': 'In Octavo Cloud' } }), 'cloud')
      if (lib.pinned.includes(it.path)) setIcon(cover.createDiv({ cls: 'octavo-lib-pin', attr: { 'aria-label': 'Pinned' } }), 'pin')
      if (this.selecting) { const t = cover.createDiv({ cls: `octavo-lib-tick${this.selected.has(it.path) ? ' is-on' : ''}` }); if (this.selected.has(it.path)) setIcon(t, 'check') }
      else {
        const more = cover.createEl('button', { cls: 'octavo-lib-more clickable-icon', attr: { 'aria-label': 'Book options' } })
        setIcon(more, 'more-horizontal')
        more.onclick = e => { e.stopPropagation(); this.menu(it, e) }
      }
      const info = card.createDiv({ cls: 'octavo-lib-info' })
      info.createDiv({ cls: 'octavo-lib-card-title', text: it.title })
      const meta = [it.author, it.status === 'finished' ? null : it.progress > 0 ? `${Math.round(it.progress * 100)}%` : it.status === 'want' ? 'Want to read' : null].filter(Boolean)
      info.createDiv({ cls: 'octavo-lib-card-meta', text: meta.join(' · ') })
      this.wireCard(card, it)
    }
  }

  /** List view: Title (pinned mark) · Author · Folder · Progress · Last read (design v7, screen 8). */
  private renderTable(host: HTMLElement, list: BookItem[]) {
    const lib = this.plugin.settings.library
    const table = host.createEl('table', { cls: 'octavo-lib-table' })
    const head = table.createEl('thead').createEl('tr')
    for (const h of [...(this.selecting ? [''] : []), '', 'Title', 'Author', 'Folder', 'Progress', 'Last read']) head.createEl('th', { text: h })
    const body = table.createEl('tbody')
    for (const it of list) {
      const tr = body.createEl('tr', { cls: `octavo-lib-row${this.selected.has(it.path) ? ' is-selected' : ''}`, attr: { tabindex: '0', draggable: 'true', 'aria-label': `${it.title}${it.author ? ` by ${it.author}` : ''}` } })
      if (this.selecting) { const cb = tr.createEl('td').createEl('input', { attr: { type: 'checkbox', 'aria-label': `Select ${it.title}` } }); cb.checked = this.selected.has(it.path); cb.onclick = e => e.stopPropagation(); cb.onchange = () => this.toggleSelected(it) }
      this.coverEl(tr.createEl('td').createDiv({ cls: 'octavo-lib-tcover' }), it)
      const t = tr.createEl('td'); t.createEl('b', { text: it.title })
      if (lib.pinned.includes(it.path)) setIcon(t.createSpan({ cls: 'octavo-lib-chip-icon octavo-lib-tpin', attr: { 'aria-label': 'Pinned' } }), 'pin')
      tr.createEl('td', { text: it.author ?? '' })
      const folder = it.path.includes('/') ? it.path.slice(0, it.path.lastIndexOf('/')) : '/'
      tr.createEl('td', { cls: 'octavo-lib-tmuted', text: folder.split('/').map(folderShelfLabel).join('/') })
      const prog = tr.createEl('td')
      if (it.status === 'finished') prog.createSpan({ cls: 'octavo-lib-tmuted', text: 'Finished' })
      else if (it.progress > 0) prog.createDiv({ cls: 'octavo-lib-bar' }).setCssProps({ '--p': `${it.progress * 100}%` })
      else prog.createSpan({ cls: 'octavo-lib-tmuted', text: it.status === 'want' ? 'Want to read' : 'Not started' })
      tr.createEl('td', { cls: 'octavo-lib-tmuted', text: it.lastRead ? moment(it.lastRead).fromNow() : '' })
      this.wireCard(tr, it)
    }
  }

  private toggleSelected(it: BookItem) {
    if (this.selected.has(it.path)) this.selected.delete(it.path); else this.selected.add(it.path)
    this.render()
  }

  private coverEl(parent: HTMLElement, it: BookItem) {
    if (it.cover) { parent.createEl('img', { attr: { src: it.cover, alt: '', loading: 'lazy' } }); return }
    parent.addClass('is-placeholder')
    parent.setCssProps({ '--hue': String(hash(it.title) % 360) })
    parent.createDiv({ cls: 'octavo-lib-ph-title', text: it.title })
    if (it.author) parent.createDiv({ cls: 'octavo-lib-ph-author', text: it.author })
    ;(parent as ItemEl).__item = it
    if (!it.cloud) this.io?.observe(parent)
  }

  private wireCard(card: HTMLElement, it: BookItem) {
    // Select mode: a plain click ticks the book; Cmd/Ctrl-click still opens it in a new tab
    card.onclick = e => { if (this.selecting && !(e.metaKey || e.ctrlKey)) this.toggleSelected(it); else this.openBook(it, e.metaKey || e.ctrlKey) }
    card.onauxclick = e => { if (e.button === 1) this.openBook(it, true) }
    card.onkeydown = e => { if (e.key === 'Enter') this.openBook(it, false); if (e.key === 'ContextMenu') this.menu(it, e as unknown as MouseEvent) }
    card.oncontextmenu = e => { e.preventDefault(); this.menu(it, e) }
    // drag into a note → link to the book (or its note)
    card.ondragstart = e => {
      const target = it.note ?? it.file
      const link = this.app.fileManager.generateMarkdownLink(target, '').replace(/^!/, '')
      e.dataTransfer?.setData('text/plain', link)
    }
    // hover preview of the book note (Obsidian page preview)
    card.addEventListener('mouseover', e => {
      if (!it.note || !(e.metaKey || e.ctrlKey)) return
      this.app.workspace.trigger('hover-link', { event: e, source: 'octavo', hoverParent: this, targetEl: card, linktext: it.note.path, sourcePath: '' })
    })
  }

  private openBook(it: BookItem, newTab: boolean) {
    void this.plugin.openInOctavo(it.file, this.app.workspace.getLeaf(newTab ? 'tab' : false))
  }

  /** The book menu (design v7, screen 8): open · pin, Up next, finished, rate · collection, folder, note · Pro · hide. */
  private menu(it: BookItem, e: MouseEvent) {
    const lib = this.plugin.settings.library
    const m = new Menu()
    m.addItem(i => i.setTitle('Open').setIcon('book-open').onClick(() => this.openBook(it, false)))
    m.addItem(i => i.setTitle('Open in new tab').setIcon('file-plus').onClick(() => this.openBook(it, true)))
    if (canPopout()) m.addItem(i => i.setTitle('Read in new window').setIcon('picture-in-picture-2').onClick(() => void this.plugin.openInOctavo(it.file, this.app.workspace.openPopoutLeaf({ size: { width: 900, height: 1000 } }))))
    m.addSeparator()
    const pinned = lib.pinned.includes(it.path)
    m.addItem(i => i.setTitle(pinned ? 'Unpin' : 'Pin to top').setIcon(pinned ? 'pin-off' : 'pin').onClick(async () => { await this.pin([it], !pinned); this.render() }))
    if (it.status === 'want') m.addItem(i => i.setTitle('Remove from Up next').setIcon('list-x').onClick(() => void this.removeUpNext(it).then(() => this.refreshSoon())))
    else if (it.status !== 'reading' && it.status !== 'finished') m.addItem(i => i.setTitle('Add to Up next').setIcon('list-ordered').onClick(() => void this.addUpNext([it]).then(() => this.refreshSoon())))
    m.addItem(i => i.setTitle('Mark as finished').setIcon('check').setChecked(it.status === 'finished').onClick(() => void this.setStatus(it, it.status === 'finished' ? 'reading' : 'finished')))
    m.addItem(i => i.setTitle(it.rating ? `Rate · ${'★'.repeat(it.rating)}${'☆'.repeat(5 - it.rating)}` : 'Rate…').setIcon('star').onClick(() => void this.rate(it)))
    m.addSeparator()
    m.addItem(i => i.setTitle('Add to collection…').setIcon('folder-heart').onClick(async () => {
      const name = await new TextPromptModal(this.app, 'Add to collection', '', 'Collection name, e.g. Business').result()
      if (name) await this.editCollections(it, cs => [...new Set([...cs, name])])
    }))
    for (const c of it.collections) m.addItem(i => i.setTitle(`Remove from “${c}”`).setIcon('folder-minus').onClick(() => void this.editCollections(it, cs => cs.filter(x => x !== c))))
    const here = it.path.includes('/') ? it.path.slice(0, it.path.lastIndexOf('/')).split('/').pop()! : '/'
    m.addItem(i => i.setTitle(`Move to folder… (${folderShelfLabel(here)})`).setIcon('folder-input').onClick(() => void this.moveToFolder([it]).then(() => this.refreshSoon())))
    if (it.note) {
      m.addItem(i => i.setTitle('Open book note').setIcon('file-text').onClick(() => void besideLeaf(this.app).openFile(it.note!)))
      m.addItem(i => i.setTitle('Export highlights to note').setIcon('file-output').onClick(() => void this.plugin.exportHighlights(it.file)))
    }
    m.addSeparator()
    if (!it.cloud) m.addItem(i => i.setTitle(this.plugin.proMenuTitle('Move to Octavo Cloud', 'library')).setIcon('cloud-upload').onClick(() => void this.plugin.moveToCloud(it.file)))
    if (it.format === 'pdf') m.addItem(i => i.setTitle(this.plugin.proMenuTitle('Make searchable (OCR)', 'ocr')).setIcon('scan-text').onClick(() => void this.plugin.makeSearchable(it.file)))
    m.addSeparator()
    m.addItem(i => i.setTitle('Reveal in file explorer').setIcon('folder-open').onClick(() => {
      const fe = this.app.workspace.getLeavesOfType('file-explorer')[0]?.view as { revealInFolder?(f: TFile): void } | undefined
      fe?.revealInFolder?.(it.file)
    }))
    m.addItem(i => i.setTitle('Hide from library').setIcon('eye-off').onClick(async () => {
      this.plugin.settings.library.hidden.push(it.file.path); await this.plugin.saveSettings(); this.refresh()
      new Notice('Hidden. Unhide it in the library section of Octavo Reader settings.')
    }))
    m.showAtMouseEvent(e)
  }

  private async ensureNote(it: BookItem): Promise<TFile> {
    if (it.note) return it.note
    const clean = cleanBookName(it.file.name)
    it.note = await this.plugin.library.ensureNote(it.file, { id: `lib-${it.file.stat.size.toString(36)}`, title: it.title || clean.title, author: it.author, format: it.format, unopened: true })
    return it.note
  }

  private async setStatus(it: BookItem, st: string) {
    try {
      const note = await this.ensureNote(it)
      await this.plugin.library.setProps(note, { status: st, ...(st === 'finished' ? { finished: moment().format('YYYY-MM-DD'), progress: 1 } : {}) })
    } catch (e) { new Notice(`Could not update “${it.title}”: ${(e as Error).message}`) }
    this.refreshSoon()
  }

  /** "+" chip: name a collection and pick its books in one step, then show it. */
  private async newCollection(existing: string[]) {
    const books = [...this.items].sort((a, b) => a.title.localeCompare(b.title))
    const r = await new CollectionModal(this.app, books.map(b => ({ title: b.title, author: b.author })), existing).result()
    if (!r) return
    const name = existing.find(e => e.toLowerCase() === r.name.toLowerCase()) ?? r.name
    for (const i of r.picked) {
      const it = books[i]
      if (it && !it.collections.includes(name)) await this.editCollections(it, cs => [...new Set([...cs, name])], false)
    }
    this.shelf = `c:${name}`
    new Notice(`Added ${r.picked.length} book${r.picked.length === 1 ? '' : 's'} to “${name}”.`)
    this.refreshSoon()
  }

  private async editCollections(it: BookItem, fn: (c: string[]) => string[], refresh = true) {
    const next = fn(it.collections)
    try {
      const note = await this.ensureNote(it)
      await this.plugin.library.setProps(note, { collections: next.length ? next : undefined })
    } catch (e) { new Notice(`Could not update “${it.title}”: ${(e as Error).message}`); return }
    it.collections = next
    if (refresh) this.refreshSoon()
  }

  /** Copy books from disk into the vault's Library folder (desktop + mobile file picker). */
  private async addBooks() {
    const input = createEl('input', { attr: { type: 'file', multiple: '', accept: '.epub,.pdf,.mobi,.azw3,.azw,.fb2,.fbz,.cbz' } })
    input.onchange = async () => {
      const folder = normalizePath(this.plugin.settings.library.folders[0] || 'Library')
      if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder).catch(() => {})
      let n = 0
      const already: string[] = [], failed: string[] = []
      for (const f of Array.from(input.files ?? [])) {
        const path = normalizePath(`${folder}/${f.name}`)
        if (this.app.vault.getAbstractFileByPath(path)) { already.push(f.name); continue }
        try {
          const file = await this.app.vault.createBinary(path, await f.arrayBuffer())
          // a small PDF would be taken for a document and not listed: a book you add on purpose gets its note
          if (file.extension === 'pdf' && file.stat.size < this.plugin.settings.library.minPdfMB * 1024 * 1024) {
            const clean = cleanBookName(file.name)
            await this.plugin.library.ensureNote(file, { id: `lib-${file.stat.size.toString(36)}`, title: clean.title, author: clean.author, format: 'pdf', unopened: true })
          }
          n++
        } catch (e) { failed.push(`${f.name} (${(e as Error).message})`) }
      }
      const parts = [`Added ${n} book${n === 1 ? '' : 's'} to ${folder}.`]
      if (already.length) parts.push(`Already there: ${already.join(', ')}.`)
      if (failed.length) parts.push(`Could not add: ${failed.join(', ')}.`)
      new Notice(parts.join(' '), failed.length ? 0 : undefined)
      this.refresh()
    }
    input.click()
  }

  // ───────────────────────── background metadata ─────────────────────────

  private enqueue(it: BookItem | undefined) {
    if (!it) return
    this.queue.push(it)
    void this.work()
  }

  private async work() {
    if (this.working) return
    this.working = true
    try {
      while (this.queue.length) {
        const it = this.queue.shift()!
        const key = metaKey(it.file.path, it.file.stat.mtime, it.file.stat.size)
        let m = await metaCache.get(key).catch(() => undefined)
        if (!m) {
          // a PDF still syncing or cut short can make pdf.js wait forever: give up on this one and go on with the rest
          let timer = 0
          const timedOut = new Promise<'timeout'>(r => { timer = window.setTimeout(() => r('timeout'), 30_000) })
          const got = await Promise.race([this.extract(it).catch(() => ({})), timedOut]).finally(() => window.clearTimeout(timer))
          if (got === 'timeout') continue // not cached: tried again next time the library opens
          m = { key, at: Date.now(), ...got }
          await metaCache.put(m).catch(() => {})
        }
        this.apply(it, m)
        await new Promise(r => window.setTimeout(r, 30))
      }
    } finally { this.working = false }
  }

  private async extract(it: BookItem): Promise<{ title?: string; author?: string; cover?: Blob | null }> {
    const url = this.app.vault.getResourcePath(it.file)
    if (it.format === 'pdf') {
      const pdfjs = await loadPdfJs() as PdfjsLibModule
      const doc = await openPdfDocument(pdfjs, url, it.file.stat.size, async () => new Uint8Array(await this.app.vault.readBinary(it.file)))
      try {
        const info = ((await doc.getMetadata().catch(() => null))?.info ?? {}) as { Title?: unknown; Author?: unknown }
        const page = await doc.getPage(1)
        const v = page.getViewport({ scale: 300 / page.getViewport({ scale: 1 }).width })
        const c = createEl('canvas'); c.width = v.width; c.height = v.height
        await page.render({ canvasContext: c.getContext('2d')!, viewport: v }).promise
        const cover = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.8))
        const t = propText(info.Title ?? '').trim()
        return { title: isJunkTitle(t) ? undefined : tidyTitle(t), author: normalizeAuthors(info.Author), cover }
      } finally { await doc.destroy() }
    }
    // as the reader does: a blob from the resource URL is backed by the file on disk, so a 300 MB comic is not
    // loaded into memory (twice) just to take its cover
    let blob: Blob | null = null
    try { const res = await fetch(url); if (res.ok) blob = await res.blob() } catch { /* fall back */ }
    blob ??= new Blob([await this.app.vault.readBinary(it.file)])
    const book: Book & { destroy?(): void } = await makeBook(new File([blob], it.file.name))
    const md = book.metadata ?? {}
    const title = typeof md.title === 'string' ? md.title : md.title ? Object.values(md.title)[0] : undefined
    const authors = (Array.isArray(md.author) ? md.author : md.author ? [md.author] : []).map(a => typeof a === 'string' ? a : (typeof a.name === 'string' ? a.name : Object.values(a.name ?? {})[0])).filter(Boolean)
    const raw = await book.getCover?.().catch(() => null) ?? null
    book.destroy?.()
    return { title, author: normalizeAuthors(authors), cover: raw ? await thumb(raw) : null }
  }

  private apply(it: BookItem, m: { key?: string; title?: string; author?: string; cover?: Blob | null }) {
    if (!it.note) {
      if (m.title && !isJunkTitle(m.title)) it.title = m.title
      if (m.author) it.author = normalizeAuthors(m.author)
    }
    if (!it.cover && m.cover) {
      const k = m.key ?? it.path
      let url = this.coverUrls.get(k)
      if (!url) { url = URL.createObjectURL(m.cover); this.coverUrls.set(k, url) }
      it.cover = url
    }
    // update this card in place
    for (const card of Array.from(this.contentEl.querySelectorAll<HTMLElement>('.is-placeholder'))) {
      if ((card as ItemEl).__item !== it) continue
      card.empty(); card.removeClass('is-placeholder')
      if (it.cover) card.createEl('img', { attr: { src: it.cover, alt: '' } })
      const host = card.closest('.octavo-lib-card')
      const t = host?.querySelector('.octavo-lib-card-title')
      if (t) t.textContent = it.title
      const meta = host?.querySelector('.octavo-lib-card-meta')
      if (meta && it.author && !meta.textContent?.startsWith(it.author)) meta.textContent = [it.author, meta.textContent].filter(Boolean).join(' · ')
    }
  }
}

async function thumb(blob: Blob, width = 300): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(blob)
    const h = Math.round((bmp.height / bmp.width) * width)
    const c = createEl('canvas'); c.width = width; c.height = h
    c.getContext('2d')!.drawImage(bmp, 0, 0, width, h)
    return (await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.82))) ?? blob
  } catch { return blob }
}

const toList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : [])
const hash = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) }
