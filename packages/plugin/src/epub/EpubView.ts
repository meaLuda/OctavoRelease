import { statusOnProgress } from '../library/readingStatus'
import type { ToolHost } from '../reader/toolsUi'
import type { StudyContext } from '../reader/StudyView'
import { chapterGroups } from '../reader/hlGroups'
import { FileView, Menu, Notice, Platform, TFile, WorkspaceLeaf, moment, setIcon } from 'obsidian'
import { besideLeaf, canPopout } from '../platform'
import { makeBook, type View, type Book, type TocItem, type RelocateDetail, type Renderer } from '@octavo/foliate/view.js'
import { Overlayer } from '@octavo/foliate/overlayer.js'
import * as CFI from '@octavo/foliate/epubcfi.js'
import { tag } from '@octavo/foliate/tags.js'
import {
  normalizeAuthors, bookIdFromBytes, findQuote, makeQuote, newHighlightId, parseSubpath, formatCfiSubpath, formatDuration,
  type Highlight, type HighlightColor, type ParsedHighlight, tidyTitle, pageFromLabel } from '@octavo/shared'
import type OctavoPlugin from '../main'
import { BOOK_EXTENSIONS, type Backlink } from '../library/BookLibrary'
import { ReaderChrome, SelectionPopover, SidePanel, el, tagFilterChips, cardTags, type PanelTab } from '../reader/ui'
import { renderAppearance, resolveLook, forBook, lineWidthPx } from '../reader/appearance'
import { AwakeKeeper, Dimmer, Ruler, mergeTextLines, textRects, type TextRect } from '../reader/comfort'
import { ReadingClock } from '../reader/readingClock'
import { FootnotePopup } from '../reader/footnotes'
import { Peek } from '../reader/peek'
import { offerRecap } from '../reader/recapBanner'
import { wordAt, isDoubleTap, isPageTurnKey } from '../reader/dom'
import { savedSummaries, type RecapInput } from '../ai/hosted'
import { bookCss } from '../reader/themes'
import { sanitizeSection, indexText, rangeFromOffsets, rangeRectInHost, hasSelection, offsetOf } from '../reader/dom'
import { COLOR_CSS } from '../reader/colors'
import { Speaker, CloudSpeaker } from '../reader/speech'
import { FocusMode } from '../reader/focus'
import { TextPromptModal, TagPromptModal } from '../reader/modals'
import { filterByTags } from '../reader/tags'
import { naturalVoice } from '../cloud/pro'
import { maybeCloudPrompt } from '../reader/cloudPrompt'
import { showCopyMenu, type CopySource } from '../reader/copy'
import { readerMargins, safeAreaInsets } from '../reader/safeArea'

export const EPUB_VIEW = 'octavo-epub'

// foliate's View re-emits relocate without the section index
type Loc = RelocateDetail & { index?: number }

export class EpubView extends FileView {
  allowNoFile = false
  private foliate: View | null = null
  private book: Book | null = null
  private root!: HTMLElement
  private stage!: HTMLElement
  private chrome!: ReaderChrome
  private popover!: SelectionPopover
  private panel!: SidePanel
  private note: TFile | null = null
  private bookId = ''
  private title = ''
  private highlights = new Map<string, ParsedHighlight>()
  private backlinks: Backlink[] = []
  private bookmarks: string[] = []
  private loc: Loc | null = null
  private lastCss: { r: Renderer; css: string } | null = null
  private saveTimer = 0
  private pageEnter = 0
  private pageChars = 0
  private session = { from: 0, highlights: 0 }
  private clock = new ReadingClock()
  private pendingSubpath: string | null = null
  private ready = false
  focusMode = new FocusMode(() => this.containerEl.doc)
  private speaker: Speaker | CloudSpeaker | null = null
  private autoScroll = 0
  private searchState: { query: string; results: Array<{ label: string; subitems: Array<{ cfi: string; excerpt: { pre: string; match: string; post: string } }> }> } = { query: '', results: [] }
  private lastSelection: { range: Range; index: number } | null = null
  /** Tag filter in the highlights panel (lower-case), kept while the book is open. */
  private tagFilter = new Set<string>()
  private dimmer!: Dimmer
  private ruler!: Ruler
  private awake!: AwakeKeeper
  private footnotes!: FootnotePopup
  private peek!: Peek
  /** Search options (kept while the book is open). */
  private searchOpts = { whole: false, matchCase: false, chapter: false }
  /** Phones: a single tap waits briefly so a second tap can make it a double tap (Define). */
  private lastTap: { t: number; x: number; y: number } | null = null
  private tapTimer = 0
  /** last-read before this session (for the "Story so far" offer) */
  private lastReadBefore = ''

  constructor(leaf: WorkspaceLeaf, private plugin: OctavoPlugin) {
    super(leaf)
    this.navigation = true
  }

  getViewType() { return EPUB_VIEW }
  getIcon() { return 'octavo' }
  getDisplayText() { return this.title || this.file?.basename || 'Book' }
  canAcceptExtension(ext: string) { return (BOOK_EXTENSIONS as readonly string[]).includes(ext) }

  async onOpen() {
    await this.plugin.ready
    this.contentEl.empty()
    this.contentEl.addClass('octavo-view')
    this.root = el('div', 'octavo-reader', this.contentEl)
    this.root.tabIndex = 0
    this.stage = el('div', 'octavo-stage', this.root)
    this.chrome = new ReaderChrome(this.root, {
      toc: () => this.panel.open('toc'),
      search: () => this.panel.open('search'),
      highlights: () => this.panel.open('highlights'),
      bookmark: () => void this.toggleBookmark(),
      appearance: () => this.panel.open('appearance'),
      speak: () => void this.toggleSpeak(),
      more: e => this.moreMenu(e),
      prev: () => { void this.foliate?.goLeft() },
      next: () => { void this.foliate?.goRight() },
      footerTap: () => this.cycleFooter(),
      simple: { on: () => this.plugin.settings.simple.on, toggle: () => void this.plugin.setSimple(!this.plugin.settings.simple.on) },
    }, () => this.plugin.settings.autoHideMs, visible => this.setImmersive(!visible))
    this.popover = new SelectionPopover(this.root, () => this.plugin.popoverOptions())
    this.panel = new SidePanel(this.root, (tab, body) => this.renderPanel(tab, body))
    this.ruler = new Ruler(this.root)
    this.ruler.setSource(() => this.textLines())
    this.dimmer = new Dimmer(this.root)
    this.footnotes = new FootnotePopup(this.root, () => this.lastCss?.css ?? '', href => void this.followLink(href))
    this.peek = new Peek(this.root)
    this.awake = new AwakeKeeper(() => this.containerEl.doc, () => this.plugin.settings.keepAwake,
      () => this.ready && this.app.workspace.getActiveViewOfType(EpubView) === this)
    this.register(() => this.awake.release())
    this.chrome.progressBar.addEventListener('click', e => { e.stopPropagation(); this.openPeek() })
    this.root.addEventListener('keydown', e => this.onKey(e))
    // page-turner remotes and keyboards: keys still turn pages when focus sits outside the book (a toolbar, the tab header)
    this.registerDomEvent(this.containerEl.doc, 'keydown', e => {
      if (e.defaultPrevented || this.root.contains(e.target as Node) || this.app.workspace.getActiveViewOfType(EpubView) !== this) return
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable], .modal-container')) return
      this.onKey(e)
    })
    this.registerDomEvent(this.containerEl.doc, 'visibilitychange', () => { if (this.containerEl.doc.hidden) { this.clock.pause(); void this.savePosition(true) } else { this.clock.resume(); this.awake.onVisible() } })
    this.registerEvent(this.app.workspace.on('css-change', () => this.applyLook()))
    // night light warms gradually from 19:00 to 21:00 (and fades 06:00 to 07:00): follow the clock while reading
    this.registerInterval(window.setInterval(() => { if (this.plugin.settings.nightLight) this.applyLook() }, 10 * 60_000))
    // turning a phone moves the notch and the home indicator: the margins follow (only changed values are written)
    let resizeTimer = 0
    const ro = new ResizeObserver(() => { window.clearTimeout(resizeTimer); resizeTimer = window.setTimeout(() => this.applyLook(), 150) })
    ro.observe(this.root)
    this.register(() => { ro.disconnect(); window.clearTimeout(resizeTimer) })
    this.registerEvent(this.app.workspace.on('active-leaf-change', l => { if (l !== this.leaf) this.containerEl.doc.body.removeClass('octavo-immersive') }))
    this.registerEvent(this.app.metadataCache.on('resolved', () => this.refreshBacklinks()))
    this.registerEvent(this.app.vault.on('modify', f => { if (f === this.note) void this.reloadHighlightsFromNote() }))
    // bookmarks live in the book note's frontmatter: follow it, so several tabs (or synced devices) never overwrite each other
    this.registerEvent(this.app.metadataCache.on('changed', f => {
      if (f !== this.note) return
      const b = this.plugin.library.getProps(f).bookmarks
      this.bookmarks = Array.isArray(b) ? b.filter((x: unknown): x is string => typeof x === 'string') : []
      this.chrome.setBookmarked(this.isBookmarked())
    }))
  }

  async onLoadFile(file: TFile): Promise<void> {
    await this.plugin.ready
    if (this.handOff(file)) return
    this.ready = false
    this.stage.empty()
    const loading = el('div', 'octavo-loading', this.stage, 'Opening…')
    try {
      const blob = await this.readFile(file)
      const head = new Uint8Array(await blob.slice(0, 1024 * 1024).arrayBuffer())
      this.bookId = await bookIdFromBytes(head, blob.size)
      const fileObj = new File([blob], file.name, { type: blob.type })
      const book = await makeBook(fileObj)
      this.book = book
      book.transformTarget?.addEventListener('data', ({ detail }) => {
        if (/x?html/.test(detail.type)) detail.data = Promise.resolve(detail.data).then((d: string) => sanitizeSection(d))
      })
      const meta = book.metadata ?? {}
      this.title = tidyTitle(formatLang(meta.title) || '') || file.basename
      const author = formatAuthors(meta.author)
      ;(this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.()

      this.note = await this.plugin.library.ensureNote(file, { id: this.bookId, title: this.title, author, format: file.extension, language: meta.language as string | undefined })
      const props = this.plugin.library.getProps(this.note)
      this.lastReadBefore = typeof props['last-read'] === 'string' ? props['last-read'] : ''
      if (!props.cover) {
        try {
          const cover = await book.getCover?.()
          const path = await this.plugin.library.saveCover(this.bookId, cover ?? null)
          if (path) await this.plugin.library.setProps(this.note, { cover: `[[${path}]]` })
        } catch { /* no cover */ }
      }
      this.bookmarks = Array.isArray(props.bookmarks) ? props.bookmarks.filter((x: unknown) => typeof x === 'string') : []

      loading.remove()
      const view = createEl(tag('foliate-view'))
      view.addClass('octavo-foliate')
      this.stage.appendChild(view)
      this.foliate = view
      this.wireFoliate(view)
      await view.open(book)
      this.applyLook()
      await this.reloadHighlightsFromNote()
      this.refreshBacklinks()

      const lastLocation = this.pendingSubpath ? null : (typeof props.position === 'string' ? props.position : null)
      if (!lastLocation && typeof props.progress === 'number' && props.progress > 0 && !this.pendingSubpath) {
        await view.init({ showTextStart: false })
        await view.goToFraction(props.progress)
      } else {
        await view.init({ lastLocation, showTextStart: !lastLocation })
      }
      this.ready = true
      this.session = { from: this.loc?.fraction ?? 0, highlights: 0 }
      this.clock.start()
      if (this.pendingSubpath) { const s = this.pendingSubpath; this.pendingSubpath = null; await this.navigateSubpath(s) }
      this.chrome.title.setText(this.title)
      this.root.focus({ preventScroll: true })
      void maybeCloudPrompt(this.plugin, this.root, 'big', file, this.bookId, { size: file.stat.size })
      this.offerRecap(typeof props.progress === 'number' ? props.progress : 0)
      this.activity()
    } catch (e) {
      console.error('Octavo: failed to open book', e)
      loading.setText(`Could not open this book: ${(e as Error).message ?? e}`)
    }
  }

  async onUnloadFile(_file: TFile): Promise<void> {
    await this.closeBook()
  }

  async onClose(): Promise<void> {
    this.containerEl.doc.body.removeClass('octavo-immersive')
    this.focusMode.exit()
    await this.closeBook()
  }

  /** Mobile: slide Obsidian's toolbar away while reading; it returns with the reader controls. */
  private setImmersive(on: boolean) {
    if (!Platform.isMobile) return
    const active = this.app.workspace.getActiveViewOfType(FileView) === this
    this.containerEl.doc.body.toggleClass('octavo-immersive', on && active)
  }

  private async closeBook() {
    // "Back to page 37" belongs to this book, not the next one opened in this tab
    window.clearTimeout(this.backTimer)
    this.chrome?.hideBack()
    // a save still waiting from a page turn must not land in the next book's note
    window.clearTimeout(this.saveTimer)
    this.stopAutoScroll()
    this.awake?.release()
    this.footnotes?.hide()
    this.peek?.hide()
    this.speaker?.stop()
    this.speaker = null
    if (this.ready) {
      await this.savePosition(true)
      await this.logSession()
    }
    this.ready = false
    try { this.foliate?.close?.() } catch { /* ignore */ }
    this.foliate?.remove()
    this.foliate = null
    this.book = null
    this.highlights.clear()
    this.tagFilter.clear()
    this.root?.querySelectorAll('.octavo-cloud-banner').forEach(b => b.remove())
    this.chrome?.destroy()
  }

  /** Deep links: `[[book.epub#cfi=…]]` open here. */
  /** Leaf this view gave the book to (the book was already open there); deep links follow it. */
  private handedOffTo: WorkspaceLeaf | null = null

  /** Opened from the file explorer, a link or a restored layout while another tab already shows this book: show that tab instead and close this one. */
  private handOff(file: TFile): boolean {
    const open = this.plugin.switchToOpenReader(file, this.leaf)
    if (!open) return false
    this.handedOffTo = open
    window.setTimeout(() => this.leaf.detach(), 50)
    return true
  }

  setEphemeralState(state: unknown): void {
    if (this.handedOffTo) { this.handedOffTo.setEphemeralState(state); return }
    super.setEphemeralState?.(state)
    const sub = (state as { subpath?: unknown } | null)?.subpath
    if (typeof sub !== 'string' || !sub) return
    // a link Octavo cannot use (a heading, a page number) opens the book where you left off, and says so
    if (parseSubpath(sub)?.type !== 'cfi') { new Notice('Octavo could not find that place in the book, so it opened where you left off.'); return }
    if (!this.ready) { this.pendingSubpath = sub; return }
    void this.navigateSubpath(sub)
  }

  /** Lines of text on screen now (for the reading ruler), across the visible section frames. */
  private textLines() {
    const root = this.root.getBoundingClientRect()
    // the paginator shows only its container: the next page's text sits beside it, hidden, and must not count as a column
    const clip = this.foliate?.renderer?.shadowRoot?.querySelector('#container')?.getBoundingClientRect()
    const view = clip?.width ? new DOMRect(clip.left, root.top, clip.width, root.height) : root
    const rects: TextRect[] = []
    for (const c of this.foliate?.renderer?.getContents?.() ?? []) {
      const fr = c.doc?.defaultView?.frameElement?.getBoundingClientRect()
      if (fr && c.doc.body) rects.push(...textRects(c.doc.body, view, fr.left, fr.top))
    }
    return mergeTextLines(rects, view.top, view.bottom)
  }

  /** Follow an in-book link (from a footnote pop-up), offering the way back. */
  private async followLink(href: string) {
    const from = this.loc?.cfi
    await this.foliate?.goTo(href)
    if (from) this.offerBack(from)
  }

  private async navigateSubpath(sub: string) {
    const sp = parseSubpath(sub)
    if (sp?.type !== 'cfi') return
    const from = this.loc?.cfi
    await this.foliate!.goTo(sp.cfi)
    this.flash(sp.cfi)
    if (from) this.offerBack(from)
  }

  // ───────────────────────── reading surface ─────────────────────────

  private async readFile(file: TFile): Promise<Blob> {
    const cloud = await this.plugin.cloud.resolveStub(file)
    if (cloud) return cloud
    // Prefer the resource URL: lets the WebView stream from disk instead of one huge ArrayBuffer.
    try {
      const res = await fetch(this.app.vault.getResourcePath(file))
      if (res.ok) return await res.blob()
    } catch { /* fall back */ }
    return new Blob([await this.app.vault.readBinary(file)])
  }

  private wireFoliate(view: View) {
    view.addEventListener('relocate', e => this.onRelocate(e.detail))
    view.addEventListener('load', e => this.onSectionLoad(e.detail.doc, e.detail.index))
    view.addEventListener('create-overlay', e => this.drawSection(e.detail.index))
    view.addEventListener('draw-annotation', e => {
      const { draw, annotation } = e.detail
      const color = COLOR_CSS[annotation.color as HighlightColor] ?? COLOR_CSS.yellow
      if (annotation.kind === 'backlink') draw(Overlayer.squiggly, { color: 'var(--octavo-backlink, #8a7cff)', width: 1.5 })
      else if (annotation.style === 'underline') draw(Overlayer.underline, { color, width: 2.5 })
      else draw(Overlayer.highlight, { color })
    })
    view.addEventListener('show-annotation', e => this.onAnnotationClick(e.detail.value, e.detail.range))
    view.addEventListener('external-link', e => {
      e.preventDefault()
      window.open(e.detail.href, '_blank')
    })
    view.addEventListener('link', e => {
      // a footnote reference opens in a pop-up (the jump is cancelled)
      if (this.plugin.settings.footnotePopups && this.book && this.footnotes.handle(this.book, e, href => void this.followLink(href))) return
      const from = this.loc?.cfi
      if (from) window.setTimeout(() => this.offerBack(from), 300)
    })
  }

  /**
   * In scrolled mode a new theme, font or size changes section heights but not the scroll offset, so the text slid
   * away, and foliate's own anchor lags the viewport (it jumped back a chapter). Re-anchor on the passage last shown,
   * now and once the fonts have loaded. Paged mode re-anchors itself.
   */
  private holdPlaceWhileFontsLoad(r: Renderer) {
    const range = this.loc?.range
    if (!r.scrolled || !range || range.collapsed) return
    const hold = () => { if (this.foliate?.renderer === r && r.scrolled && range.startContainer.isConnected) void r.scrollToAnchor?.(range) }
    hold()
    void Promise.all(r.getContents().map(c => c.doc.fonts?.ready)).then(() => window.requestAnimationFrame(hold))
  }

  applyLook() {
    if (!this.foliate?.renderer) return
    const s = forBook(this.plugin.settings, this.bookId)
    const look = resolveLook(s, this.containerEl.doc.body.hasClass('theme-dark'))
    const obsidianFont = getComputedStyle(this.containerEl.doc.body).getPropertyValue('--font-text').trim()
    const r = this.foliate.renderer
    // Every changed layout attribute makes foliate re-lay out the book, so only touch the ones that differ:
    // a theme or font change must not reflow it eight more times (the page visibly jumped).
    const attr = (name: string, value: string | null) => {
      if (r.getAttribute(name) === value) return
      if (value === null) r.removeAttribute(name)
      else r.setAttribute(name, value)
    }
    const css = bookCss(look, obsidianFont, this.plugin.customFontUrl ?? undefined)
    if (this.lastCss?.r !== r || this.lastCss.css !== css) { this.lastCss = { r, css }; r.setStyles?.(css); this.holdPlaceWhileFontsLoad(r) }
    attr('flow', s.flow)
    attr('gap', '6%')
    // about 55, 66 or 80 characters a line at this text size (see Line width)
    attr('max-inline-size', `${lineWidthPx(s.lineWidth, look.typo.fontSize)}px`)
    attr('max-column-count', String(look.typo.maxColumns))
    const narrow = this.root.clientWidth < 520
    const mg = readerMargins({
      narrow, side: narrow ? Math.min(look.typo.margin, 22) : look.typo.margin,
      safe: safeAreaInsets(this.containerEl.doc), rootTop: this.root.getBoundingClientRect().top, footer: this.chrome.footer.offsetHeight,
    })
    attr('margin-left', `${mg.left}px`); attr('margin-right', `${mg.right}px`)
    attr('margin-top', `${mg.top}px`); attr('margin-bottom', `${mg.bottom}px`)
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // Slide = GPU transform of the page strip (steady ~9 ms frames in our benchmarks);
    // only Curl uses the View-Transitions snapshot path, which can hitch at turn start.
    const still = s.pageEffect === 'none' || reduce
    attr('animated', still ? null : '')
    if (!still) attr('gpu-composite', '')
    attr('turn-style', !still && s.pageEffect === 'curl' ? 'curl' : null)
    this.root.setCssProps({ '--octavo-bg': look.colors.bg })
    this.root.setCssProps({ '--octavo-fg': look.colors.fg })
    this.root.toggleClass('octavo-dark', look.dark)
    this.root.dataset.theme = s.theme
    this.dimmer.set(s.dim)
    this.ruler.set(s.ruler, { style: s.rulerStyle, lines: s.rulerLines, darkness: s.rulerDarkness }, 16 * (look.typo.fontSize / 100) * look.typo.lineHeight)
    this.updateFooter()
  }

  private onSectionLoad(doc: Document, index: number) {
    // selection → popover; taps → zones; keys → shortcuts
    let selTimer = 0
    const checkSel = () => {
      window.clearTimeout(selTimer)
      selTimer = window.setTimeout(() => {
        if (!hasSelection(doc)) { if (this.lastSelection?.range.startContainer.ownerDocument === doc) { this.lastSelection = null; this.popover.hide() } return }
        const range = doc.getSelection()!.getRangeAt(0)
        this.lastSelection = { range, index }
        this.showSelectionPopover(range, index)
      }, Platform.isMobile ? 350 : 120)
    }
    doc.addEventListener('selectionchange', checkSel)
    doc.addEventListener('pointerup', checkSel)
    doc.addEventListener('click', (e: MouseEvent) => this.onDocClick(e, doc), false)
    doc.addEventListener('keydown', (e: KeyboardEvent) => this.onKey(e))
    doc.addEventListener('wheel', () => this.chrome.hide(), { passive: true })
    let hoverAt = 0
    doc.addEventListener('mousemove', (e: MouseEvent) => {
      // The book lives in an iframe: tell the reader bar where the pointer is, in window coordinates.
      const fr = doc.defaultView?.frameElement?.getBoundingClientRect()
      if (fr) { this.chrome.pointerAt(fr.left + e.clientX, fr.top + e.clientY); this.ruler.pointerAt(fr.left + e.clientX, fr.top + e.clientY) }
      const t = performance.now()
      if (t - hoverAt < 250) return
      hoverAt = t
      this.hoverPreview(e, doc)
    })
    // anchor quote-only (imported) highlights in this section
    void this.anchorQuotes(doc, index)
  }

  private onDocClick(e: MouseEvent, doc: Document) {
    if (e.defaultPrevented) return
    if ((e.target as Element)?.closest?.('a[href]')) return
    if (hasSelection(doc)) return
    if (this.popover.visible) { this.popover.hide(); return }
    if (this.panel.isOpen) { this.panel.close(); return }
    const frame = doc.defaultView?.frameElement as HTMLElement | null
    const fr = frame?.getBoundingClientRect()
    const rr = this.root.getBoundingClientRect()
    const x = (fr ? fr.left + e.clientX : e.clientX) - rr.left
    const y = (fr ? fr.top + e.clientY : e.clientY) - rr.top
    this.activity()
    if (Platform.isMobile && this.plugin.settings.doubleTapDefine) {
      // a second tap on the same spot defines the word there; a single tap waits a moment to be sure
      const now = performance.now()
      if (isDoubleTap(this.lastTap, { t: now, x, y })) {
        window.clearTimeout(this.tapTimer)
        this.lastTap = null
        const w = wordAt(doc, e.clientX, e.clientY)
        if (w) { doc.getSelection()?.removeAllRanges(); doc.getSelection()?.addRange(w.range); void this.plugin.define(w.word, this.contextOf(w.range)) }
        return
      }
      this.lastTap = { t: now, x, y }
      window.clearTimeout(this.tapTimer)
      this.tapTimer = window.setTimeout(() => this.tapAt(x / rr.width, y / rr.height), 260)
      return
    }
    this.tapAt(x / rr.width, y / rr.height)
  }

  private tapAt(fx: number, fy: number) {
    const s = this.plugin.settings
    let col = fx < 0.25 ? 0 : fx > 0.75 ? 2 : 1
    if (s.leftHanded && col !== 1) col = 2 - col
    const row = fy < 0.2 ? 0 : fy > 0.8 ? 2 : 1
    // top-right corner = one-tap bookmark (Apple's three-tap bookmark is a known complaint)
    if (row === 0 && fx > 0.88 && fy < 0.08) return void this.toggleBookmark()
    const action = s.tapZones[row * 3 + col] ?? 'none'
    switch (action) {
      case 'prev': this.chrome.hide(); return void this.foliate?.goLeft()
      case 'next': this.chrome.hide(); return void this.foliate?.goRight()
      case 'menu': return this.chrome.toggle()
      case 'bookmark': return void this.toggleBookmark()
      case 'toc': return this.panel.open('toc')
      case 'search': return this.panel.open('search')
    }
  }

  private onKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement)?.closest?.('input, textarea, select, .octavo-panel, .octavo-peek')) return
    const k = e.key
    const sel = this.lastSelection
    const paged = this.plugin.settings.flow !== 'scrolled'
    this.activity()
    if (k === 'Escape' && (this.footnotes.visible || this.peek.visible)) { this.footnotes.hide(); this.peek.hide(); return }
    // reading ruler: up and down move it a line; at the page edge the page turns
    if ((k === 'ArrowDown' || k === 'ArrowUp') && this.ruler.on && !e.shiftKey) {
      e.preventDefault()
      const dir = k === 'ArrowDown' ? 1 : -1
      if (!this.ruler.step(dir)) void (dir > 0 ? this.foliate?.next() : this.foliate?.prev())
      return
    }
    // page turners (Bluetooth clickers send arrows, page keys or Space; on phones some send media keys)
    if (isPageTurnKey(k, 'back', paged, Platform.isMobile)) { e.preventDefault(); void this.foliate?.goLeft() }
    else if (isPageTurnKey(k, 'forward', paged, Platform.isMobile) || (k === ' ' && !e.shiftKey)) { e.preventDefault(); void this.foliate?.goRight() }
    else if (k === ' ' && e.shiftKey) { e.preventDefault(); void this.foliate?.goLeft() }
    else if (k === 'Escape') { if (!this.popover.visible && !this.panel.isOpen) this.focusMode.exit(); this.popover.hide(); this.panel.close(); this.stopAutoScroll() }
    else if ((k === 'h' || k === 'H') && sel) { e.preventDefault(); void this.createHighlight(sel, this.plugin.settings.defaultColor, 'highlight') }
    else if ((k === 'n' || k === 'N') && sel) { e.preventDefault(); void this.createHighlight(sel, this.plugin.settings.defaultColor, 'highlight', true) }
    else if ((k === 'u' || k === 'U') && sel) { e.preventDefault(); void this.createHighlight(sel, this.plugin.settings.defaultColor, 'underline') }
    else if ((k === 't' || k === 'T') && sel && !Platform.isMobile) { e.preventDefault(); void this.createHighlight(sel, this.plugin.settings.defaultColor, 'highlight', false, true) }
  }

  // ───────────────────────── location, footer, pace ─────────────────────────

  private onRelocate(detail: Loc) {
    const now = Date.now()
    if (this.pageEnter && this.pageChars) {
      this.plugin.pace.record((now - this.pageEnter) / 1000, this.pageChars)
    }
    this.pageEnter = now
    this.pageChars = detail.range?.toString().length ?? 0
    // foliate gives NaN when a book's sections report no size; fall back to the section count and the page within it
    const s = detail.section
    const r = this.foliate?.renderer as { page?: number; pages?: number } | undefined
    const within = r?.pages && r.pages > 1 ? Math.min(1, Math.max(0, (r.page ?? 0) / (r.pages - 1))) : 0
    const fraction = Number.isFinite(detail.fraction) ? detail.fraction : s && s.total > 0 ? (s.current + within) / s.total : 0
    this.loc = { ...detail, fraction, index: s?.current }
    // a page turn starts the ruler on its first line (a ruler step back past the top lands on the last line);
    // a relayout (new size, font or width) keeps it where it was
    const turned = detail.reason === 'page' || detail.reason === 'snap' || detail.reason === 'navigation'
    this.ruler.invalidate(turned && this.plugin.settings.flow !== 'scrolled' ? 1 : 0)
    this.activity()
    this.updateFooter()
    this.chrome.setBookmarked(this.isBookmarked())
    window.clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.savePosition(false), 2000)
  }

  private updateFooter() {
    const loc = this.loc
    const s = this.plugin.settings
    this.root.toggleClass('octavo-footer-off', s.footer === 'off')
    if (!loc) return
    const r = this.foliate?.renderer
    const pct = Math.round((loc.fraction ?? 0) * 100)
    this.chrome.progressBar.setCssProps({ '--octavo-progress': `${(loc.fraction ?? 0) * 100}%` })
    const pages = r?.pages ?? 0, page = r?.page ?? 0
    const left = Math.max(0, pages - page - 1)
    const sectionSize = this.book?.sections?.[loc.index ?? -1]?.size ?? 0
    const secFrac = pages > 1 ? Math.min(1, page / Math.max(1, pages - 1)) : 0
    const chapterSecs = this.plugin.pace.estimate(sectionSize * (1 - secFrac) * 0.8)
    const bookChars = loc.location ? (loc.location.total - loc.location.current) * 1500 : 0
    const bookSecs = this.plugin.pace.estimate(bookChars * 0.8)
    const chapter = loc.tocItem?.label?.trim()
    let text: string
    if (s.footer === 'time') text = `${formatDuration(chapterSecs)} left in chapter · ${formatDuration(bookSecs)} left in book`
    else if (s.footer === 'book') text = `${loc.pageItem?.label ? `Page ${loc.pageItem.label} · ` : loc.location ? `Location ${loc.location.current + 1} of ${loc.location.total} · ` : ''}${pct}%`
    else text = `${s.flow === 'scrolled' ? '' : left === 0 ? 'Last page in chapter · ' : `${left} page${left === 1 ? '' : 's'} left in chapter · `}${pct}%`
    // Simple mode keeps the footer to the percentage (design v7, screen 7)
    if (s.simple.on) text = `${pct}%`
    this.chrome.footerText.setText(text)
    this.chrome.footerText.setAttribute('title', chapter ?? '')
    this.chrome.title.setText(chapter ? `${this.title} — ${chapter}` : this.title)
  }

  private cycleFooter() {
    const order = ['chapter', 'time', 'book'] as const
    const s = this.plugin.settings
    const i = order.indexOf(s.footer as typeof order[number])
    s.footer = order[(i + 1) % order.length]!
    void this.plugin.saveSettings()
    this.updateFooter()
  }

  private async savePosition(force: boolean) {
    if (!this.note || !this.loc?.cfi) return
    const fraction = Math.round((this.loc.fraction ?? 0) * 1000) / 1000
    const props = this.plugin.library.getProps(this.note)
    if (!force && props.position === this.loc.cfi) return
    const patch: Record<string, unknown> = { position: this.loc.cfi, progress: fraction, 'last-read': moment().format('YYYY-MM-DDTHH:mm'), ...(props.started ? {} : { started: moment().format('YYYY-MM-DD') }) }
    const next = statusOnProgress(props.status, fraction >= 0.995)
    if (next) patch.status = next
    if (next === 'finished') {
      patch.finished = moment().format('YYYY-MM-DD')
      new Notice(`Finished “${this.title}” 🎉`)
    }
    await this.plugin.library.setProps(this.note, patch)
    this.plugin.settings.pace = this.plugin.pace.toJSON()
    void this.plugin.saveSettings()
  }

  /** A page turn, tap, key or scroll: keeps the screen on and counts toward reading time. */
  private activity() {
    this.awake?.poke()
    this.clock.tick()
    if (this.clock.pastMidnight) void this.logSession(true)
  }

  /** `goOn`: past midnight, log the day so far and keep timing the new day. */
  private async logSession(goOn = false) {
    if (!this.file || !this.clock.running) return
    const day = this.clock.day
    const minutes = this.clock.stop()
    const to = this.loc?.fraction ?? this.session.from
    await this.plugin.library.logSession({ book: this.file, note: this.note, title: this.title, minutes, from: this.session.from, to, highlights: this.session.highlights, day })
    if (goOn && this.ready) { this.session = { from: to, highlights: 0 }; this.clock.start() }
    await this.plugin.saveSettings()
  }

  // ───────────────────────── highlights ─────────────────────────

  private async reloadHighlightsFromNote() {
    if (!this.note || !this.foliate) return
    const list = await this.plugin.library.highlights(this.note)
    const old = this.highlights
    this.highlights = new Map(list.map(h => [h.id, h]))
    for (const h of old.values()) if (h.anchor.cfi && !this.highlights.has(h.id)) await this.foliate.deleteAnnotation({ value: h.anchor.cfi })
    for (const h of this.highlights.values()) {
      const prev = old.get(h.id)
      if (h.anchor.cfi && (!prev || prev.color !== h.color || prev.style !== h.style || prev.anchor.cfi !== h.anchor.cfi)) {
        await this.foliate.addAnnotation({ value: h.anchor.cfi, color: h.color, style: h.style, id: h.id })
      }
    }
    this.panel.tab === 'highlights' && this.panel.refresh()
  }

  private drawSection(index: number) {
    for (const h of this.highlights.values()) if (h.anchor.cfi) void this.foliate!.addAnnotation({ value: h.anchor.cfi, color: h.color, style: h.style, id: h.id })
    for (const b of this.backlinks) if (b.subpath.type === 'cfi') void this.foliate!.addAnnotation({ value: b.subpath.cfi, kind: 'backlink' })
    void index
  }

  /** Imported highlights carry only a text quote; find them when their section loads and upgrade to a CFI. */
  private async anchorQuotes(doc: Document, index: number) {
    const pending = [...this.highlights.values()].filter(h => !h.anchor.cfi)
    if (!pending.length || !doc.body) return
    const idx = indexText(doc.body)
    const flat = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase()
    const sectionText = flat(idx.text)
    for (const h of pending) {
      // a short imported quote ("I don't know.") can be in many chapters: when the import names its chapter and this
      // section does not have that title, it is shown here but not saved, so a later visit to the right chapter can still place it
      const chapter = (h.label ?? '').split(' · ').map(x => x.trim()).find(x => x && !/^(p\.|page|location|loc\.)\s/i.test(x))
      const unsure = h.anchor.quote.exact.length < 60 && !!chapter && chapter.length >= 3 && !sectionText.includes(flat(chapter))
      const m = findQuote(idx.text, h.anchor.quote)
      if (!m) continue
      const range = rangeFromOffsets(idx, m.start, m.end)
      if (!range) continue
      const cfi = this.foliate!.getCFI(index, range)
      const upgraded: Highlight = { ...h, anchor: { ...h.anchor, cfi } }
      this.highlights.set(h.id, { ...h, anchor: upgraded.anchor })
      if (this.file && this.note && !unsure) await this.plugin.library.saveHighlight(this.file, this.note, upgraded)
      await this.foliate!.addAnnotation({ value: cfi, color: h.color, style: h.style, id: h.id })
    }
  }

  /** Chapter study: this chapter's title, text and highlights (null before the note exists). */
  studyContext(): StudyContext | null {
    if (!this.file || !this.note) return null
    const index = this.loc?.index ?? 0
    const spine = (cfi?: string) => { const m = /^epubcfi\(\/6\/(\d+)/.exec(cfi ?? ''); return m ? Number(m[1]) / 2 - 1 : -1 }
    const book = this.file, note = this.note
    return {
      book, note, title: this.title,
      chapter: this.loc?.tocItem?.label?.trim() || `${this.title}, section ${index + 1}`,
      text: async () => (await this.chapterForAi())?.text ?? '',
      highlights: () => [...this.highlights.values()].filter(h => spine(h.anchor.cfi) === index)
        .sort((a, b) => { try { return CFI.compare(a.anchor.cfi!, b.anchor.cfi!) } catch { return 0 } })
        .map(h => ({ text: h.anchor.quote.exact, link: this.plugin.library.linkFor(book, note, h) })),
    }
  }

  /** What the reading tools need: the book, its note and title (null before the note exists). */
  private toolHost(): ToolHost | null { return this.file && this.note ? { book: this.file, note: this.note, title: this.title } : null }

  /** The highlight a fresh selection lies inside (a word selected in a highlight, for Blank word), if any. */
  private highlightContaining(sel: { range: Range; index: number }): ParsedHighlight | null {
    let cfi: string
    try { cfi = this.foliate!.getCFI(sel.index, sel.range) } catch { return null }
    const inside = (h: ParsedHighlight) => {
      if (!h.anchor.cfi) return false
      try { return CFI.compare(CFI.collapse(h.anchor.cfi), CFI.collapse(cfi)) <= 0 && CFI.compare(CFI.collapse(cfi, true), CFI.collapse(h.anchor.cfi, true)) <= 0 } catch { return false }
    }
    return [...this.highlights.values()].find(inside) ?? null
  }

  private showSelectionPopover(range: Range, index: number) {
    const rect = rangeRectInHost(range)
    const sel = { range, index }
    const host = this.toolHost()
    const inside = host ? this.highlightContaining(sel) : null
    const word = range.toString().trim()
    const tools = inside && host ? {
      // a word selected inside a highlight: the highlight's reading tools, Blank word on that word (design v7, screen 3)
      think: () => { this.popover.hide(); this.plugin.openThink(host, inside) },
      blank: () => { this.popover.hide(); this.plugin.openBlankWord(host, inside, { word, index: inside.anchor.quote.exact.indexOf(word) }) },
      permanent: () => { this.popover.hide(); this.plugin.openPermanentNote(host, inside) },
    } : {
      think: () => void this.createHighlight(sel, this.plugin.settings.defaultColor, 'highlight').then(h => { const ht = this.toolHost(); if (h && ht) this.plugin.openThink(ht, h) }),
    }
    this.popover.show(rect, {
      ...tools,
      color: c => void this.createHighlight(sel, c, 'highlight'),
      underline: () => void this.createHighlight(sel, this.plugin.settings.defaultColor, 'underline'),
      note: () => void this.createHighlight(sel, this.plugin.settings.defaultColor, 'highlight', true),
      tags: () => void this.createHighlight(sel, this.plugin.settings.defaultColor, 'highlight', false, true),
      copyLink: () => void this.copyLinkFor(sel),
      copyAs: e => showCopyMenu(this.plugin, e, () => this.copySource(), () => this.popover.hide()),
      define: () => { void this.plugin.define(range.toString(), this.contextOf(range)) },
      ask: () => { void this.plugin.ask(range.toString(), this.contextOf(range), this.title, this.loc?.fraction ?? 0) },
      summarise: () => { this.popover.hide(); void this.plugin.summarise(range.toString(), this.title) },
      speak: () => { this.speakText(range.toString()) },
      translate: () => { this.popover.hide(); void this.plugin.translate(range.toString(), this.title) },
      card: () => { this.popover.hide(); this.plugin.quoteCard(range.toString(), this.title, this.note) },
    })
  }

  // ───── for AI features (summarise chapter, flashcards) ─────
  get bookNote(): TFile | null { return this.note }
  get bookTitle(): string { return this.title }

  /** A highlight, or the current selection, for "Copy as…" / "Copy citation" (reader/copy.ts). */
  async copySource(h?: Highlight): Promise<CopySource | null> {
    if (!this.file) return null
    const base = { book: this.file, note: this.note, title: this.title }
    if (h) return { ...base, text: h.anchor.quote.exact, subpath: h.anchor.cfi ? formatCfiSubpath(h.anchor.cfi, h.color) : '', label: h.label, page: pageFromLabel(h.label), color: h.color, comment: h.note }
    const sel = this.lastSelection
    if (!sel || !sel.range.toString().trim()) return null
    return { ...base, text: sel.range.toString(), subpath: formatCfiSubpath(this.foliate!.getCFI(sel.index, sel.range)), label: this.labelFor(), page: this.loc?.pageItem?.label }
  }

  /** The section being read, as plain text, with its table-of-contents label. */
  async chapterForAi(): Promise<{ title: string; text: string } | null> {
    const contents = this.foliate?.renderer?.getContents?.() ?? []
    const cur = contents.find(c => c.index === this.loc?.index) ?? contents[0]
    const body: HTMLElement | undefined = cur?.doc?.body
    if (!body) return null
    const text = (body.innerText || body.textContent || '').replace(/\n{3,}/g, '\n\n').trim()
    return { title: this.loc?.tocItem?.label?.trim() || `${this.title}, section ${(cur.index ?? 0) + 1}`, text }
  }

  /**
   * "Story so far" input: only what the reader has passed. The current section up to the page shown (and the end of
   * the one before when that is short), saved chapter summaries, and highlights before this place.
   */
  async recapInput(): Promise<RecapInput | null> {
    const loc = this.loc
    if (!this.book || !loc?.cfi) return null
    const idx = loc.index ?? 0
    let recent = ''
    const body = this.foliate?.renderer?.getContents?.().find(c => c.index === idx)?.doc?.body
    if (body && loc.range) {
      const ti = indexText(body)
      recent = ti.text.slice(0, offsetOf(ti, loc.range.endContainer, loc.range.endOffset))
    }
    if (recent.length < 6000 && idx > 0) {
      try {
        const prev = await this.book.sections[idx - 1]?.createDocument?.()
        const t = (prev?.body?.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (t) recent = `${t.slice(-8000)}\n\n${recent}`
      } catch { /* previous section unreadable: the current one is enough */ }
    }
    recent = recent.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
    const before = (cfi?: string) => { try { return !!cfi && CFI.compare(cfi, loc.cfi) < 0 } catch { return false } }
    const highlights = [...this.highlights.values()].filter(h => before(h.anchor.cfi))
      .sort((a, b) => CFI.compare(a.anchor.cfi!, b.anchor.cfi!)).map(h => h.anchor.quote.exact)
    const summaries = this.note ? savedSummaries(await this.app.vault.cachedRead(this.note)) : []
    return { recent, highlights, summaries, bookTitle: this.title, position: loc.fraction ?? 0 }
  }

  /** Back after a break: offer the story so far (Settings → Reading → "Offer a recap after"). */
  private offerRecap(progress: number) {
    offerRecap(this.root, { afterDays: this.plugin.settings.recapAfterDays, lastRead: this.lastReadBefore, progress, aiReady: this.plugin.aiAvailable(), run: () => void this.plugin.recap(this) })
  }

  /** Page Flip-style peek: a second view of the book scrubs anywhere while this page stays put. */
  openPeek() {
    const book = this.book
    if (!book || !this.foliate) return
    let pv: View | null = null
    let at: { cfi?: string; label?: string } = {}
    let atV = -1 // the slider value `at` belongs to
    this.peek.open({
      min: 0, max: 1000, value: Math.round((this.loc?.fraction ?? 0) * 1000),
      label: v => `${Math.round(v / 10)}%`,
      show: async (v, host) => {
        if (!pv) {
          const view = pv = createEl(tag('foliate-view'))
          view.addClass('octavo-peek-view')
          host.replaceChildren(view)
          view.addEventListener('relocate', e => { at = { cfi: e.detail.cfi, label: e.detail.tocItem?.label?.trim() } })
          await view.open(book)
          if (pv !== view) return '' // closed while the book opened
          const r = view.renderer
          r.setAttribute('no-preload', '')
          r.setAttribute('flow', 'paginated'); r.setAttribute('max-column-count', '1')
          r.setAttribute('margin-top', '18px'); r.setAttribute('margin-bottom', '18px')
          r.setStyles?.(this.lastCss?.css ?? '')
        }
        atV = -1
        await pv.goToFraction(v / 1000)
        atV = v
        return at.label ?? ''
      },
      go: v => {
        const from = this.loc?.cfi
        // the preview's exact place only when it shows this slider value; mid-drag it may still show the last one
        void (at.cfi && atV === v ? this.foliate!.goTo(at.cfi) : this.foliate!.goToFraction(v / 1000))
        if (from) this.offerBack(from)
      },
      dispose: () => { try { pv?.close() } catch { /* ignore */ } pv?.remove(); pv = null },
    })
  }

  /** Highlights in book order of creation: quote plus the reader's note. */
  highlightsForAi(): Array<{ text: string; note?: string }> {
    return [...this.highlights.values()].map(h => ({ text: h.anchor.quote.exact, note: h.note })).filter(h => h.text.trim())
  }

  private contextOf(range: Range): string {
    const block = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer as Element : range.commonAncestorContainer.parentElement)?.closest('p, li, blockquote, div')
    return (block?.textContent ?? range.toString()).trim().slice(0, 2000)
  }

  private quoteFor(range: Range) {
    const doc = range.startContainer.ownerDocument!
    const idx = indexText(doc.body)
    const start = offsetOf(idx, range.startContainer, range.startOffset)
    const end = offsetOf(idx, range.endContainer, range.endOffset)
    return makeQuote(idx.text, start, Math.max(start, end))
  }

  private async createHighlight(sel: { range: Range; index: number }, color: HighlightColor, style: 'highlight' | 'underline', withNote = false, withTags = false): Promise<Highlight | null> {
    if (!this.file || !this.note) return null
    const cfi: string = this.foliate!.getCFI(sel.index, sel.range)
    const existing = [...this.highlights.values()].find(h => h.anchor.cfi === cfi)
    const h: Highlight = existing
      ? { ...existing, color, style }
      : { id: newHighlightId(), color, style, created: new Date().toISOString(), label: this.labelFor(), anchor: { cfi, quote: this.quoteFor(sel.range) } }
    if (withNote) {
      const note = await new TextPromptModal(this.app, 'Note', h.note ?? '', 'Add a note to this highlight').result()
      if (note === null) return null
      h.note = note || undefined
    }
    if (withTags) {
      const tags = await new TagPromptModal(this.app, h.tags ?? []).result()
      if (tags === null) return null
      h.tags = tags.length ? tags : undefined
    }
    sel.range.startContainer.ownerDocument?.getSelection()?.removeAllRanges()
    this.popover.hide()
    this.lastSelection = null
    this.highlights.set(h.id, { ...h, lines: [0, 0] })
    await this.foliate!.addAnnotation({ value: cfi, color: h.color, style: h.style, id: h.id })
    await this.plugin.library.saveHighlight(this.file, this.note, h)
    if (!existing) this.session.highlights++
    if (this.plugin.settings.autoPaste) await this.plugin.autoPaste(h, this.file, this.note)
    return h
  }

  private labelFor(): string | undefined {
    const ch = this.loc?.tocItem?.label?.trim()
    const pg = this.loc?.pageItem?.label
    return [ch, pg ? `p. ${pg}` : null].filter(Boolean).join(' · ') || undefined
  }

  private onAnnotationClick(value: string, range: Range) {
    const h = [...this.highlights.values()].find(x => x.anchor.cfi === value)
    if (!h) {
      const b = this.backlinks.find(x => x.subpath.type === 'cfi' && x.subpath.cfi === value)
      if (b) void this.app.workspace.openLinkText(b.sourcePath, this.file?.path ?? '', 'split')
      return
    }
    const rect = rangeRectInHost(range)
    this.popover.show(rect, {
      color: c => void this.updateHighlight(h, { color: c, style: 'highlight' }),
      underline: () => void this.updateHighlight(h, { style: h.style === 'underline' ? 'highlight' : 'underline' }),
      note: () => void (async () => {
        const note = await new TextPromptModal(this.app, 'Note', h.note ?? '', 'Note').result()
        if (note !== null) await this.updateHighlight(h, { note: note || undefined })
      })(),
      tags: () => void (async () => {
        this.popover.hide()
        const tags = await new TagPromptModal(this.app, h.tags ?? []).result()
        if (tags !== null) await this.updateHighlight(h, { tags: tags.length ? tags : undefined })
      })(),
      copyLink: () => void this.copyText(this.plugin.library.linkFor(this.file!, this.note!, h).replace('|↗', `|${shorten(h.anchor.quote.exact)}`)),
      copyAs: e => showCopyMenu(this.plugin, e, () => this.copySource(h), () => this.popover.hide()),
      define: () => { void this.plugin.define(h.anchor.quote.exact, h.anchor.quote.exact) },
      ask: () => { void this.plugin.ask(h.anchor.quote.exact, h.anchor.quote.exact, this.title, this.loc?.fraction ?? 0) },
      speak: () => this.speakText(h.anchor.quote.exact),
      translate: () => { this.popover.hide(); void this.plugin.translate(h.anchor.quote.exact, this.title) },
      card: () => { this.popover.hide(); this.plugin.quoteCard(h.anchor.quote.exact, this.title, this.note) },
      remove: () => void this.removeHighlight(h),
      openInNote: () => void this.openInNote(h),
      ...(this.toolHost() ? {
        think: () => { this.popover.hide(); this.plugin.openThink(this.toolHost()!, h) },
        blank: () => { this.popover.hide(); this.plugin.openBlankWord(this.toolHost()!, h) },
        permanent: () => { this.popover.hide(); this.plugin.openPermanentNote(this.toolHost()!, h) },
      } : {}),
    }, { color: h.color, underline: h.style === 'underline' })
  }

  /** Ctrl/Cmd-hover a highlight → Obsidian page preview of its block in the book note. */
  private hoverPreview(e: MouseEvent, doc: Document) {
    if (!(e.ctrlKey || e.metaKey) || !this.note) return
    const ov = this.foliate?.renderer?.getContents?.().find(c => c.doc === doc)?.overlayer
    const [value, hitRange] = ov?.hitTest?.(e) ?? []
    if (!value || !hitRange) return
    const h = [...this.highlights.values()].find(x => x.anchor.cfi === value)
    const b = h ? null : this.backlinks.find(x => x.subpath.type === 'cfi' && x.subpath.cfi === value)
    const linktext = h ? `${this.note.path}#^oct-${h.id}` : b?.sourcePath
    if (!linktext) return
    const rect = rangeRectInHost(hitRange)
    const rr = this.root.getBoundingClientRect()
    const target = el('div', 'octavo-hover-target', this.root)
    target.setCssStyles({ left: `${rect.left - rr.left}px`, top: `${rect.top - rr.top}px`, width: `${Math.max(4, rect.width)}px`, height: `${Math.max(4, rect.height)}px` })
    window.setTimeout(() => target.remove(), 8000)
    this.app.workspace.trigger('hover-link', { event: e, source: 'octavo', hoverParent: this, targetEl: target, linktext, sourcePath: this.file?.path ?? '' })
  }

  private async updateHighlight(h: ParsedHighlight, patch: Partial<Highlight>) {
    if (!this.file || !this.note) return
    const next = { ...h, ...patch }
    this.highlights.set(h.id, next)
    this.popover.hide()
    if (h.anchor.cfi) {
      await this.foliate!.deleteAnnotation({ value: h.anchor.cfi })
      await this.foliate!.addAnnotation({ value: h.anchor.cfi, color: next.color, style: next.style, id: h.id })
    }
    await this.plugin.library.saveHighlight(this.file, this.note, next)
  }

  private async removeHighlight(h: ParsedHighlight) {
    if (!this.note) return
    this.popover.hide()
    if (!(await this.plugin.confirmRemoveHighlight(this.note, h.id))) return
    this.highlights.delete(h.id)
    if (h.anchor.cfi) await this.foliate!.deleteAnnotation({ value: h.anchor.cfi })
    await this.plugin.library.deleteHighlight(this.note, h.id)
  }

  private async openInNote(h: ParsedHighlight) {
    if (!this.note) return
    this.popover.hide()
    await this.app.workspace.openLinkText(`${this.note.path}#^oct-${h.id}`, this.file?.path ?? '', 'split')
  }

  private async copyLinkFor(sel: { range: Range; index: number }) {
    if (!this.file || !this.note) return
    const cfi = this.foliate!.getCFI(sel.index, sel.range)
    const link = this.app.fileManager.generateMarkdownLink(this.file, this.note.path, formatCfiSubpath(cfi), shorten(sel.range.toString())).replace(/^!/, '')
    await this.copyText(link)
    this.popover.hide()
  }

  private async copyText(t: string) {
    await navigator.clipboard.writeText(t)
    new Notice('Link copied')
  }

  private flash(cfi: string) {
    void this.foliate!.addAnnotation({ value: `foliate-search:${cfi}` })
    window.setTimeout(() => void this.foliate?.deleteAnnotation({ value: `foliate-search:${cfi}` }), 2500)
  }

  private offerBack(cfi: string) {
    this.chrome.showBack('Back to where you were', () => void this.foliate!.goTo(cfi))
    // a newer jump gets its full 15 seconds
    window.clearTimeout(this.backTimer)
    this.backTimer = window.setTimeout(() => this.chrome.hideBack(), 15000)
  }
  private backTimer = 0

  // ───────────────────────── backlinks ─────────────────────────

  private refreshBacklinks() {
    if (!this.file || !this.foliate) return
    const next = this.plugin.library.backlinks(this.file).filter(b => b.subpath.type === 'cfi')
    const own = new Set([...this.highlights.values()].map(h => h.anchor.cfi))
    const fresh = next.filter(b => b.subpath.type === 'cfi' && !own.has(b.subpath.cfi) && b.sourcePath !== this.note?.path)
    for (const b of this.backlinks) if (b.subpath.type === 'cfi') void this.foliate.deleteAnnotation({ value: b.subpath.cfi })
    this.backlinks = fresh
    for (const b of fresh) if (b.subpath.type === 'cfi') void this.foliate.addAnnotation({ value: b.subpath.cfi, kind: 'backlink' })
  }

  // ───────────────────────── bookmarks ─────────────────────────

  private isBookmarked(): boolean {
    const range = this.loc?.range
    if (!range || !this.bookmarks.length) return false
    return this.bookmarks.some(b => this.cfiOnPage(b))
  }

  private cfiOnPage(cfi: string): boolean {
    const loc = this.loc
    if (!loc?.cfi) return false
    try {
      const start = CFI.collapse(loc.cfi), end = CFI.collapse(loc.cfi, true)
      return CFI.compare(cfi, start) >= 0 && CFI.compare(cfi, end) <= 0
    } catch { return false }
  }

  private async toggleBookmark() {
    if (!this.note || !this.loc?.cfi) return
    const here = CFI.collapse(this.loc.cfi)
    let on = false
    // read-modify-write inside processFrontMatter so concurrent views can't clobber each other
    await this.app.fileManager.processFrontMatter(this.note, (fm: { bookmarks?: unknown }) => {
      const cur: string[] = Array.isArray(fm.bookmarks) ? fm.bookmarks.filter((x: unknown): x is string => typeof x === 'string') : []
      on = cur.some(b => this.cfiOnPage(b))
      const next = on ? cur.filter(b => !this.cfiOnPage(b)) : [...cur, here]
      if (next.length) fm.bookmarks = next; else delete fm.bookmarks
      this.bookmarks = next
    })
    this.chrome.setBookmarked(!on)
  }

  // ───────────────────────── read aloud & auto-scroll ─────────────────────────

  private async toggleSpeak() {
    if (this.speaker?.active) { this.speaker.stop(); this.chrome.setSpeaking(false); return }
    const highlight = (range: Range) => {
      // highlight the spoken word and keep it on screen; the reading ruler follows the line
      void this.foliate!.renderer.scrollToAnchor?.(range, true)
      window.setTimeout(() => {
        const fr = range.startContainer.ownerDocument?.defaultView?.frameElement?.getBoundingClientRect()
        const r = range.getBoundingClientRect()
        if (fr && r.height) this.ruler.follow(fr.top + r.top, fr.top + r.bottom, fr.left + (r.left + r.right) / 2)
      }, 80)
    }
    await this.foliate!.initTTS('word', undefined, highlight)
    const t = this.plugin.settings.tts
    // natural voices: the plan, or a free try (one per chapter, counted by the server); declined → system voice
    const natural = t.engine === 'cloud' && await this.plugin.cloud.requirePro('tts')
    if (t.engine === 'cloud' && !natural) new Notice('Reading with your system voice.')
    this.speaker = natural
      ? new CloudSpeaker(this.foliate, naturalVoice((...a) => this.plugin.cloud.tts(...a), t.cloudVoice, () => `${this.bookId}#${this.loc?.index ?? 0}`), t.rate, () => this.chrome.setSpeaking(false), e => new Notice(`Read-aloud: ${e.message}`))
      : new Speaker(this.foliate, t, () => this.chrome.setSpeaking(false))
    this.speaker.highlight = highlight
    this.chrome.setSpeaking(true)
    this.speaker.start()
    if (this.file && this.speaker instanceof Speaker) void maybeCloudPrompt(this.plugin, this.root, 'voice', this.file, this.bookId, { systemVoice: true })
  }

  private speakText(text: string) {
    this.popover.hide()
    Speaker.say(text, this.plugin.settings.tts)
  }

  toggleAutoScroll() {
    if (this.autoScroll) return this.stopAutoScroll()
    if (this.plugin.settings.flow !== 'scrolled') { this.plugin.settings.flow = 'scrolled'; this.applyLook() }
    let last = performance.now()
    const step = (t: number) => {
      const dy = ((t - last) / 1000) * this.plugin.settings.autoScrollSpeed
      last = t
      this.foliate?.renderer?.scrollBy?.(0, dy)
      this.autoScroll = window.requestAnimationFrame(step)
    }
    this.autoScroll = window.requestAnimationFrame(step)
    new Notice('Auto-scroll on. Press escape to stop.')
  }
  private stopAutoScroll() { if (this.autoScroll) window.cancelAnimationFrame(this.autoScroll); this.autoScroll = 0 }

  // ───────────────────────── menus & panels ─────────────────────────

  private moreMenu(e: MouseEvent) {
    const m = new Menu()
    m.addItem(i => i.setTitle(this.focusMode.active ? 'Exit focus mode' : 'Focus mode (full screen)').setIcon(this.focusMode.active ? 'minimize' : 'maximize').onClick(() => this.focusMode.toggle()))
    if (canPopout()) m.addItem(i => i.setTitle('Read in new window').setIcon('picture-in-picture-2').onClick(() => this.file && void this.plugin.openInOctavo(this.file, this.app.workspace.openPopoutLeaf({ size: { width: 900, height: 1000 } }))))
    m.addItem(i => i.setTitle('Open book note').setIcon('file-text').onClick(() => this.note && besideLeaf(this.app).openFile(this.note)))
    m.addItem(i => i.setTitle('Flip through pages').setIcon('book-open').onClick(() => this.openPeek()))
    m.addItem(i => i.setTitle(this.plugin.proMenuTitle('Story so far', 'ai')).setIcon('history').onClick(() => void this.plugin.recap(this)))
    if (!this.plugin.settings.simple.on) m.addItem(i => i.setTitle('Study this chapter').setIcon('list-checks').onClick(() => void this.plugin.openStudy(this)))
    m.addItem(i => i.setTitle('Simple mode').setIcon('leaf').setChecked(this.plugin.settings.simple.on).onClick(() => void this.plugin.setSimple(!this.plugin.settings.simple.on)))
    m.addItem(i => i.setTitle('Export highlights to note').setIcon('file-output').onClick(() => this.file && void this.plugin.exportHighlights(this.file)))
    m.addItem(i => i.setTitle(this.autoScroll ? 'Stop auto-scroll' : 'Auto-scroll').setIcon('arrow-down-wide-narrow').onClick(() => this.toggleAutoScroll()))
    m.addItem(i => i.setTitle('Go to percentage…').setIcon('percent').onClick(async () => {
      const v = await new TextPromptModal(this.app, 'Go to', String(Math.round((this.loc?.fraction ?? 0) * 100)), 'Percentage (0–100)').result()
      const n = Number(v)
      if (v !== null && Number.isFinite(n)) { const from = this.loc?.cfi; await this.foliate!.goToFraction(Math.min(1, Math.max(0, n / 100))); if (from) this.offerBack(from) }
    }))
    m.addSeparator()
    const status = (st: string, label: string) => m.addItem(i => i.setTitle(label).setIcon('bookmark-check').onClick(() => this.note && this.plugin.library.setProps(this.note, { status: st, ...(st === 'finished' ? { finished: moment().format('YYYY-MM-DD'), progress: 1 } : {}) })))
    status('want', 'Mark as want to read'); status('finished', 'Mark as finished'); status('abandoned', 'Mark as abandoned')
    m.showAtMouseEvent(e)
  }

  private renderPanel(tab: PanelTab, body: HTMLElement) {
    if (tab === 'appearance') return renderAppearance(body, forBook(this.plugin.settings, this.bookId), this.containerEl.doc.body.hasClass('theme-dark'), () => { this.applyLook(); void this.plugin.saveSettings() }, { bookId: this.bookId })
    if (tab === 'toc') return this.renderToc(body)
    if (tab === 'highlights') return this.renderHighlights(body)
    if (tab === 'search') return this.renderSearch(body)
    if (tab === 'map') return this.renderMap(body)
  }

  private renderToc(body: HTMLElement) {
    const list = el('div', 'octavo-toc', body)
    const current = this.loc?.tocItem?.href
    const add = (items: TocItem[] | null | undefined, depth: number) => {
      for (const it of items ?? []) {
        const row = el('div', `octavo-toc-item depth-${Math.min(depth, 3)}`, list, (it.label ?? '').trim())
        if (it.href && it.href === current) { row.addClass('is-active'); window.setTimeout(() => row.scrollIntoView({ block: 'center' })) }
        row.onclick = () => { const from = this.loc?.cfi; void this.foliate!.goTo(it.href!); this.panel.close(); if (from) this.offerBack(from) }
        if (it.subitems?.length) add(it.subitems, depth + 1)
      }
    }
    add(this.book?.toc ?? [], 0)
    if (this.bookmarks.length) {
      el('div', 'octavo-ap-title', body, 'Bookmarks')
      for (const b of this.bookmarks) {
        const row = el('div', 'octavo-toc-item', body)
        setIcon(el('span', 'octavo-inline-icon', row), 'bookmark')
        el('span', '', row, `${Math.round((this.fractionOf(b) ?? 0) * 100)}%`)
        row.onclick = () => { void this.foliate!.goTo(b); this.panel.close() }
      }
    }
  }

  private fractionOf(cfi: string): number | null {
    try { const r = this.foliate!.resolveCFI?.(cfi); return r ? this.foliate!.getSectionFractions?.()[r.index] ?? null : null } catch { return null }
  }

  private renderHighlights(body: HTMLElement) {
    const bar = el('div', 'octavo-hl-filter', body)
    const q = el('input', '', bar)
    q.type = 'search'; q.placeholder = 'Filter highlights'
    let colorFilter: HighlightColor | null = null
    const chips = el('div', 'octavo-hl-chips', bar)
    for (const c of ['yellow', 'green', 'blue', 'pink', 'purple'] as HighlightColor[]) {
      const b = el('button', `octavo-swatch octavo-swatch-${c}`, chips)
      b.setAttribute('aria-label', `Only ${c}`)
      b.onclick = () => { colorFilter = colorFilter === c ? null : c; chips.querySelectorAll('button').forEach(x => x.removeClass('is-active')); if (colorFilter) b.addClass('is-active'); draw() }
    }
    const notesOnly = el('button', 'octavo-chip', chips, 'Has note')
    let onlyNotes = false
    notesOnly.onclick = () => { onlyNotes = !onlyNotes; notesOnly.toggleClass('is-active', onlyNotes); draw() }
    tagFilterChips(bar, this.highlights.values(), this.tagFilter, () => draw())
    const list = el('div', 'octavo-hl-list', body)
    const draw = () => {
      list.empty()
      const term = q.value.toLowerCase()
      // keep book order: sort by CFI
      const items = filterByTags([...this.highlights.values()], this.tagFilter).sort((a, b) => (a.anchor.cfi && b.anchor.cfi ? CFI.compare(a.anchor.cfi, b.anchor.cfi) : 0))
        .filter(h => (!colorFilter || h.color === colorFilter) && (!onlyNotes || h.note) && (!term || h.anchor.quote.exact.toLowerCase().includes(term) || h.note?.toLowerCase().includes(term) || h.tags?.some(t => t.toLowerCase().includes(term.replace(/^#/, '')))))
      if (!items.length) el('div', 'octavo-empty', list, this.highlights.size ? 'No matches' : 'Select text to highlight. Highlights are saved to the book note.')
      for (const g of chapterGroups(items)) {
        // grouped by chapter (design v7, screen 7); a header folds its group
        const head = el('button', 'octavo-hl-group is-open', list)
        setIcon(el('span', 'octavo-hl-group-chev', head), 'chevron-right')
        el('span', '', head, g.chapter)
        el('span', 'octavo-hl-group-n', head, `· ${g.items.length} highlight${g.items.length === 1 ? '' : 's'}`)
        const box = el('div', 'octavo-hl-groupbox', list)
        head.onclick = () => { const open = !head.hasClass('is-open'); head.toggleClass('is-open', open); box.toggle(open) }
      for (const h of g.items) {
        const card = el('div', `octavo-hl-card octavo-hl-${h.color}`, box)
        if (h.label) el('div', 'octavo-hl-label', card, h.label)
        const quote = el('div', 'octavo-hl-quote', card, h.anchor.quote.exact)
        quote.toggleClass('is-collapsed', h.anchor.quote.exact.length > 280)
        if (h.note) el('div', 'octavo-hl-note', card, h.note)
        cardTags(card, h.tags)
        if (!h.anchor.cfi) el('div', 'octavo-hl-label', card, 'Not located yet — opens when its chapter loads')
        card.onclick = () => { if (h.anchor.cfi) { const from = this.loc?.cfi; void this.foliate!.goTo(h.anchor.cfi).then(() => this.flash(h.anchor.cfi!)); if (from) this.offerBack(from) } }
      }
      }
    }
    q.oninput = draw
    draw()
    if (this.backlinks.length) {
      el('div', 'octavo-ap-title', body, 'Linked from your notes')
      for (const b of this.backlinks) {
        const row = el('div', 'octavo-toc-item', body)
        setIcon(el('span', 'octavo-inline-icon', row), 'link')
        el('span', '', row, b.sourcePath.replace(/\.md$/, ''))
        row.onclick = () => void this.app.workspace.openLinkText(b.sourcePath, '', 'split')
      }
    }
  }

  private renderSearch(body: HTMLElement) {
    const input = el('input', 'octavo-search-input', body)
    input.type = 'search'; input.placeholder = 'Search this book'; input.value = this.searchState.query
    const opts = el('div', 'octavo-hl-chips octavo-search-opts', body)
    const chip = (label: string, key: keyof typeof this.searchOpts) => {
      const b = el('button', `octavo-chip${this.searchOpts[key] ? ' is-active' : ''}`, opts, label)
      b.setAttribute('aria-pressed', String(this.searchOpts[key]))
      b.onclick = () => { this.searchOpts[key] = !this.searchOpts[key]; b.toggleClass('is-active', this.searchOpts[key]); b.setAttribute('aria-pressed', String(this.searchOpts[key])); if (input.value.trim()) void run() }
    }
    chip('Whole words', 'whole')
    chip('Match case', 'matchCase')
    chip('This chapter', 'chapter')
    const status = el('div', 'octavo-search-status', body)
    const list = el('div', 'octavo-search-results', body)
    const show = () => {
      list.empty()
      for (const r of this.searchState.results) {
        const head = el('div', 'octavo-search-section', list, r.label || '')
        el('span', 'octavo-search-count', head, String(r.subitems.length))
        for (const it of r.subitems) {
          const row = el('div', 'octavo-search-hit', list)
          el('span', '', row, it.excerpt.pre)
          el('mark', '', row, it.excerpt.match)
          el('span', '', row, it.excerpt.post)
          row.onclick = () => { const from = this.loc?.cfi; void this.foliate!.goTo(it.cfi); if (from) this.offerBack(from) }
        }
      }
    }
    const labels = this.sectionLabels()
    const run = async () => {
      const query = input.value.trim()
      this.foliate!.clearSearch?.()
      this.searchState = { query, results: [] }
      list.empty()
      if (!query) { status.setText(''); return }
      status.setText('Searching…')
      const o = this.searchOpts
      const index = o.chapter ? this.loc?.index : undefined
      const here = { label: this.loc?.tocItem?.label?.trim() || 'This chapter', subitems: [] as Array<{ cfi: string; excerpt: { pre: string; match: string; post: string } }> }
      let n = 0
      for await (const r of this.foliate!.search({ query, matchWholeWords: o.whole, matchCase: o.matchCase, ...(index != null ? { index } : {}) })) {
        if (this.searchState.query !== query) return
        if (r === 'done') break
        if (r.subitems) { this.searchState.results.push({ label: r.label || labels.get(r.index ?? -1) || '', subitems: r.subitems }); n += r.subitems.length }
        else if ('cfi' in r && r.excerpt) { // one chapter: results come one by one
          if (!here.subitems.length) this.searchState.results.push(here)
          here.subitems.push({ cfi: r.cfi, excerpt: r.excerpt }); n++
        } else continue
        show(); status.setText(`${n} result${n === 1 ? '' : 's'}…`)
      }
      status.setText(n ? `${n} result${n === 1 ? '' : 's'}${index != null ? ' in this chapter' : ''}` : 'No results')
    }
    input.addEventListener('keydown', e => { if (e.key === 'Enter') void run() })
    show()
    window.setTimeout(() => input.focus())
  }

  /** Section index → its table-of-contents label (first entry that points into it). */
  private sectionLabels(): Map<number, string> {
    const out = new Map<number, string>()
    const add = (items: TocItem[] | null | undefined) => {
      for (const it of items ?? []) {
        try { const r = this.foliate!.resolveNavigation(it.href!); if (r && !out.has(r.index)) out.set(r.index, (it.label ?? '').trim()) } catch { /* ignore */ }
        add(it.subitems)
      }
    }
    add(this.book?.toc)
    return out
  }

  /** KOReader-style Book Map: one bar per section, sized by length, with progress and highlight marks. */
  private renderMap(body: HTMLElement) {
    const sections = (this.book?.sections ?? []).filter(s => s.linear !== 'no')
    const total = sections.reduce((a, s) => a + (s.size ?? 0), 0) || 1
    const map = el('div', 'octavo-map', body)
    const counts = new Map<number, number>()
    for (const h of this.highlights.values()) {
      if (!h.anchor.cfi) continue
      try { const r = this.foliate!.resolveCFI(h.anchor.cfi); counts.set(r.index, (counts.get(r.index) ?? 0) + 1) } catch { /* ignore */ }
    }
    const toc = new Map<number, string>()
    for (const it of this.book?.toc ?? []) {
      try { const r = this.foliate!.resolveNavigation(it.href!); if (r && !toc.has(r.index)) toc.set(r.index, (it.label ?? '').trim()) } catch { /* ignore */ }
    }
    const cur = this.loc?.index ?? -1
    this.book!.sections.forEach((s, i) => {
      if (s.linear === 'no') return
      const row = el('div', 'octavo-map-row', map)
      el('div', 'octavo-map-label', row, toc.get(i) ?? '')
      const bar = el('div', 'octavo-map-bar', row)
      bar.setCssProps({ '--w': `${Math.max(2, ((s.size ?? 0) / total) * 100 * 6)}%` })
      if (i < cur) bar.addClass('is-read')
      if (i === cur) { bar.addClass('is-current'); bar.setCssProps({ '--p': `${(this.loc?.fraction ?? 0) * 100}%` }) }
      const c = counts.get(i)
      if (c) el('span', 'octavo-map-count', row, `${c}`)
      row.onclick = () => { void this.foliate!.goTo(i); this.panel.close() }
    })
  }
}

function formatLang(x: unknown): string {
  if (!x) return ''
  if (typeof x === 'string') return x
  if (typeof x === 'object') return Object.values(x as Record<string, string>)[0] ?? ''
  return (x as number).toString()
}
function formatAuthors(a: unknown): string | undefined {
  const arr = Array.isArray(a) ? a : a ? [a] : []
  return normalizeAuthors(arr.map(x => (typeof x === 'string' ? x : formatLang((x as { name?: unknown }).name ?? x))).filter(Boolean))
}
const shorten = (s: string) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 60 ? `${t.slice(0, 57)}…` : t }
