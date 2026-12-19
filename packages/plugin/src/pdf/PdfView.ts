import { statusOnProgress } from '../library/readingStatus'
import type { ToolHost } from '../reader/toolsUi'
import type { StudyContext } from '../reader/StudyView'
import { chapterGroups } from '../reader/hlGroups'
import { FileView, Menu, Notice, Platform, TFile, WorkspaceLeaf, loadPdfJs, moment, setIcon } from 'obsidian'
import { besideLeaf, canPopout } from '../platform'
import {
  isJunkTitle, cleanBookName, normalizeAuthors, tidyTitle, bookIdFromBytes, findQuote, makeQuote, newHighlightId, parseSubpath, formatPdfSubpath, formatRectSubpath, pageFromLabel,
  type Highlight, type HighlightColor, type ParsedHighlight, type PdfSelection,
} from '@octavo/shared'
import type OctavoPlugin from '../main'
import type { Backlink } from '../library/BookLibrary'
import { ReaderChrome, SelectionPopover, SidePanel, el, iconButton, tagFilterChips, cardTags, type PanelTab } from '../reader/ui'
import { renderAppearance, resolveLook, forBook, LINE_CHARS } from '../reader/appearance'
import { AwakeKeeper, Dimmer, Ruler, mergeTextLines, textRects, type TextRect } from '../reader/comfort'
import { ReadingClock } from '../reader/readingClock'
import { Peek } from '../reader/peek'
import { offerRecap } from '../reader/recapBanner'
import { isPageTurnKey, wholeWordAt } from '../reader/dom'
import { savedSummaries, type RecapInput } from '../ai/hosted'
import { fontStack } from '../reader/themes'
import { COLOR_CSS } from '../reader/colors'
import { Speaker } from '../reader/speech'
import { PdfReadAloudUi } from './readAloudUi'
import { FocusMode } from '../reader/focus'
import { TextPromptModal, TagPromptModal } from '../reader/modals'
import { filterByTags } from '../reader/tags'
import { maybeCloudPrompt } from '../reader/cloudPrompt'
import { showCopyMenu, type CopySource } from '../reader/copy'
import { ensurePdfjs, openPdfDocument, rangeFetch, PDF_ASSETS } from './source'
import { mergeLines, imageCoverage, imageRects } from './geometry'
import { recolourScan } from './scanDark'
import { reflow, figureBands, continues } from './reflow'
import { AreaSelect, type AreaPick } from './areaSelect'
import { scrollStep, autoScrollAction, decideAxis, wheelLock, type Axis, type AxisGesture } from './autoScroll'
import { viewportToPdfRect, pdfRectToViewport, footerPage, pageRef, pageLabel, hasOwnLabel, resolvePageInput, type PdfRect } from './region'
import { releaseCanvas, renderRegion } from './regionRender'
import type { PDFDocumentProxy, PDFPageProxy, PDFViewer, EventBus, PageViewport, TextItem, TextMarkedContent, PdfjsLibModule, PdfjsViewerModule } from './pdfjs'
import {
  resolveLayout, pruneLayouts, turnFor, clampZoom, effectiveFit, useSpread, inkBox, cropBox, isBleed, sameSize, widen, outside, fitScale, cropScrollLeft, focalScroll, blockZoom, columnAt, joinCopiedLines,
  type Box, type ResolvedLayout,
} from './layout'

export const PDF_VIEW = 'octavo-pdf'

/**
 * PDF reader built on pdf.js's own PDFViewer (the component Firefox and
 * Obsidian use): rendering queue, page buffer and canvas limits come from
 * pdf.js. Octavo adds highlights, PDF++ links, dark mode and the reading UI.
 */
const vp1h = (page: PDFPageProxy) => page.getViewport({ scale: 1 }).height
/** Fire-and-forget an async handler where a void callback is expected. */
const detach = <A extends unknown[]>(f: (...a: A) => Promise<unknown>) => (...a: A): void => { void f(...a) }
const isText = (it: TextItem | TextMarkedContent): it is TextItem => 'str' in it

/** The parts of pdf.js's PDFPageView the reader uses (the text layer's TextLayer is private in the typings). */
interface PageView {
  div: HTMLDivElement
  canvas?: HTMLCanvasElement | null
  scale: number
  viewport: PageViewport
  /** pdf.js RenderingStates: 0 initial, 1 running, 2 paused, 3 finished */
  renderingState?: number
  textLayer?: { textLayer?: { textDivs?: HTMLElement[]; textContentItemsStr?: string[]; textContentItems?: (TextItem | TextMarkedContent)[] } | null } | null
}
type Viewer = Omit<PDFViewer, 'getPageView' | 'setDocument'> & { getPageView(index: number): PageView | undefined; setDocument(doc: PDFDocumentProxy | null): void }
type OutlineNode = { title: string; dest: string | unknown[] | null; items: OutlineNode[] }

export class PdfView extends FileView {
  allowNoFile = false
  private pdfjs: PdfjsLibModule | null = null
  private viewerLib: PdfjsViewerModule | null = null
  private doc: PDFDocumentProxy | null = null
  private eventBus: EventBus | null = null
  private viewer: Viewer | null = null
  private root!: HTMLElement
  private container!: HTMLDivElement
  private chrome!: ReaderChrome
  private popover!: SelectionPopover
  private panel!: SidePanel
  private note: TFile | null = null
  private bookId = ''
  private dimmer!: Dimmer
  private ruler!: Ruler
  private awake!: AwakeKeeper
  private peek!: Peek
  /** last-read before this session (for the "Story so far" offer) */
  private lastReadBefore = ''
  /** Search options (kept while the PDF is open). */
  private searchOpts = { whole: false, matchCase: false, chapter: false }
  private title = ''
  private outline: Array<{ title: string; page: number; depth: number }> = []
  private highlights = new Map<string, ParsedHighlight>()
  private backlinks: Backlink[] = []
  page = 1
  private saveTimer = 0
  private session = { from: 0, highlights: 0 }
  private clock = new ReadingClock()
  private pendingSubpath: string | null = null
  private ready = false
  focusMode = new FocusMode(() => this.containerEl.doc)
  /** Fit / crop / scroll / zoom for this book (zoom is relative to the fit, so it survives resizes). */
  private layout: ResolvedLayout = resolveLayout(undefined, { crop: false })
  private crop: Box | null = null
  private boxCache = new Map<number, Box | null>()
  private fitBase = 1
  private measuring = false
  private wantScale = 0
  private wantTimer = 0
  private layoutTimer = 0
  private scrub!: HTMLInputElement
  private scrubBubble!: HTMLElement
  private tapTimer = 0
  private lastTap = { t: 0, x: 0, y: 0 }
  private noTapUntil = 0
  private gutter() { return Platform.isPhone ? 6 : 20 }
  /** Phones and larger screens keep separate layouts per book (plugin data may sync between them). */
  private layoutKey() { return `${Platform.isPhone ? 'phone' : 'wide'}:${this.bookId}` }
  private darkKey = ''
  private textCache = new Map<number, { items: string[]; eol: boolean[] }>()
  private textView!: HTMLElement
  private textIO: IntersectionObserver | null = null
  private rawCache = new Map<number, TextItem[]>()
  private tts: PdfReadAloudUi | null = null
  /** The open file is an Octavo Cloud placeholder. */
  private isStub = false
  /** Tag filter in the highlights panel (lower-case), kept while the PDF is open. */
  private tagFilter = new Set<string>()
  /** Printed page labels from the PDF (e.g. "xii", "42"), index = physical page − 1; null when it has none. */
  private labels: (string | null)[] | null = null
  private area!: AreaSelect

  constructor(leaf: WorkspaceLeaf, private plugin: OctavoPlugin) { super(leaf); this.navigation = true }
  getViewType() { return PDF_VIEW }
  getIcon() { return 'file-text' }
  getDisplayText() { return this.title || this.file?.basename || 'PDF' }
  canAcceptExtension(ext: string) { return ext === 'pdf' }

  async onOpen() {
    await this.plugin.ready
    this.contentEl.empty()
    this.contentEl.addClass('octavo-view')
    this.root = el('div', 'octavo-reader octavo-pdf', this.contentEl)
    this.root.tabIndex = 0
    this.root.setAttribute('data-ignore-swipe', 'true') // Obsidian's drawer swipe stays out of panning and page turns
    this.container = el('div', 'octavo-pdf-container', this.root)
    el('div', 'pdfViewer', this.container)
    this.textView = el('div', 'octavo-pdf-textview', this.root)
    this.textView.hide()
    this.textView.addEventListener('scroll', () => { this.chrome.hide(); this.onTextScroll() }, { passive: true })
    this.textView.addEventListener('click', e => { if (!this.hasSel()) this.onClick(e) })
    this.chrome = new ReaderChrome(this.root, {
      toc: () => this.panel.open('toc'), search: () => this.panel.open('search'), highlights: () => this.panel.open('highlights'),
      bookmark: () => void this.toggleBookmark(), appearance: () => this.panel.open('appearance'), speak: () => this.speakPage(),
      more: e => this.moreMenu(e), prev: () => this.turnSide('left'), next: () => this.turnSide('right'), footerTap: () => this.cycleFooter(),
      simple: { on: () => this.plugin.settings.simple.on, toggle: () => void this.plugin.setSimple(!this.plugin.settings.simple.on) },
    }, () => this.plugin.settings.autoHideMs, visible => this.setImmersive(!visible))
    this.buildScrubber()
    this.popover = new SelectionPopover(this.root, () => this.plugin.popoverOptions())
    this.panel = new SidePanel(this.root, (t, b) => this.renderPanel(t, b))
    this.ruler = new Ruler(this.root)
    this.ruler.setSource(() => this.textLines())
    this.container.addEventListener('scroll', () => this.ruler.invalidate(), { passive: true })
    this.textView.addEventListener('scroll', () => this.ruler.invalidate(), { passive: true })
    this.dimmer = new Dimmer(this.root)
    this.peek = new Peek(this.root)
    this.awake = new AwakeKeeper(() => this.containerEl.doc, () => this.plugin.settings.keepAwake,
      () => this.ready && this.app.workspace.getActiveViewOfType(PdfView) === this)
    this.register(() => this.awake.release())
    this.root.addEventListener('mousemove', e => this.ruler.pointerAt(e.clientX, e.clientY))
    this.root.addEventListener('pointerdown', () => this.activity())
    // page-turner remotes and keyboards: keys still turn pages when focus sits outside the PDF (a toolbar, the tab header)
    this.registerDomEvent(this.containerEl.doc, 'keydown', e => {
      if (e.defaultPrevented || this.root.contains(e.target as Node) || this.app.workspace.getActiveViewOfType(PdfView) !== this) return
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable], .modal-container')) return
      this.onKey(e)
    })
    for (const ev of ['pointerup', 'pointercancel'] as const) this.container.addEventListener(ev, () => window.setTimeout(() => this.checkSelection(), Platform.isMobile ? 350 : 60))
    this.container.addEventListener('click', e => this.onClick(e))
    // ctrl/cmd+wheel; a trackpad pinch arrives as ctrl+wheel with small deltas
    this.container.addEventListener('wheel', e => {
      // a gesture locked sideways never turns the page
      if (!(e.ctrlKey || e.metaKey)) { if (this.lockWheel(e) !== 'x') this.wheelTurn(e); return }
      e.preventDefault()
      this.zoomAt(Math.exp(-Math.max(-25, Math.min(25, e.deltaY)) / 125), e.clientX, e.clientY)
    }, { passive: false })
    this.container.addEventListener('dblclick', e => {
      if (Platform.isMobile || (e.target as Element).closest('.textLayer span, a, .octavo-pdf-hlmark, .annotationLayer section')) return // double-click on text still selects a word
      e.preventDefault()
      this.zoomToBlock(e.clientX, e.clientY)
    })
    this.container.addEventListener('copy', e => this.onCopy(e))
    this.wireTouch()
    this.wireScrollLock()
    this.area = new AreaSelect(this.root, this.container, p => this.onAreaPicked(p), on => { if (on) { this.popover.hide(); this.chrome.hide() } })
    this.container.addEventListener('scroll', () => this.chrome.hide(), { passive: true })
    this.root.addEventListener('keydown', e => this.onKey(e))
    // On iPhone and iPad the PDF's text is in the same page as the menu, so a tap on a menu button clears the selection
    // before the tap lands: keep the menu up while a finger or pointer is on it (the action uses menuRange)
    let inMenu = false
    this.popover.el.addEventListener('pointerdown', () => { inMenu = true }, true)
    for (const ev of ['click', 'pointercancel'] as const) this.popover.el.addEventListener(ev, () => window.setTimeout(() => { inMenu = false }, 0), true)
    this.registerDomEvent(this.containerEl.doc, 'pointerup', () => window.setTimeout(() => { inMenu = false }, 400))
    // Dragging the selection handles on iPhone and iPad sends no pointer events, only selectionchange: while the menu is
    // up, follow the selection so the menu and every action get all of it (not the word the long-press picked first)
    let reselect = 0
    this.registerDomEvent(this.containerEl.doc, 'selectionchange', () => {
      if (!this.hasSel()) { if (!inMenu) { this.popover.hide(); this.menuRange = null } return }
      if (inMenu || !this.popover.visible) return
      window.clearTimeout(reselect)
      reselect = window.setTimeout(() => { if (!inMenu && this.hasSel()) this.checkSelection() }, Platform.isMobile ? 350 : 120)
    })
    this.register(() => window.clearTimeout(reselect))
    this.registerDomEvent(this.containerEl.doc, 'visibilitychange', () => { if (this.containerEl.doc.hidden) { this.clock.pause(); this.stopAutoScroll(); void this.savePosition() } else { this.clock.resume(); this.awake.onVisible() } })
    // auto-scroll holds while a finger or button is down (touch, click, selecting text)
    this.root.addEventListener('pointerdown', () => { this.pointerHeld = true })
    this.registerDomEvent(this.containerEl.doc, 'pointerup', () => { this.pointerHeld = false })
    this.registerDomEvent(this.containerEl.doc, 'pointercancel', () => { this.pointerHeld = false })
    this.registerEvent(this.app.workspace.on('css-change', () => this.applyLook()))
    // night light warms gradually from 19:00 to 21:00 (and fades 06:00 to 07:00): follow the clock while reading
    this.registerInterval(window.setInterval(() => { if (this.plugin.settings.nightLight) this.applyLook() }, 10 * 60_000))
    this.registerEvent(this.app.metadataCache.on('resolved', () => this.refreshBacklinks()))
    this.registerEvent(this.app.vault.on('modify', f => { if (f === this.note) void this.loadHighlights() }))
    this.registerEvent(this.app.workspace.on('active-leaf-change', l => { if (l !== this.leaf) this.containerEl.doc.body.removeClass('octavo-immersive') }))
    let t = 0
    const ro = new ResizeObserver(() => { window.clearTimeout(t); t = window.setTimeout(() => this.fit({ resize: true }), 120) })
    ro.observe(this.root)
    this.register(() => ro.disconnect())
  }

  async onLoadFile(file: TFile) {
    await this.plugin.ready
    if (this.handOff(file)) return
    this.ready = false
    // a previous file's "Could not open" message goes with it
    this.root.querySelectorAll(':scope > .octavo-loading').forEach(e => e.remove())
    const loading = el('div', 'octavo-loading', this.root, 'Opening…')
    try {
      const { lib, viewer } = await ensurePdfjs(loadPdfJs)
      this.pdfjs = lib; this.viewerLib = viewer
      const cloud = await this.plugin.cloud.resolveStub(file).catch(e => { new Notice((e as Error).message); return null })
      this.isStub = !!cloud
      this.tagFilter.clear()
      if (cloud) {
        this.bookId = await bookIdFromBytes(new Uint8Array(await cloud.slice(0, 1024 * 1024).arrayBuffer()), cloud.size)
        this.doc = await lib.getDocument({ ...PDF_ASSETS, data: new Uint8Array(await cloud.arrayBuffer()), isEvalSupported: false }).promise
      } else {
        const url = this.app.vault.getResourcePath(file)
        const headRes = await rangeFetch(url, `bytes=0-${1024 * 1024 - 1}`).catch(() => null)
        let head = headRes ? new Uint8Array(await headRes.arrayBuffer()) : null
        if (!head || head.byteLength > 1024 * 1024) head = new Uint8Array(await this.app.vault.readBinary(file)).slice(0, 1024 * 1024)
        this.bookId = await bookIdFromBytes(head, file.stat.size)
        this.doc = await openPdfDocument(lib, url, file.stat.size, async () => new Uint8Array(await this.app.vault.readBinary(file)))
      }
      const meta = await this.doc.getMetadata().catch(() => null)
      const info: { Title?: string; Author?: unknown } | undefined = meta?.info
      const embedded = String(info?.Title ?? '').trim()
      this.title = isJunkTitle(embedded) ? cleanBookName(file.name).title : tidyTitle(embedded)
      const author = normalizeAuthors(info?.Author) ?? cleanBookName(file.name).author
      ;(this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.()
      this.note = await this.plugin.library.ensureNote(file, { id: this.bookId, title: this.title, author, format: 'pdf' })
      this.labels = await this.doc.getPageLabels().catch(() => null)
      await this.loadOutline()
      await this.loadHighlights()
      this.refreshBacklinks()
      const props = this.plugin.library.getProps(this.note)
      this.lastReadBefore = typeof props['last-read'] === 'string' ? props['last-read'] : ''
      if (!props.cover) void this.saveCover()
      loading.remove()
      const saved = this.plugin.settings.pdfLayouts[this.layoutKey()]
      this.layout = resolveLayout(saved, { crop: Platform.isPhone || this.plugin.settings.pdfCrop })
      this.crop = saved?.box ?? null
      this.buildViewer(this.pendingSubpath ? 1 : Number(props.page) || 1)
      this.applyLook()
      this.ready = true
      this.session = { from: this.fraction(), highlights: 0 }
      this.clock.start()
      this.chrome.title.setText(this.title)
      this.root.focus({ preventScroll: true })
      void maybeCloudPrompt(this.plugin, this.root, 'big', file, this.bookId, { size: file.stat.size, isStub: this.isStub })
      this.offerRecap(typeof props.progress === 'number' ? props.progress : 0)
      this.activity()
    } catch (e) {
      console.error('Octavo: failed to open PDF', e)
      loading.setText(`Could not open this PDF: ${(e as Error).message ?? e}`)
    }
  }

  /** (Re)create the pdf.js viewer — also used when dark-mode colours change (pageColors is a constructor option). */
  private buildViewer(startPage: number) {
    const V = this.viewerLib!, doc = this.doc!
    this.viewer?.cleanup?.()
    this.viewer?.setDocument?.(null)
    const inner = this.container.querySelector('.pdfViewer') as HTMLDivElement
    inner.empty()
    this.darkKey = this.pageLook().key
    const eventBus = new V.EventBus()
    const linkService = new V.PDFLinkService({ eventBus, externalLinkTarget: 2 })
    const findController = new V.PDFFindController({ eventBus, linkService })
    // No pdf.js pageColors: it recolours greyscale photos stored as image masks into negatives.
    // Dark mode is applied per page after rendering instead (darkenPage), which keeps photos as photos.
    const pageColors = undefined
    const viewer = new V.PDFViewer({
      container: this.container, viewer: inner, eventBus, linkService, findController,
      textLayerMode: 1, annotationMode: this.pdfjs?.AnnotationMode?.ENABLE ?? 1,
      maxCanvasPixels: Platform.isMobile ? 2 ** 23 : 2 ** 25, // stay under WebKit's canvas memory cap on iOS
      pageColors, removePageBorders: false,
    }) as Viewer
    linkService.setViewer(viewer)
    this.eventBus = eventBus
    this.viewer = viewer
    const start = Math.min(doc.numPages, Math.max(1, startPage))
    // crop box: remembered, or measured (low-res renders) once the first page is on screen, so opening never waits
    this.measuring = this.layout.crop && !this.crop
    let asked = false
    eventBus.on('pagerendered', () => {
      if (!this.measuring || asked) return
      asked = true
      void this.findCrop(this.page).then(b => {
        if (this.viewer !== viewer) return
        this.measuring = false
        if (b && this.layout.crop) { this.crop = b; this.fit() }
        this.saveLayout()
      })
    })
    eventBus.on('pagesinit', () => {
      viewer.currentPageNumber = start
      this.fit()
      if (this.pendingSubpath) { const sp = this.pendingSubpath; this.pendingSubpath = null; void this.navigateSubpath(sp) }
    })
    eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
      this.page = pageNumber
      this.updateFooter()
      this.alignCrop()
      this.updateFitClass()
      window.clearTimeout(this.saveTimer)
      this.saveTimer = window.setTimeout(() => void this.savePosition(), 2000)
    })
    eventBus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => this.onTextLayer(pageNumber))
    eventBus.on('pagerendered', ({ pageNumber }: { pageNumber: number }) => { void this.markScanned(pageNumber).then(() => this.darkenPage(pageNumber)); void this.checkCrop(pageNumber) })
    viewer.setDocument(doc)
    linkService.setDocument(doc, null)
  }

  /**
   * Apply the book's layout: scroll mode, spread, and a scale of fit × zoom. Desktop without crop or zoom keeps
   * pdf.js's own 'page-width' / 'page-fit' (unchanged behaviour); phones and crops use a computed scale.
   */
  private fit(opts: { resize?: boolean } = {}) {
    const v = this.viewer
    if (!v?.pagesCount) return
    // a minimised or collapsed pane has no room to fit into (the sizes would go negative); refit when it returns
    if (this.container.clientWidth < 120 || this.container.clientHeight < 160) return
    const L = this.layout, phone = Platform.isPhone
    const pv1 = this.pageView(this.page) ?? this.pageView(1)
    // Two pages only when the reader chose it for this book. Book pairing like Acrobat's cover page: page 1
    // alone, then 2|3, 4|5 (pdf.js SpreadMode.EVEN), so facing pages face each other. Scrolling stays the
    // reader's choice (vertical by default), as in every other reader.
    const spread = useSpread(L, phone) ? 2 : 0 // SpreadMode.EVEN | NONE
    const scroll = L.scroll === 'paged' ? 3 : 0 // ScrollMode.PAGE | VERTICAL
    if (v.scrollMode !== scroll) v.scrollMode = scroll
    if (v.spreadMode !== spread) v.spreadMode = spread
    this.root.toggleClass('is-paged', scroll === 3)
    this.root.toggleClass('is-spread', spread !== 0)
    // book style (Paged) with Auto fit shows the whole page on desktop; phones keep width (a whole page is too small)
    const fit = L.scroll === 'paged' && L.fit === 'auto' && !phone ? 'page' : effectiveFit(L.fit)
    // margin trim is opt-in (Crop margins), as in Skim, PDF Expert and Zotero; spreads trim by clipping each page
    const trim = L.crop && spread ? this.spreadTrim() : null
    this.root.toggleClass('is-spread-trim', !!trim)
    const crop = L.crop && !spread ? this.crop : null
    this.wantScale = 0
    const before = v.currentScale
    let base: number
    if (spread && pv1?.viewport && pv1.scale) {
      base = this.spreadFit(pv1, trim)
    } else if (!crop && !phone && L.scroll === 'paged' && fit === 'page' && pv1?.viewport && pv1.scale) {
      // book style: the whole page fits between the bars (pdf.js 'page-fit' ignores our padding and clips it)
      const unitW = pv1.viewport.width / pv1.scale, unitH = pv1.viewport.height / pv1.scale
      base = fitScale('page', unitW, unitH, this.container.clientWidth, this.container.clientHeight - 88 - 16, this.gutter(), null)
    } else if (!crop && !phone) {
      // Auto is pdf.js's (Firefox's) automatic zoom: page width, capped at 125% so one page on a big screen stays
      // a comfortable size; Width and Page are pdf.js's presets
      const keep = v.currentScale
      v.currentScaleValue = fit === 'page' ? 'page-fit' : L.fit === 'auto' ? 'auto' : 'page-width'
      base = v.currentScale
      if (L.zoom !== 1) v.currentScale = keep // restored below
    } else {
      const pv = pv1
      if (!pv?.viewport || !pv.scale) return
      const unitW = pv.viewport.width / pv.scale, unitH = pv.viewport.height / pv.scale
      const pad = getComputedStyle(this.container)
      const viewH = this.container.clientHeight - (parseFloat(pad.paddingTop) || 0) - (parseFloat(pad.paddingBottom) || 0) // minus the bars' padding
      base = fitScale(fit, unitW, unitH, this.container.clientWidth, viewH, this.gutter(), crop)
    }
    this.fitBase = base
    if (L.zoom === 1) v.currentScale = base
    else if (opts.resize && before) {
      // a zoom the reader set keeps its absolute size when the window changes (pdf.js refits presets only)
      v.currentScale = before
      this.layout.zoom = clampZoom(before / base)
    } else v.currentScale = base * L.zoom
    if (trim) {
      const unitH = pv1!.viewport.height / pv1!.scale, unitW = pv1!.viewport.width / pv1!.scale
      const H = unitH * v.currentScale, W = unitW * v.currentScale
      this.root.setCssProps({ '--oc-t': `${trim.y0 * H}px`, '--oc-r': `${(1 - trim.x1) * W}px`, '--oc-b': `${(1 - trim.y1) * H}px`, '--oc-l': `${trim.x0 * W}px` })
    }
    this.updateFitClass()
    this.alignCrop()
  }

  /**
   * Scale for two pages side by side: the pair fits the width, a whole page fits the height (so you never
   * read down the left page and back up for the right), and like pdf.js "auto" it never exceeds 125%
   * (more when margins are trimmed, since the trimmed box is what you read).
   */
  private spreadFit(pv: PageView, trim: Box | null): number {
    const unitH = pv.viewport.height / pv.scale, unitW = pv.viewport.width / pv.scale
    const fw = trim ? trim.x1 - trim.x0 : 1, fh = trim ? trim.y1 - trim.y0 : 1
    const availW = this.container.clientWidth - 48, availH = this.container.clientHeight - 88 - 16
    const cap = 1.25 / Math.max(0.6, Math.min(fw, fh))
    return Math.max(0.1, Math.min(cap, availW / (2 * unitW * fw + 16 / 1), availH / (unitH * fh)))
  }

  /** At fit zoom with a crop, keep the crop box's left edge at the gutter (pdf.js resets scrollLeft on navigation). */
  private alignCrop() {
    if (!this.crop || !this.layout.crop || this.layout.zoom !== 1 || this.mode !== 'pages') return
    window.requestAnimationFrame(() => {
      const div = this.pageView(this.page)?.div as HTMLElement | undefined
      if (!div || !this.crop) return
      const cr = this.container.getBoundingClientRect(), r = div.getBoundingClientRect()
      this.container.scrollLeft = cropScrollLeft(r.left - cr.left + this.container.scrollLeft, r.width, this.crop, this.gutter(), this.container.clientWidth)
    })
  }

  /** Touch panning: vertical only at fit zoom (page turns and no margin drift), free when zoomed in or on a full-bleed page. */
  private updateFitClass() {
    const b = this.boxCache.get(this.page)
    const bleed = !!b && (isBleed(b) || !sameSize(b, this.crop ?? {})) && !!this.crop && this.layout.crop
    this.root.toggleClass('is-fit', this.layout.zoom === 1 && !bleed)
  }

  /** Ink box of page n from a ~160px-wide render (cached per book). */
  private async pageBox(n: number): Promise<Box | null> {
    if (this.boxCache.has(n)) return this.boxCache.get(n)!
    const doc = this.doc!
    const page = await doc.getPage(n)
    const vp = page.getViewport({ scale: 160 / page.getViewport({ scale: 1 }).width })
    const c = createEl('canvas')
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height)
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    await page.render({ canvasContext: ctx, viewport: vp }).promise
    const ink = inkBox(ctx.getImageData(0, 0, c.width, c.height))
    const vp1 = page.getViewport({ scale: 1 })
    const b = ink && { ...ink, w: Math.round(vp1.width), h: Math.round(vp1.height) }
    c.width = c.height = 0
    if (doc === this.doc) this.boxCache.set(n, b)
    return b
  }

  /** Margin trim for a spread: the book's crop box, measured once in the background the first time. */
  private spreadTrimAsked = false
  private spreadTrim(): Box | null {
    if (this.crop) return this.crop
    if (!this.spreadTrimAsked && this.doc) {
      this.spreadTrimAsked = true
      const viewer = this.viewer
      void this.findCrop(this.page).then(b => { if (b && this.viewer === viewer && !this.crop) { this.crop = b; this.fit(); this.saveLayout() } })
    }
    return null
  }

  /** One crop box for the book: pages near `start` plus a sample across the whole book, so a heading or page
   *  number that sits higher or lower on some pages is never cut off. */
  private async findCrop(start: number): Promise<Box | null> {
    const n = this.doc!.numPages
    const pick = [start, start + 1, start + 2, ...[0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.92].map(f => Math.round(n * f))]
    const pages = [...new Set(pick.filter(p => p >= 2 && p <= n))]
    return cropBox(await Promise.all(pages.map(p => this.pageBox(p).catch(() => null))), 0.025)
  }

  /** A rendered page with ink outside the crop widens it, so same-size pages are never cut. */
  private async checkCrop(n: number) {
    if (!this.layout.crop || this.mode !== 'pages' || this.measuring) return
    const b = await this.pageBox(n).catch(() => null)
    if (!this.layout.crop) return
    if (!this.crop || !outside(b, this.crop)) { if (n === this.page) this.updateFitClass(); return }
    this.crop = widen(this.crop, b!)
    this.fit()
    this.saveLayout()
  }

  /** Remember this book's layout (debounced). */
  private saveLayout() {
    if (!this.bookId) return
    const s = this.plugin.settings, L = this.layout
    s.pdfLayouts = pruneLayouts({ ...s.pdfLayouts, [this.layoutKey()]: { fit: L.fit, crop: L.crop, scroll: L.scroll, dir: L.dir, zoom: Math.round(L.zoom * 1000) / 1000, spread: L.spread, box: this.crop, t: Date.now() } })
    window.clearTimeout(this.layoutTimer)
    this.layoutTimer = window.setTimeout(() => void this.plugin.saveSettings(), 600)
  }

  /** Change the book's layout from the Appearance panel. */
  private setLayout(patch: Partial<ResolvedLayout>) {
    const cropOn = patch.crop === true && !this.layout.crop
    this.layout = { ...this.layout, ...patch }
    if (cropOn && !this.crop) void this.findCrop(this.page).then(b => { this.crop = b; this.fit(); this.saveLayout() })
    this.fit()
    this.saveLayout()
  }

  /** Zoom by f around a point (client coords), keeping that point still. Re-renders sharp once it settles. */
  private zoomAt(f: number, x?: number, y?: number) {
    const v = this.viewer
    if (!v?.pagesCount || this.mode !== 'pages') return
    const want = Math.min(this.fitBase * 6, Math.max(this.fitBase * 0.5, (this.wantScale || v.currentScale) * f))
    this.scaleTo(want, x, y)
    window.clearTimeout(this.wantTimer)
    this.wantTimer = window.setTimeout(() => { this.wantScale = 0 }, 500)
  }

  /** Set an absolute scale with a focal point. The target is tracked separately because pdf.js rounds to 0.01. */
  private scaleTo(want: number, x?: number, y?: number) {
    const v = this.viewer!
    this.wantScale = want
    const cr = this.container.getBoundingClientRect()
    const origin = [x ?? cr.left + cr.width / 2, y ?? cr.top + cr.height / 2]
    const k = want / v.currentScale
    if (Math.abs(k - 1) > 0.004) {
      // the page point under the origin, so it can be put back exactly (centred pages shift as they grow)
      const pageEl = this.containerEl.doc.elementFromPoint(origin[0], origin[1])?.closest('.page') as HTMLElement | null
      const r0 = pageEl?.getBoundingClientRect()
      const rel = r0 && r0.width ? [(origin[0] - r0.left) / r0.width, (origin[1] - r0.top) / r0.height] : null
      if (v.updateScale) {
        v.updateScale({ scaleFactor: k, origin, drawingDelay: 400 })
        const r1 = rel && pageEl!.isConnected ? pageEl!.getBoundingClientRect() : null
        if (r1) { this.container.scrollLeft += r1.left + rel![0] * r1.width - origin[0]; this.container.scrollTop += r1.top + rel![1] * r1.height - origin[1] }
      }
      else { // older pdf.js: set the scale, then restore the focal point ourselves
        const st = this.container.scrollTop, sl = this.container.scrollLeft
        v.currentScale = want
        const f = focalScroll(sl, st, origin[0] - cr.left, origin[1] - cr.top, k)
        this.container.scrollLeft = f.left; this.container.scrollTop = f.top
      }
    }
    const zoom = clampZoom(want / this.fitBase)
    this.layout.zoom = Math.abs(zoom - 1) < 0.02 ? 1 : zoom
    
    this.updateFitClass()
    this.saveLayout()
  }

  private zoomBy(f: number) { this.zoomAt(f) }

  /**
   * One page (or pair) at a time: the wheel or trackpad turns the page once the current one is scrolled to its
   * edge. Deltas are summed so a trackpad flick turns one page, then a short pause before the next turn.
   */
  private wheelAcc = 0
  private wheelLast = 0
  private wheelArmed = false
  private wheelTurn(e: WheelEvent) {
    // only in Paged scroll, which the reader chose; continuous scroll never turns pages on its own
    if (this.mode !== 'pages' || this.layout.scroll !== 'paged' || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return
    const c = this.container, down = e.deltaY > 0
    // a page that (nearly) fits counts as at both edges: pdf.js parks it a margin below the top
    const fits = c.scrollHeight - c.clientHeight < 120
    const atEdge = fits || (down ? c.scrollTop + c.clientHeight >= c.scrollHeight - 2 : c.scrollTop <= 2)
    const now = Date.now(), fresh = now - this.wheelLast > 250
    this.wheelLast = now
    // one gesture turns at most one page: trackpad momentum keeps sending events after the flick
    if (fresh) { this.wheelAcc = 0; this.wheelArmed = true }
    if (!atEdge) { this.wheelAcc = 0; return } // a zoomed page scrolls first
    e.preventDefault()
    if (!this.wheelArmed) return
    this.wheelAcc += e.deltaY
    if (Math.abs(this.wheelAcc) < 60) return
    this.wheelAcc = 0
    this.wheelArmed = false
    this.turn(down ? 1 : -1)
  }

  /** Arrow keys / edge arrows: the right side is "next" unless the book reads right to left (paged mode). */
  private turnSide(side: 'left' | 'right') {
    this.turn(turnFor(side, this.layout.scroll === 'paged' ? this.layout.dir : 'ltr'))
  }

  /** Next (+1) or previous (-1) page; in paged mode the new page slides in from the side it came from. */
  private turn(step: 1 | -1) {
    const v = this.viewer
    if (this.mode === 'text') { this.goToPage(this.page + step); return }
    if (!v?.pagesCount || !(step > 0 ? v.nextPage() : v.previousPage())) return
    if (this.layout.scroll !== 'paged') return
    const inner = this.container.querySelector<HTMLElement>('.pdfViewer')
    if (!inner) return
    // LTR: next arrives from the right; RTL mirrors it
    const fromRight = (step > 0) !== (this.layout.dir === 'rtl')
    inner.removeClasses(['octavo-slide-from-right', 'octavo-slide-from-left'])
    void inner.offsetWidth // restart the animation
    inner.addClass(fromRight ? 'octavo-slide-from-right' : 'octavo-slide-from-left')
    window.setTimeout(() => inner.removeClasses(['octavo-slide-from-right', 'octavo-slide-from-left']), 260)
  }

  private resetZoom() { this.layout.zoom = 1; this.fit(); this.saveLayout() }

  /** Double-tap / double-click: zoom so the column under the point fills the width; again returns to fit. */
  private zoomToBlock(x: number, y: number) {
    if (!this.viewer?.pagesCount || this.mode !== 'pages') return
    if (this.layout.zoom > 1.05) return this.resetZoom()
    const pageEl = this.containerEl.doc.elementFromPoint(x, y)?.closest('.page')
    const rects = pageEl ? Array.from(pageEl.querySelectorAll('.textLayer span')).map(s => s.getBoundingClientRect()).filter(r => r.width > 0) : []
    const col = columnAt(rects, x, y, this.container.clientHeight * 0.25)
    const z = blockZoom(col ? col.right - col.left : null, this.container.clientWidth, this.gutter())
    const ox = z.column ? col!.left : x
    this.scaleTo(this.viewer.currentScale * z.k, ox, y)
    this.wantScale = 0
    if (z.column) this.container.scrollLeft += ox - this.container.getBoundingClientRect().left - this.gutter()
  }

  /** Touch: two-finger pinch (focal point follows the fingers), and swipe to turn pages in paged mode. */
  private wireTouch() {
    let pinch: { d0: number; s0: number; mx: number; my: number } | null = null
    let swipe: { x: number; y: number; t: number; sl: number } | null = null
    let raf = 0
    const mid = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2, d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) })
    this.container.addEventListener('touchstart', e => {
      if (this.mode !== 'pages' || !this.viewer?.pagesCount) return
      if (e.touches.length === 2) { const m = mid(e.touches); pinch = { d0: Math.max(10, m.d), s0: this.viewer.currentScale, mx: m.x, my: m.y }; swipe = null }
      else if (e.touches.length === 1) swipe = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), sl: this.container.scrollLeft }
    }, { passive: true })
    this.container.addEventListener('touchmove', e => {
      if (!pinch || e.touches.length !== 2) return
      e.preventDefault()
      const m = mid(e.touches)
      // two-finger pan moves with the fingers; the scale keeps the midpoint fixed
      this.container.scrollLeft -= m.x - pinch.mx; this.container.scrollTop -= m.y - pinch.my
      pinch.mx = m.x; pinch.my = m.y
      const want = Math.min(this.fitBase * 6, Math.max(this.fitBase * 0.5, pinch.s0 * m.d / pinch.d0))
      if (!raf) raf = window.requestAnimationFrame(() => { raf = 0; if (pinch) this.scaleTo(want, pinch.mx, pinch.my) })
    }, { passive: false })
    const end = (e: TouchEvent) => {
      if (pinch && e.touches.length < 2) { pinch = null; this.wantScale = 0; this.noTapUntil = Date.now() + 450; return }
      if (!swipe || e.touches.length || this.layout.scroll !== 'paged' || this.layout.zoom !== 1) { swipe = null; return }
      const t = e.changedTouches[0], dx = t.clientX - swipe.x, dy = t.clientY - swipe.y
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - swipe.t < 700 && Math.abs(this.container.scrollLeft - swipe.sl) < 3) {
        this.turn(turnFor(dx < 0 ? 'right' : 'left', this.layout.dir))
        this.noTapUntil = Date.now() + 400
      }
      swipe = null
    }
    this.container.addEventListener('touchend', end, { passive: true })
    this.container.addEventListener('touchcancel', () => { pinch = null; swipe = null; this.wantScale = 0 }, { passive: true })
  }

  // ───────────────────────── scroll lock ─────────────────────────

  private wheelGesture: AxisGesture | null = null
  /** The page is wider than the view (zoomed in, or a wide page), so it can move both ways. */
  private isWide() { return this.container.scrollWidth > this.container.clientWidth + 4 }
  private lockOn() { return this.plugin.settings.pdfScrollLock && this.mode === 'pages' && !this.area.active && this.isWide() }

  /**
   * Trackpad / wheel on a wide page: the first ~10 px decide the direction, and the rest of the gesture
   * (until 200 ms of quiet) keeps to it. Returns the locked axis, or null when not locking.
   */
  private lockWheel(e: WheelEvent): Axis | null {
    if (e.shiftKey || !this.lockOn()) { this.wheelGesture = null; return null }
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.container.clientHeight : 1
    const dx = e.deltaX * k, dy = e.deltaY * k
    const r = wheelLock(this.wheelGesture, dx, dy, performance.now())
    this.wheelGesture = r.gesture
    if (r.suppress) {
      e.preventDefault()
      this.container.scrollBy(r.axis === 'x' ? dx : 0, r.axis === 'y' ? dy : 0)
    }
    return r.axis
  }

  /**
   * Touch drag on a wide page: once the first ~10 px decide the direction, the other axis is held where the
   * drag began (momentum included, until scrolling settles). Native scrolling keeps its momentum; pinches,
   * text selection and area select are left alone.
   */
  private wireScrollLock() {
    const c = this.container
    let start: { x: number; y: number; left: number; top: number } | null = null
    let pin: { axis: Axis; left: number; top: number } | null = null
    let touching = false, idle = 0
    const release = () => { pin = null; start = null }
    const settle = () => { window.clearTimeout(idle); idle = window.setTimeout(release, 200) }
    c.addEventListener('touchstart', e => {
      window.clearTimeout(idle); release()
      touching = true
      if (e.touches.length !== 1 || this.hasSel() || !this.lockOn()) return
      const t = e.touches[0]
      start = { x: t.clientX, y: t.clientY, left: c.scrollLeft, top: c.scrollTop }
    }, { passive: true })
    c.addEventListener('touchmove', e => {
      if (e.touches.length !== 1) { release(); return } // a pinch zooms and pans freely
      if (!start || pin) return
      const t = e.touches[0], axis = decideAxis(t.clientX - start.x, t.clientY - start.y)
      if (axis) pin = { axis, left: start.left, top: start.top }
    }, { passive: true })
    const end = (e: TouchEvent) => { if (e.touches.length) return; touching = false; if (pin) settle(); else start = null }
    c.addEventListener('touchend', end, { passive: true })
    c.addEventListener('touchcancel', end, { passive: true })
    c.addEventListener('scroll', () => {
      if (!pin) return
      if (pin.axis === 'y' && c.scrollLeft !== pin.left) c.scrollLeft = pin.left
      if (pin.axis === 'x' && c.scrollTop !== pin.top) c.scrollTop = pin.top
      if (!touching) settle()
    }, { passive: true })
  }

  // ───────────────────────── auto-scroll ─────────────────────────

  private autoRaf = 0
  private autoAcc = 0
  private autoLast = 0
  private autoBottomAt: number | null = null
  private autoPaused = false
  private pointerHeld = false
  get autoScrolling(): boolean { return !!this.autoRaf }

  /**
   * Same command and speed as books. Vertical (and Text view): glide down at the speed until the end.
   * Paged: glide down the page, then turn after a short pause. Holds while touching, selecting, or with a
   * panel or popover open; Space pauses, Esc stops.
   */
  toggleAutoScroll() {
    if (this.autoRaf) return this.stopAutoScroll()
    if (!this.doc) return
    this.autoAcc = 0; this.autoLast = 0; this.autoBottomAt = null; this.autoPaused = false
    this.autoRaf = window.requestAnimationFrame(t => this.autoStep(t))
    new Notice('Auto-scroll on. Space pauses, escape stops.')
  }

  stopAutoScroll() {
    if (this.autoRaf) window.cancelAnimationFrame(this.autoRaf)
    this.autoRaf = 0
  }

  private autoStep(now: number) {
    if (!this.autoRaf) return
    if (!this.doc || !this.containerEl.isShown()) return this.stopAutoScroll()
    const dt = this.autoLast ? now - this.autoLast : 0
    this.autoLast = now
    const held = this.autoPaused || this.pointerHeld || this.hasSel() || this.panel.isOpen || this.popover.visible || this.area.active
    if (held) { this.autoAcc = 0; this.autoBottomAt = null }
    else {
      const text = this.mode === 'text', box = text ? this.textView : this.container
      const speed = this.plugin.settings.autoScrollSpeed // read every frame: changes apply live
      const act = autoScrollAction({
        paged: !text && this.layout.scroll === 'paged', top: box.scrollTop, view: box.clientHeight, height: box.scrollHeight,
        lastPage: this.page >= this.doc.numPages, waited: this.autoBottomAt === null ? null : now - this.autoBottomAt, speed,
      })
      if (act === 'end') { this.stopAutoScroll(); new Notice('Auto-scroll stopped: end of the book'); return }
      if (act === 'scroll') {
        this.autoBottomAt = null
        const s = scrollStep(this.autoAcc, dt, speed)
        this.autoAcc = s.acc
        if (s.px) box.scrollTop += s.px
      } else if (act === 'wait') {
        if (this.autoBottomAt === null) this.autoBottomAt = now
      } else {
        this.autoBottomAt = null; this.autoAcc = 0
        const before = this.viewer?.currentPageNumber
        this.turn(1)
        if (this.viewer?.currentPageNumber === before) { this.stopAutoScroll(); return } // last spread
      }
    }
    this.autoRaf = window.requestAnimationFrame(t => this.autoStep(t))
  }

  /** Copy: join line breaks inside a paragraph, keep the paragraph breaks. */
  private onCopy(e: ClipboardEvent) {
    if (!this.hasSel() || !e.clipboardData) return
    e.clipboardData.setData('text/plain', joinCopiedLines(this.containerEl.doc.getSelection()!.toString()))
    e.preventDefault()
  }

  /** Slim page slider above the footer text (visible with the chrome) + a button for the thumbnail grid. */
  private buildScrubber() {
    const bar = el('div', 'octavo-pdf-scrub')
    this.chrome.footer.insertBefore(bar, this.chrome.footerText)
    bar.addEventListener('click', e => e.stopPropagation())
    bar.addEventListener('pointerdown', e => e.stopPropagation())
    const wrap = el('div', 'octavo-pdf-scrub-track', bar)
    this.scrub = el('input', 'octavo-pdf-scrub-input', wrap)
    this.scrub.type = 'range'; this.scrub.min = '1'; this.scrub.step = '1'
    this.scrub.setAttribute('aria-label', 'Go to page')
    this.scrubBubble = el('div', 'octavo-pdf-scrub-bubble', wrap)
    const place = () => {
      const max = Number(this.scrub.max) || 1, v = Number(this.scrub.value)
      this.scrubBubble.setText(String(v))
      this.scrubBubble.setCssProps({ '--scrub-pos': `${max > 1 ? ((v - 1) / (max - 1)) * 100 : 0}%` })
    }
    this.scrub.addEventListener('input', () => { place(); bar.addClass('is-dragging'); this.chrome.show() })
    this.scrub.addEventListener('change', () => {
      bar.removeClass('is-dragging')
      const from = this.page, to = Number(this.scrub.value)
      if (to !== from) { this.goToPage(to); this.offerBack(from) }
    })
    iconButton(bar, 'layout-grid', 'All pages', () => this.panel.open('map'), 'octavo-pdf-scrub-grid')
  }

  async onUnloadFile() { await this.closeDoc() }

  private setImmersive(on: boolean) {
    if (!Platform.isMobile) return
    const active = this.app.workspace.getActiveViewOfType(FileView) === this
    this.containerEl.doc.body.toggleClass('octavo-immersive', on && active)
  }

  async onClose() {
    this.containerEl.doc.body.removeClass('octavo-immersive')
    this.focusMode.exit()
    await this.closeDoc()
  }

  private async closeDoc() {
    // "Back to page 37" belongs to this book, not the next one opened in this tab
    window.clearTimeout(this.backTimer)
    this.chrome?.hideBack()
    // a save still waiting from a page turn must not land in the next book's note
    window.clearTimeout(this.saveTimer)
    this.stopAutoScroll()
    this.awake?.release()
    this.peek?.hide()
    if (this.ready) { await this.savePosition(); await this.logSession() }
    this.ready = false
    this.viewer?.cleanup?.()
    this.viewer?.setDocument?.(null)
    this.viewer = null
    this.textCache.clear()
    this.rawCache.clear()
    this.tts?.dispose()
    this.tts = null
    this.boxCache.clear()
    this.scannedCache.clear()
    this.crop = null
    this.labels = null
    this.area?.cancel()
    window.clearTimeout(this.tapTimer)
    this.textIO?.disconnect()
    this.textView?.empty()
    this.mode = 'pages'
    await this.doc?.destroy?.()
    this.doc = null
    this.chrome?.destroy()
  }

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

  setEphemeralState(state: unknown) {
    if (this.handedOffTo) { this.handedOffTo.setEphemeralState(state); return }
    super.setEphemeralState?.(state)
    const sub = (state as { subpath?: unknown } | null)?.subpath
    if (typeof sub !== 'string' || !sub) return
    // a link Octavo cannot use (#page=iv, a heading) opens the book where you left off, and says so
    const sp = parseSubpath(sub)
    if (!sp || sp.type === 'cfi') { new Notice('Octavo could not find that place in the book, so it opened where you left off.'); return }
    if (!this.ready || !this.viewer?.pagesCount) { this.pendingSubpath = sub; return }
    void this.navigateSubpath(sub)
  }

  private async navigateSubpath(sub: string) {
    const sp = parseSubpath(sub)
    if (!sp || sp.type === 'cfi') return
    const page = Math.min(this.doc?.numPages ?? 1, Math.max(1, sp.type === 'selection' ? sp.selection.page : sp.page))
    const from = this.page
    this.goToPage(page)
    if (this.mode !== 'text') {
      if (sp.type === 'selection') this.whenTextLayer(page, () => this.flashSelection(sp.selection))
      // an area needs only the drawn page, not its text (a scanned page has none)
      if (sp.type === 'rect') this.whenRendered(page, () => this.flashRect(page, sp.rect))
    }
    if (from !== page) this.offerBack(from)
  }

  goToPage(n: number) {
    if (this.mode === 'text') { this.page = Math.min(this.doc?.numPages ?? n, Math.max(1, n)); this.scrollTextTo(this.page); this.updateFooter(); return }
    if (!this.viewer?.pagesCount) return
    this.viewer.currentPageNumber = Math.min(this.doc!.numPages, Math.max(1, n))
  }

  private pageView(n: number): PageView | undefined { return this.viewer?.getPageView?.(n - 1) }

  /** Run `fn` once page n's text layer exists (immediately if it already does). */
  private whenTextLayer(n: number, fn: () => void) {
    if (this.pageView(n)?.textLayer?.textLayer?.textDivs?.length) return fn()
    this.once('textlayerrendered', n, fn)
  }

  /** Run `fn` once page n is drawn (immediately if it is). */
  private whenRendered(n: number, fn: () => void) {
    if (this.pageView(n)?.renderingState === 3 /* FINISHED */) return fn()
    this.once('pagerendered', n, fn)
  }

  /** One pdf.js event for page n, given up after 10 s: a stale wait must not jump the view later on. */
  private once(event: string, n: number, fn: () => void) {
    const bus = this.eventBus
    if (!bus) return
    let timer = 0
    const handler = ({ pageNumber }: { pageNumber: number }) => {
      if (pageNumber !== n) return
      bus.off(event, handler); window.clearTimeout(timer)
      window.setTimeout(() => { if (this.eventBus === bus) fn() }, 30)
    }
    bus.on(event, handler)
    timer = window.setTimeout(() => bus.off(event, handler), 10_000)
  }

  // ───────────────────────── text layer, highlights ─────────────────────────

  /** Tag spans with their PDF++ index and draw this page's highlights. */
  private onTextLayer(n: number) {
    const tl = this.pageView(n)?.textLayer?.textLayer
    const divs = tl?.textDivs
    divs?.forEach((d, i) => (d.dataset.idx = String(i)))
    const strs = tl?.textContentItemsStr
    const items = tl?.textContentItems
    const texts = items?.filter(isText) // once, not once per item: a page can have thousands
    if (strs) this.textCache.set(n, { items: [...strs], eol: strs.map((_, i) => !!texts?.[i]?.hasEOL) })
    this.drawHighlights(n)
    this.tts?.onTextLayer(n)
  }

  private async pageItems(n: number): Promise<{ items: string[]; eol: boolean[] }> {
    const cached = this.textCache.get(n)
    if (cached) return cached
    const page = await this.doc!.getPage(n)
    // the same text as the page's text layer (which skips normalisation), so item offsets mean the same in both
    const textItems = (await page.getTextContent({ disableNormalization: true })).items.filter(isText)
    // the text layer may have filled the cache meanwhile: keep its copy, the one the page's DOM offsets refer to
    const now = this.textCache.get(n)
    if (now) return now
    const v = { items: textItems.map(it => it.str), eol: textItems.map(it => !!it.hasEOL) }
    this.textCache.set(n, v)
    return v
  }

  /** Page text with spaces at line ends, plus each item's start offset (PDF++ indices ↔ text offsets). */
  private pageString(p: { items: string[]; eol: boolean[] }): { text: string; starts: number[] } {
    let text = ''
    const starts: number[] = []
    p.items.forEach((str, i) => { starts.push(text.length); text += str; if (p.eol[i] && !/\s$/.test(str)) text += ' ' })
    return { text, starts }
  }

  private scannedCache = new Map<number, boolean>()
  private imageRectsCache = new Map<number, [number, number, number, number][]>()
  /** A page is "scanned" when one raster image covers most of it (OCR text on top doesn't change that). */
  private async markScanned(n: number) {
    const pv = this.pageView(n)
    if (!pv?.div) return
    let scanned = this.scannedCache.get(n)
    if (scanned === undefined) {
      const page = await this.doc!.getPage(n)
      const ops = await page.getOperatorList()
      const vp = page.getViewport({ scale: 1 })
      const OPS = this.pdfjs!.OPS
      scanned = imageCoverage(ops.fnArray, ops.argsArray, OPS, vp.width, vp.height) >= 0.6
      this.scannedCache.set(n, scanned)
      this.imageRectsCache.set(n, imageRects(ops.fnArray, ops.argsArray, OPS))
    }
    pv.div.toggleClass('is-scanned', scanned)
    if (scanned && this.file) void maybeCloudPrompt(this.plugin, this.root, 'scan', this.file, this.bookId, { isStub: this.isStub })
  }

  /**
   * How PDF pages look, from the same Appearance choices as books: Light/Dark/Auto decides dark, the theme gives
   * the page and ink colours (Original in light = the PDF as printed), and the PDF "Dark mode" row decides how
   * to darken (smart keeps the theme's dark colours, sepia, or Original = never darken this PDF).
   */
  private pageLook(): { dark: boolean; colors: { background: string; foreground: string; photoDim: number } | null; key: string } {
    const s = forBook(this.plugin.settings, this.bookId)
    const look = resolveLook(s, this.containerEl.doc.body.hasClass('theme-dark'))
    let colors: { background: string; foreground: string; photoDim: number } | null = null
    if (look.dark) {
      if (s.pdfDark === 'sepia') colors = { background: '#2b251c', foreground: '#d8c8a8', photoDim: 0.8 }
      else if (s.pdfDark === 'invert-except-images') colors = s.theme === 'original' ? { background: '#1e1e1e', foreground: '#d6d6d6', photoDim: 0.85 } : { background: look.colors.bg, foreground: look.colors.fg, photoDim: 0.85 }
    } else if (s.theme !== 'original') {
      colors = { background: look.colors.bg, foreground: look.colors.fg, photoDim: 1 }
    }
    const dark = look.dark && !!colors
    return { dark, colors, key: JSON.stringify([dark, colors]) }
  }

  /** Recolour a rendered page with the page look: paper and ink take the theme's colours, photos stay photos. */
  private darkenPage(n: number) {
    const pv = this.pageView(n)
    const canvas = pv?.canvas
    const colors = this.pageLook().colors
    if (!pv || !canvas?.width || !colors || canvas.hasClass('octavo-recoloured')) return
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const scanned = !!this.scannedCache.get(n)
      // born-digital page: exact image boxes from the PDF, PDF user space → viewport px → canvas px
      const k = canvas.width / pv.viewport.width
      const images = scanned ? undefined : (this.imageRectsCache.get(n) ?? []).map(r => {
        const [a, b, c, d] = pv.viewport.convertToViewportRectangle(r) as number[]
        return {
          x0: Math.max(0, Math.floor(Math.min(a, c) * k)), y0: Math.max(0, Math.floor(Math.min(b, d) * k)),
          x1: Math.min(canvas.width, Math.ceil(Math.max(a, c) * k)), y1: Math.min(canvas.height, Math.ceil(Math.max(b, d) * k)),
        }
      }).filter(b => b.x1 - b.x0 > 8 && b.y1 - b.y0 > 8)
      recolourScan(img.data, canvas.width, canvas.height, { ...colors, scanned, images })
      ctx.putImageData(img, 0, 0)
      canvas.addClass('octavo-recoloured')
    } catch (e) { console.warn('Octavo: scan recolour failed, using invert', e) }
  }

  private hasSel(): boolean {
    const s = this.containerEl.doc.getSelection()
    return !!s && !s.isCollapsed && this.container.contains(s.anchorNode) && s.toString().trim().length > 0
  }

  /** The selection the menu was opened for: on iPhone and iPad, tapping a menu button clears the live selection first. */
  private menuRange: Range | null = null

  /** The live selection in the PDF, else the one the menu was opened for (a tap on the menu cleared the live one). */
  private currentRange(): Range | null {
    if (this.hasSel()) return this.containerEl.doc.getSelection()!.getRangeAt(0)
    return this.menuRange?.startContainer.isConnected && !this.menuRange.collapsed ? this.menuRange : null
  }

  private checkSelection() {
    if (!this.hasSel()) return
    const range = this.containerEl.doc.getSelection()!.getRangeAt(0)
    this.menuRange = range.cloneRange()
    // read when the button is tapped: the selection may have grown since the menu opened
    const text = () => (this.currentRange() ?? range).toString()
    const host = this.toolHost()
    const inside = host ? this.highlightContaining() : null
    const tools = inside && host ? {
      // a word selected inside a highlight: the highlight's reading tools, Blank word on that word (design v7, screen 3)
      think: () => { this.popover.hide(); this.plugin.openThink(host, inside) },
      blank: () => { const w = text().trim(); this.popover.hide(); this.plugin.openBlankWord(host, inside, { word: w, index: inside.anchor.quote.exact.indexOf(w) }) },
      permanent: () => { this.popover.hide(); this.plugin.openPermanentNote(host, inside) },
    } : {
      think: () => void this.createHighlight(this.plugin.settings.defaultColor, 'highlight').then(h => { const ht = this.toolHost(); if (h && ht) this.plugin.openThink(ht, h) }),
    }
    this.popover.show(range.getBoundingClientRect(), {
      ...tools,
      color: c => void this.createHighlight(c, 'highlight'),
      underline: () => void this.createHighlight(this.plugin.settings.defaultColor, 'underline'),
      note: () => void this.createHighlight(this.plugin.settings.defaultColor, 'highlight', true),
      tags: () => void this.createHighlight(this.plugin.settings.defaultColor, 'highlight', false, true),
      copyLink: () => void this.copySelectionLink(),
      copyAs: e => showCopyMenu(this.plugin, e, () => this.copySource(), () => this.popover.hide()),
      define: () => void this.plugin.define(text(), text()),
      ask: () => void this.askAbout(text()),
      summarise: () => { this.popover.hide(); void this.plugin.summarise(text(), this.title) },
      speak: () => { const got = this.selectionToPdf(); this.popover.hide(); if (got) { this.containerEl.doc.getSelection()?.removeAllRanges(); void this.readAloud().play(got.sel.page, got.sel.beginIndex, got.sel.beginOffset) } else Speaker.say(text(), this.plugin.settings.tts) },
      translate: () => { this.popover.hide(); void this.plugin.translate(text(), this.title) },
      card: () => { this.popover.hide(); this.plugin.quoteCard(joinCopiedLines(text()), this.title, this.note) },
    })
  }

  /** Lines of text on screen now (for the reading ruler): the Text view, or the pages' text layers. */
  private textLines() {
    const view = this.root.getBoundingClientRect()
    if (this.mode === 'text') return mergeTextLines(textRects(this.textView, view), view.top, view.bottom)
    const rects: TextRect[] = []
    for (const page of Array.from(this.container.querySelectorAll('.page'))) {
      const pr = page.getBoundingClientRect()
      if (pr.bottom < view.top || pr.top > view.bottom) continue
      for (const span of Array.from(page.querySelectorAll('.textLayer span'))) {
        const r = span.getBoundingClientRect()
        if (r.width > 1 && r.right > view.left && r.left < view.right) rects.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })
      }
    }
    // a scanned page has no text layer: the ruler keeps a plain band
    return rects.length ? mergeTextLines(rects, view.top, view.bottom) : null
  }

  /** Back after a break: offer the story so far (Settings → Reading → "Offer a recap after"). */
  private offerRecap(progress: number) {
    offerRecap(this.root, { afterDays: this.plugin.settings.recapAfterDays, lastRead: this.lastReadBefore, progress, aiReady: this.plugin.aiAvailable(), run: () => void this.plugin.recap(this) })
  }

  /** Page Flip-style peek: scrub to any page and see it, while the page you are on stays put. */
  openPeek() {
    const doc = this.doc
    if (!doc) return
    let task: { cancel(): void } | null = null
    let seq = 0
    this.peek.open({
      min: 1, max: doc.numPages, value: this.page,
      label: v => `Page ${pageLabel(this.labels, v)} of ${doc.numPages}`,
      show: async (v, host) => {
        task?.cancel()
        // only the latest scrub may land: an earlier, slower page must not replace it
        const mine = ++seq
        const page = await doc.getPage(v)
        if (mine !== seq) return
        const one = page.getViewport({ scale: 1 })
        const scale = Math.min((host.clientWidth || 320) / one.width, (host.clientHeight || 420) / one.height) * (window.devicePixelRatio || 1)
        const vp = page.getViewport({ scale })
        const c = createEl('canvas', { cls: 'octavo-peek-page' })
        c.width = Math.floor(vp.width); c.height = Math.floor(vp.height)
        const t = page.render({ canvasContext: c.getContext('2d')!, viewport: vp })
        task = t
        // canvases are freed when dropped (iOS caps canvas memory; long scrubs made dozens)
        try { await t.promise } catch { releaseCanvas(c); return }
        if (mine !== seq) { releaseCanvas(c); return }
        host.querySelectorAll('canvas').forEach(releaseCanvas)
        host.replaceChildren(c)
        return this.chapterOf(v)?.title ?? ''
      },
      go: v => { const from = this.page; this.goToPage(v); if (from !== v) this.offerBack(from) },
      dispose: () => { seq++; task?.cancel() },
    })
  }

  /** "Story so far" input: the pages up to this one (about 12k characters), saved chapter summaries, highlights so far. */
  async recapInput(): Promise<RecapInput | null> {
    if (!this.doc) return null
    const parts: string[] = []
    let len = 0
    for (let p = this.page; p >= 1 && len < 12_000; p--) {
      const { text } = this.pageString(await this.pageItems(p))
      parts.unshift(text); len += text.length
    }
    const highlights = [...this.highlights.values()].filter(h => (h.anchor.pdf?.page ?? Infinity) <= this.page)
      .sort((a, b) => (a.anchor.pdf?.page ?? 0) - (b.anchor.pdf?.page ?? 0)).map(h => h.anchor.quote.exact)
    const summaries = this.note ? savedSummaries(await this.app.vault.cachedRead(this.note)) : []
    return { recent: parts.join('\n\n').trim(), highlights, summaries, bookTitle: this.title, position: this.fraction() }
  }

  // ───── for AI features (summarise chapter, flashcards) ─────
  get bookNote(): TFile | null { return this.note }
  get bookTitle(): string { return this.title }

  /** A highlight, or the current selection, for "Copy as…" / "Copy citation" (reader/copy.ts). */
  async copySource(h?: Highlight): Promise<CopySource | null> {
    if (!this.file) return null
    const base = { book: this.file, note: this.note, title: this.title }
    if (h) {
      const page = h.anchor.pdf?.page ?? pageFromLabel(h.label)
      return { ...base, text: h.anchor.quote.exact, subpath: h.anchor.pdf ? formatPdfSubpath(h.anchor.pdf, h.color) : page ? `#page=${page}` : '', label: h.label, page, color: h.color, comment: h.note }
    }
    const got = this.selectionToPdf()
    if (!got) return null
    const page = got.sel.page
    return { ...base, text: joinCopiedLines(got.text), subpath: formatPdfSubpath(got.sel), page, label: [this.chapterOf(page)?.title, `p. ${page}`].filter(Boolean).join(' · ') }
  }

  /** The outline chapter around the current page (or the next 10 pages without an outline), as plain text. */
  async chapterForAi(): Promise<{ title: string; text: string } | null> {
    if (!this.doc) return null
    const ch = this.chapterOf(this.page)
    const start = ch?.start ?? this.page
    const end = Math.min(ch?.end ?? this.page + 9, start + 59, this.doc.numPages)
    const pages: string[] = []
    let size = 0
    for (let n = start; n <= end && size < 120_000; n++) {
      const t = this.pageString(await this.pageItems(n)).text.trim()
      pages.push(t)
      size += t.length
    }
    return { title: ch?.title || `${this.title}, pages ${start} to ${end}`, text: pages.join('\n\n') }
  }

  highlightsForAi(): Array<{ text: string; note?: string }> {
    return [...this.highlights.values()].map(h => ({ text: h.anchor.quote.exact, note: h.note })).filter(h => h.text.trim())
  }

  private async askAbout(text: string) {
    const ctx = this.pageString(await this.pageItems(this.page)).text.slice(0, 3000)
    void this.plugin.ask(text, ctx, this.title, this.fraction())
  }

  private pageOf(node: Node): number | null {
    const pageEl = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest('.page') as HTMLElement | null
    const n = Number(pageEl?.dataset.pageNumber)
    return Number.isFinite(n) && n > 0 ? n : null
  }

  /** DOM selection → PDF++ selection (text-layer item index + char offset, both ends). */
  private selectionToPdf(): { sel: PdfSelection; text: string } | null {
    const r = this.currentRange()
    if (!r) return null
    const page = this.pageOf(r.startContainer)
    if (!page) return null
    const pos = (node: Node, off: number): [number, number] | null => {
      const span = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest('[data-idx]') as HTMLElement | null
      if (!span) return null
      let o = 0
      const walker = this.containerEl.doc.createTreeWalker(span, NodeFilter.SHOW_TEXT)
      for (let t = walker.nextNode(); t; t = walker.nextNode()) { if (t === node) return [Number(span.dataset.idx), o + off]; o += (t as Text).data.length }
      return [Number(span.dataset.idx), node.nodeType === 1 ? (off > 0 ? span.textContent?.length ?? 0 : 0) : off]
    }
    // a selection edge on a line break or a wrapper (triple-click, a drag past the line end) is in no item:
    // take the nearest item inside the selection, not the end of the page
    const near = (node: Node, off: number, forward: boolean): [number, number] | null => {
      const layer = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest('.textLayer')
      if (!layer) return null
      const at = this.containerEl.doc.createRange(); at.setStart(node, off); at.collapse(true)
      const spans = Array.from(layer.querySelectorAll<HTMLElement>('[data-idx]'))
      const s = forward ? spans.find(x => at.comparePoint(x, 0) >= 0) : spans.filter(x => at.comparePoint(x, x.childNodes.length) <= 0).at(-1)
      return s ? [Number(s.dataset.idx), forward ? 0 : s.textContent?.length ?? 0] : null
    }
    const a = pos(r.startContainer, r.startOffset) ?? near(r.startContainer, r.startOffset, true)
    let b = pos(r.endContainer, r.endOffset) ?? near(r.endContainer, r.endOffset, false)
    if (!a) return null
    if (!b || this.pageOf(r.endContainer) !== page) {
      const items = this.textCache.get(page)?.items ?? []
      b = [Math.max(0, items.length - 1), items.at(-1)?.length ?? 0]
    }
    return { sel: { page, beginIndex: a[0], beginOffset: a[1], endIndex: b[0], endOffset: b[1] }, text: r.toString() }
  }

  private async quoteOn(sel: PdfSelection) {
    const { text, starts } = this.pageString(await this.pageItems(sel.page))
    const start = (starts[sel.beginIndex] ?? 0) + sel.beginOffset
    const end = (starts[sel.endIndex] ?? text.length) + sel.endOffset
    const q = makeQuote(text, start, Math.max(start, end))
    return { ...q, exact: q.exact.trim() }
  }

  private chapterOf(page: number): { title: string; start: number; end: number } | null {
    const flat = this.outline.filter(o => o.depth === 0)
    for (let i = flat.length - 1; i >= 0; i--) if (flat[i].page <= page) return { title: flat[i].title, start: flat[i].page, end: (flat[i + 1]?.page ?? (this.doc?.numPages ?? page) + 1) - 1 }
    return null
  }

  private async createHighlight(color: HighlightColor, style: 'highlight' | 'underline', withNote = false, withTags = false): Promise<Highlight | null> {
    if (!this.file || !this.note) return null
    const got = this.selectionToPdf()
    if (!got) return null
    const h: Highlight = {
      id: newHighlightId(), color, style, created: new Date().toISOString(),
      label: [this.chapterOf(got.sel.page)?.title, pageRef(this.labels, got.sel.page)].filter(Boolean).join(' · '),
      anchor: { pdf: got.sel, quote: await this.quoteOn(got.sel) },
    }
    if (withNote) {
      const n = await new TextPromptModal(this.app, 'Note', '', 'Add a note to this highlight').result()
      if (n === null) return null
      h.note = n || undefined
    }
    if (withTags) {
      const tags = await new TagPromptModal(this.app, []).result()
      if (tags === null) return null
      h.tags = tags.length ? tags : undefined
    }
    this.containerEl.doc.getSelection()?.removeAllRanges()
    this.popover.hide()
    this.highlights.set(h.id, { ...h, lines: [0, 0] })
    this.drawHighlights(got.sel.page)
    await this.plugin.library.saveHighlight(this.file, this.note, h)
    this.session.highlights++
    if (this.plugin.settings.autoPaste) await this.plugin.autoPaste(h, this.file, this.note)
    return h
  }

  /** Chapter study: this chapter's title, text and highlights (null before the note exists). */
  studyContext(): StudyContext | null {
    if (!this.file || !this.note) return null
    const ch = this.chapterOf(this.page)
    const from = ch?.start ?? this.page, to = ch?.end ?? this.page + 9
    const book = this.file, note = this.note
    return {
      book, note, title: this.title,
      chapter: ch?.title || `${this.title}, pages ${from} to ${to}`,
      text: async () => (await this.chapterForAi())?.text ?? '',
      highlights: () => [...this.highlights.values()].filter(h => !!h.anchor.pdf && h.anchor.pdf.page >= from && h.anchor.pdf.page <= to)
        .sort((a, b) => a.anchor.pdf!.page - b.anchor.pdf!.page || a.anchor.pdf!.beginIndex - b.anchor.pdf!.beginIndex)
        .map(h => ({ text: h.anchor.quote.exact, link: this.plugin.library.linkFor(book, note, h) })),
    }
  }

  /** What the reading tools need: the book, its note and title (null before the note exists). */
  private toolHost(): ToolHost | null { return this.file && this.note ? { book: this.file, note: this.note, title: this.title } : null }

  /** The highlight the current selection lies inside (a word selected in a highlight, for Blank word), if any. */
  private highlightContaining(): ParsedHighlight | null {
    const got = this.selectionToPdf()
    if (!got) return null
    const s = got.sel
    const le = (a: [number, number], b: [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])
    return [...this.highlights.values()].find(h => {
      const p = h.anchor.pdf
      return !!p && p.page === s.page && le([p.beginIndex, p.beginOffset], [s.beginIndex, s.beginOffset]) && le([s.endIndex, s.endOffset], [p.endIndex, p.endOffset])
    }) ?? null
  }

  private async copySelectionLink() {
    const got = this.selectionToPdf()
    if (!got || !this.file || !this.note) return
    const snippet = got.text.slice(0, 60).replace(/\s+/g, ' ')
    // the link keeps the physical page (PDF++ grammar); the alias shows the printed one when the book has its own numbering
    const alias = hasOwnLabel(this.labels, got.sel.page) ? `${snippet} (${pageRef(this.labels, got.sel.page)})` : snippet
    const link = this.app.fileManager.generateMarkdownLink(this.file, this.note.path, formatPdfSubpath(got.sel), alias).replace(/^!/, '')
    await navigator.clipboard.writeText(link)
    new Notice('Link copied')
    this.popover.hide()
  }

  private async loadHighlights() {
    if (!this.note) return
    this.highlights = new Map((await this.plugin.library.highlights(this.note)).map(h => [h.id, h]))
    this.redrawAll()
    this.panel?.tab === 'highlights' && this.panel.refresh()
  }

  /** Rects for a PDF++ selection, relative to the page element, one per line. */
  private selectionRects(n: number, sel: PdfSelection): DOMRect[] {
    const pv = this.pageView(n)
    const divs: HTMLElement[] | undefined = pv?.textLayer?.textLayer?.textDivs
    if (!pv?.div || !divs?.length) return []
    const point = (idx: number, off: number): [Node, number] | null => {
      const sp = divs[idx]
      if (!sp) return null
      const walker = this.containerEl.doc.createTreeWalker(sp, NodeFilter.SHOW_TEXT)
      let o = off
      for (let t = walker.nextNode(); t; t = walker.nextNode()) { const len = (t as Text).data.length; if (o <= len) return [t, o]; o -= len }
      return [sp, sp.childNodes.length]
    }
    const a = point(sel.beginIndex, sel.beginOffset), b = point(sel.endIndex, sel.endOffset)
    if (!a || !b) return []
    const r = this.containerEl.doc.createRange()
    try { r.setStart(a[0], a[1]); r.setEnd(b[0], b[1]) } catch { return [] }
    const base = pv.div.getBoundingClientRect()
    return mergeLines(Array.from(r.getClientRects()).filter(x => x.width > 0.5 && x.height > 0.5)
      .map(x => new DOMRect(x.left - base.left, x.top - base.top, x.width, x.height)))
  }

  private hlLayer(n: number): HTMLElement | null {
    const pv = this.pageView(n)
    if (!pv?.div) return null
    let layer = pv.div.querySelector<HTMLElement>(':scope > .octavo-pdf-hl')
    if (!layer) layer = el('div', 'octavo-pdf-hl', pv.div)
    return layer
  }

  private drawHighlights(n: number) {
    const layer = this.hlLayer(n)
    if (!layer || !this.pageView(n)?.textLayer?.textLayer?.textDivs?.length) return
    layer.empty()
    const marks: Array<{ sel: PdfSelection; color: string; cls: string; onClick: (e: MouseEvent) => void }> = []
    for (const h of this.highlights.values()) {
      let sel = h.anchor.pdf
      if (!sel) sel = this.anchorQuote(n, h) ?? undefined
      if (!sel || sel.page !== n) continue
      marks.push({ sel, color: COLOR_CSS[h.color], cls: h.style === 'underline' ? 'is-underline' : '', onClick: e => this.onHighlightClick(h, e) })
    }
    for (const b of this.backlinks) {
      if (b.subpath.type !== 'selection' || b.subpath.selection.page !== n) continue
      marks.push({ sel: b.subpath.selection, color: 'var(--octavo-backlink, #8a7cff)', cls: 'is-backlink', onClick: () => void this.app.workspace.openLinkText(b.sourcePath, '', 'split') })
    }
    for (const m of marks) for (const r of this.selectionRects(n, m.sel)) {
      const d = el('div', `octavo-pdf-hlmark ${m.cls}`, layer)
      d.setCssStyles({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }); d.setCssProps({ '--c': m.color })
      d.onclick = e => { e.stopPropagation(); m.onClick(e) }
    }
  }

  private redrawAll() { if (this.viewer) for (let n = 1; n <= (this.doc?.numPages ?? 0); n++) if (this.pageView(n)?.textLayer?.textLayer?.textDivs?.length) this.drawHighlights(n) }

  /** Imported highlights (quote only): find on this page and upgrade to a PDF++ selection. */
  private anchorQuote(n: number, h: ParsedHighlight): PdfSelection | null {
    const p = this.textCache.get(n)
    if (!p) return null
    // a short quote ("I don't know.") can appear on many pages: with a known page ("p. 12" from Zotero, KOReader) it is
    // only placed near it, so the first page that happens to load does not claim it for good. Near, not on: a printed
    // page number is often behind the PDF's own by the front matter.
    const labelled = Number(pageFromLabel(h.label))
    if (Number.isInteger(labelled) && labelled > 0 && h.anchor.quote.exact.length < 60 && (n < labelled || n > labelled + 40)) return null
    const { text, starts } = this.pageString(p)
    const m = findQuote(text, h.anchor.quote)
    if (!m) return null
    const itemAt = (off: number) => { let i = 0; while (i + 1 < starts.length && starts[i + 1] <= off) i++; return i }
    const bi = itemAt(m.start), ei = itemAt(Math.max(m.start, m.end - 1))
    const sel = { page: n, beginIndex: bi, beginOffset: m.start - starts[bi], endIndex: ei, endOffset: Math.min((p.items[ei] ?? '').length, m.end - starts[ei]) }
    if (!h.id) return sel
    const up: Highlight = { ...h, anchor: { ...h.anchor, pdf: sel } }
    this.highlights.set(h.id, { ...h, anchor: up.anchor })
    if (this.file && this.note) void this.plugin.library.saveHighlight(this.file, this.note, up)
    return sel
  }

  private onHighlightClick(h: ParsedHighlight, e: MouseEvent) {
    const rect = (e.target as HTMLElement).getBoundingClientRect()
    if ((e.ctrlKey || e.metaKey) && this.note) {
      this.app.workspace.trigger('hover-link', { event: e, source: 'octavo', hoverParent: this, targetEl: e.target, linktext: `${this.note.path}#^oct-${h.id}`, sourcePath: this.file?.path ?? '' })
      return
    }
    this.popover.show(rect, {
      color: c => void this.updateHighlight(h, { color: c, style: 'highlight' }),
      underline: () => void this.updateHighlight(h, { style: h.style === 'underline' ? 'highlight' : 'underline' }),
      note: detach(async () => { const n = await new TextPromptModal(this.app, 'Note', h.note ?? '', 'Note').result(); if (n !== null) await this.updateHighlight(h, { note: n || undefined }) }),
      tags: detach(async () => { this.popover.hide(); const t = await new TagPromptModal(this.app, h.tags ?? []).result(); if (t !== null) await this.updateHighlight(h, { tags: t.length ? t : undefined }) }),
      copyLink: detach(async () => { await navigator.clipboard.writeText(this.plugin.library.linkFor(this.file!, this.note!, h)); new Notice('Link copied'); this.popover.hide() }),
      copyAs: e => showCopyMenu(this.plugin, e, () => this.copySource(h), () => this.popover.hide()),
      define: () => void this.plugin.define(h.anchor.quote.exact, h.anchor.quote.exact),
      ask: () => void this.askAbout(h.anchor.quote.exact),
      speak: () => { this.popover.hide(); Speaker.say(h.anchor.quote.exact, this.plugin.settings.tts) },
      translate: () => { this.popover.hide(); void this.plugin.translate(h.anchor.quote.exact, this.title) },
      card: () => { this.popover.hide(); this.plugin.quoteCard(h.anchor.quote.exact, this.title, this.note) },
      remove: detach(async () => { this.popover.hide(); if (!(await this.plugin.confirmRemoveHighlight(this.note, h.id))) return; this.highlights.delete(h.id); this.redrawAll(); if (this.note) await this.plugin.library.deleteHighlight(this.note, h.id) }),
      openInNote: () => { this.popover.hide(); if (this.note) void this.app.workspace.openLinkText(`${this.note.path}#^oct-${h.id}`, '', 'split') },
      ...(this.toolHost() ? {
        think: () => { this.popover.hide(); this.plugin.openThink(this.toolHost()!, h) },
        blank: () => { this.popover.hide(); this.plugin.openBlankWord(this.toolHost()!, h) },
        permanent: () => { this.popover.hide(); this.plugin.openPermanentNote(this.toolHost()!, h) },
      } : {}),
    }, { color: h.color, underline: h.style === 'underline' })
  }

  private async updateHighlight(h: ParsedHighlight, patch: Partial<Highlight>) {
    if (!this.file || !this.note) return
    const next = { ...h, ...patch }
    this.highlights.set(h.id, next)
    this.popover.hide()
    this.redrawAll()
    await this.plugin.library.saveHighlight(this.file, this.note, next)
  }

  // ───────────────────────── area (region) capture ─────────────────────────

  /** "Select area": drag a rectangle over a page, then copy it as a PDF++ embed or an image, or add it to the book note. */
  toggleAreaSelect() {
    if (this.area.active) { this.area.cancel(); return }
    if (this.mode !== 'pages') { new Notice('Switch to page view to select an area'); return }
    this.area.start()
    new Notice('Drag over the page to select an area. Press escape to cancel.', 3000)
  }

  get areaSelecting() { return this.area?.active ?? false }

  /** The drag (page-canvas CSS px) → PDF++ rect in PDF points, through the page's current pdf.js viewport. */
  private pickToRect(p: AreaPick): PdfRect | null {
    const vp = this.pageView(p.pageNumber)?.viewport
    if (!vp?.transform || !p.width) return null
    const sx = vp.width / p.width, sy = vp.height / p.height
    return viewportToPdfRect(vp.transform, p.box.x * sx, p.box.y * sy, (p.box.x + p.box.w) * sx, (p.box.y + p.box.h) * sy)
  }

  private onAreaPicked(p: AreaPick) {
    const rect = this.pickToRect(p)
    if (!rect || !this.file) { p.clear(); return }
    const n = p.pageNumber
    const m = new Menu()
    m.addItem(i => i.setTitle('Copy as embed link').setIcon('link').onClick(() => void this.copyRegionLink(n, rect)))
    m.addItem(i => i.setTitle('Copy as image').setIcon('image').onClick(() => void this.copyRegionImage(n, rect)))
    m.addItem(i => i.setTitle('Add to book note').setIcon('file-plus').onClick(() => void this.addRegionToNote(n, rect)))
    m.addItem(i => i.setTitle('Select another area').setIcon('box-select').onClick(() => this.area.start()))
    m.onHide(() => window.setTimeout(() => p.clear(), 150))
    m.showAtPosition({ x: p.clientX, y: p.clientY }, this.containerEl.doc)
  }

  /** `![[Book.pdf#page=N&rect=l,b,r,t|Book, p. xii]]`: PDF++ grammar, physical page in the link, printed page in the alias. */
  regionEmbed(n: number, rect: PdfRect, sourcePath = this.note?.path ?? ''): string {
    const link = this.app.fileManager.generateMarkdownLink(this.file!, sourcePath, formatRectSubpath(n, rect), `${this.file!.basename}, ${pageRef(this.labels, n)}`)
    return link.startsWith('!') ? link : `!${link}`
  }

  private async copyRegionLink(n: number, rect: PdfRect) {
    await navigator.clipboard.writeText(this.regionEmbed(n, rect))
    new Notice('Embed link copied')
  }

  /** The region at 2× (2 px per PDF point), as printed (no dark-mode colours). */
  private async regionPng(n: number, rect: PdfRect): Promise<Blob> {
    const page = await this.doc!.getPage(n)
    const canvas = await renderRegion(page, rect, Math.max(1, rect[2] - rect[0]), { dpr: 2, doc: this.containerEl.doc })
    const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/png'))
    canvas.width = canvas.height = 0
    if (!blob) throw new Error('Could not encode the image')
    return blob
  }

  private async copyRegionImage(n: number, rect: PdfRect) {
    if (!this.file) return
    let blob: Blob
    try { blob = await this.regionPng(n, rect) } catch (e) { new Notice(`Could not render the area: ${(e as Error).message}`); return }
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      new Notice('Image copied')
      return
    } catch { /* no image clipboard here (some mobile webviews): save it to the vault instead */ }
    const name = `${this.file.basename} p${n} ${rect.join('-')}.png`.replace(/[\\/:*?"<>|#^[\]]/g, '')
    const path = await this.app.fileManager.getAvailablePathForAttachment(name, this.note?.path ?? this.file.path)
    const img = await this.app.vault.createBinary(path, await blob.arrayBuffer())
    const embed = this.app.fileManager.generateMarkdownLink(img, this.note?.path ?? '')
    await navigator.clipboard.writeText(embed.startsWith('!') ? embed : `!${embed}`).catch(() => {})
    new Notice(`Image saved to ${path}; its embed was copied`)
  }

  private async addRegionToNote(n: number, rect: PdfRect) {
    if (!this.file || !this.note) return
    const ref = pageRef(this.labels, n)
    const pageLink = this.app.fileManager.generateMarkdownLink(this.file, this.note.path, `#page=${n}`, ref).replace(/^!/, '')
    const chapter = this.chapterOf(n)?.title
    const block = [`> [!quote] ${chapter ? `${chapter} · ` : ''}${ref}`, `> ${this.regionEmbed(n, rect)}`, `> ${pageLink}`].join('\n')
    await this.app.vault.process(this.note, md => `${md.replace(/\s+$/, '')}\n\n${block}\n`)
    new Notice('Area added to the book note')
  }

  /** Briefly outline a PDF++ rect (followed `#page=N&rect=…` link). */
  private flashRect(n: number, rect: readonly number[]) {
    const pv = this.pageView(n)
    const wrap = pv?.div?.querySelector('.canvasWrapper') as HTMLElement | null
    if (!pv?.viewport || !wrap) return
    const b = pdfRectToViewport(pv.viewport.transform, rect)
    const k = wrap.offsetWidth / pv.viewport.width
    const d = el('div', 'octavo-pdf-area is-flash', pv.div)
    d.setCssStyles({ left: `${wrap.offsetLeft + b.x * k}px`, top: `${wrap.offsetTop + b.y * k}px`, width: `${b.w * k}px`, height: `${b.h * k}px` })
    window.setTimeout(() => d.remove(), 2500)
    this.container.scrollTo({ top: pv.div.offsetTop + wrap.offsetTop + b.y * k - this.container.clientHeight / 4, behavior: 'smooth' })
  }

  private flashSelection(sel: PdfSelection) {
    const layer = this.hlLayer(sel.page)
    const rects = this.selectionRects(sel.page, sel)
    if (!layer || !rects.length) return
    for (const r of rects) {
      const d = el('div', 'octavo-pdf-flash', layer)
      d.setCssStyles({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
      window.setTimeout(() => d.remove(), 2200)
    }
    const pv = this.pageView(sel.page)!
    this.container.scrollTo({ top: pv.div.offsetTop + rects[0].top - this.container.clientHeight / 3, behavior: 'smooth' })
  }

  private refreshBacklinks() {
    if (!this.file) return
    this.backlinks = this.plugin.library.backlinks(this.file).filter(b => b.sourcePath !== this.note?.path && b.subpath.type === 'selection')
    this.redrawAll()
  }

  // ───────────────────────── look, position, chrome ─────────────────────────

  applyLook() {
    const s = this.plugin.settings
    const look = this.pageLook()
    this.root.toggleClass('octavo-dark', look.dark)
    this.root.toggleClass('octavo-footer-off', s.footer === 'off')
    this.root.dataset.pdfDark = s.pdfDark
    // New page colours: redraw the pages where they are. Rebuilding the viewer lost the place on the page.
    if (this.viewer && this.darkKey !== look.key) { this.darkKey = look.key; this.viewer.refresh() }
    this.styleTextView()
    this.setMode(s.pdfMode)
    this.dimmer.set(s.dim)
    const t = resolveLook(forBook(s, this.bookId), false).typo
    this.ruler.set(s.ruler, { style: s.rulerStyle, lines: s.rulerLines, darkness: s.rulerDarkness }, this.mode === 'text' ? 16 * 1.15 * (t.fontSize / 100) * t.lineHeight : 26)
    this.updateFooter()
  }

  // ───────────────────────── Text view (reflowed PDF) ─────────────────────────

  private mode: 'pages' | 'text' = 'pages'

  private setMode(mode: 'pages' | 'text') {
    if (!this.doc) return
    if (mode === this.mode && (mode === 'pages' || this.textView.childElementCount)) return
    const page = this.page
    this.mode = mode
    this.container.toggle(mode === 'pages')
    this.textView.toggle(mode === 'text')
    this.root.toggleClass('is-textview', mode === 'text')
    if (mode === 'text') { this.buildTextView(); window.setTimeout(() => this.scrollTextTo(page), 30) }
    else { this.goToPage(page); this.fit() }
  }

  private styleTextView() {
    const look = resolveLook(forBook(this.plugin.settings, this.bookId), this.containerEl.doc.body.hasClass('theme-dark'))
    const t = look.typo
    const obsidianFont = getComputedStyle(this.containerEl.doc.body).getPropertyValue('--font-text').trim()
    const keep = this.mode === 'text' ? this.textPlace() : null
    const st = this.textView.style
    st.setProperty('--tv-bg', look.colors.bg)
    st.setProperty('--tv-fg', look.colors.fg)
    st.setProperty('--tv-font', fontStack(t.font === 'publisher' ? 'serif' : t.font, obsidianFont) ?? 'serif')
    st.setProperty('--tv-size', `${(t.fontSize / 100) * 1.15}em`)
    st.setProperty('--tv-lh', String(t.lineHeight))
    // line width in characters (about half an em each): Narrow 55, Medium 66, Wide 80, Full
    const chars = LINE_CHARS[this.plugin.settings.lineWidth] ?? LINE_CHARS.medium
    st.setProperty('--tv-measure', chars ? `${chars / 2}em` : '100%')
    st.setProperty('--tv-align', t.justify ? 'justify' : 'start')
    st.setProperty('--tv-hyphens', t.hyphenate ? 'auto' : 'manual')
    // A new font or size reflows the text: keep the same spot of the same page at the top, again once fonts load.
    if (keep) { this.restoreTextPlace(keep); void this.containerEl.doc.fonts.ready.then(() => this.restoreTextPlace(keep)) }
  }

  private textPlace(): { sec: HTMLElement; f: number } | null {
    const top = this.textView.scrollTop
    for (const sec of Array.from(this.textView.querySelectorAll<HTMLElement>('.octavo-reflow-page'))) {
      if (sec.offsetTop + sec.offsetHeight > top) return { sec, f: sec.offsetHeight ? Math.max(0, top - sec.offsetTop) / sec.offsetHeight : 0 }
    }
    return null
  }

  private restoreTextPlace({ sec, f }: { sec: HTMLElement; f: number }) {
    if (sec.isConnected) this.textView.scrollTop = sec.offsetTop + f * sec.offsetHeight
  }

  private buildTextView() {
    this.textIO?.disconnect()
    this.textView.empty()
    const article = el('article', 'octavo-reflow', this.textView)
    this.textIO = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) { this.textIO?.unobserve(e.target); void this.fillTextPage(e.target as HTMLElement) }
    }, { root: this.textView, rootMargin: '200% 0px' })
    for (let n = 1; n <= this.doc!.numPages; n++) {
      const sec = el('section', 'octavo-reflow-page', article)
      sec.dataset.page = String(n)
      sec.addClass('octavo-reflow-pending')
      this.textIO.observe(sec)
    }
  }

  private async fillTextPage(sec: HTMLElement) {
    const n = Number(sec.dataset.page)
    const page = await this.doc!.getPage(n)
    let raw: TextItem[] = this.rawCache.get(n) ?? []
    if (!this.rawCache.has(n)) {
      raw = (await page.getTextContent()).items.filter(isText)
      this.rawCache.set(n, raw)
    }
    const blocks = reflow(raw)
    const vp1 = page.getViewport({ scale: 1 })
    sec.removeClass('octavo-reflow-pending')
    const marker = el('div', 'octavo-reflow-pagenum', sec, String(n))
    marker.setAttribute('aria-label', `Page ${n}`)
    // figures: blank-of-text bands that contain ink, cropped from a rendered page
    const bodySize = blocks.find(b => b.type === 'p')?.size ?? 10
    const bands = figureBands(blocks, vp1.height, bodySize * 4)
    // keep crops clear of neighbouring text lines
    const inset = bodySize * 0.45
    const trimmed = bands.map(b => ({ top: b.top - (b.top < vp1.height - 1 ? inset : 0), bottom: b.bottom + (b.bottom > 1 ? inset : 0) })).filter(b => b.top - b.bottom > bodySize * 3)
    const figures = trimmed.length || !blocks.length ? await this.cropFigures(page, trimmed.length ? trimmed : [{ top: vp1.height, bottom: 0 }]) : []
    type Item = { y: number; el: () => void }
    const items: Item[] = [
      ...blocks.map(b => ({ y: b.top ?? 0, el: () => el(b.type === 'h' ? 'h3' : 'p', '', sec, b.text) })),
      ...figures.map(f => ({ y: f.top, el: () => { const fig = el('figure', 'octavo-reflow-figure', sec); fig.appendChild(f.img) } })),
    ].sort((a, b) => b.y - a.y)
    for (const it of items) it.el()
    if (!blocks.length && !figures.length) el('div', 'octavo-reflow-empty', sec, 'Blank page')
    this.joinAcrossPages(n)
  }

  /** Render the page once and crop each band that actually contains ink (drawings, photos). */
  private async cropFigures(page: PDFPageProxy, bands: Array<{ top: number; bottom: number }>): Promise<Array<{ top: number; img: HTMLImageElement }>> {
    const scale = Math.min(2, 1400 / page.getViewport({ scale: 1 }).width) * Math.min(window.devicePixelRatio || 1, 2) / 1.5
    const vp = page.getViewport({ scale })
    const canvas = createEl('canvas')
    canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    await page.render({ canvasContext: ctx, viewport: vp }).promise
    const out: Array<{ top: number; img: HTMLImageElement }> = []
    for (const b of bands) {
      const y0 = Math.max(0, Math.floor((vp1h(page) - b.top) * scale)), y1 = Math.min(canvas.height, Math.ceil((vp1h(page) - b.bottom) * scale))
      if (y1 - y0 < 20) continue
      const data = ctx.getImageData(0, y0, canvas.width, y1 - y0).data
      // ink bounding box (pixels clearly darker than paper)
      let minX = canvas.width, maxX = 0, minY = y1 - y0, maxY = 0, ink = 0, mid = 0
      for (let y = 0; y < y1 - y0; y += 2) for (let x = 0; x < canvas.width; x += 2) {
        const i = (y * canvas.width + x) * 4
        const sum = data[i] + data[i + 1] + data[i + 2]
        if (sum < 600) { ink++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y }
        if (sum > 150 && sum < 600) mid++
      }
      if (ink < 40 || maxY - minY < 16) continue
      const pad = 8
      const cx = Math.max(0, minX - pad), cy = y0 + Math.max(0, minY - pad)
      const cw = Math.min(canvas.width - cx, maxX - minX + pad * 2), ch = Math.min(canvas.height - cy, maxY - minY + pad * 2)
      const c2 = createEl('canvas'); c2.width = cw; c2.height = ch
      c2.getContext('2d')!.drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch)
      const img = new Image()
      img.src = c2.toDataURL('image/webp', 0.85)
      img.alt = ''
      // photos have lots of mid-tones; line drawings are mostly paper + ink. Only line art is inverted in dark mode.
      img.className = ink && mid / ink > 0.45 ? 'is-photo' : 'is-lineart'
      img.setCssStyles({ width: `${Math.round((cw / scale) * 1.1)}px` }) // keep the figure's natural size relative to the text
      out.push({ top: b.top - (minY / scale), img })
      c2.width = c2.height = 0
    }
    canvas.width = canvas.height = 0
    return out
  }

  /** Re-join a paragraph cut by the page break between page n-1 and n (and n and n+1). */
  private joinAcrossPages(n: number) {
    for (const [a, b] of [[n - 1, n], [n, n + 1]] as const) {
      const prevSec = this.textView.querySelector(`[data-page="${a}"]`), nextSec = this.textView.querySelector(`[data-page="${b}"]`)
      const last = prevSec?.querySelector(':scope > :last-child')
      const first = nextSec?.querySelector(':scope > .octavo-reflow-pagenum + p') as HTMLElement | null
      if (last?.tagName !== 'P' || !first || first.dataset.joined) continue
      if (!continues(last.textContent ?? '', first.textContent ?? '')) continue
      last.textContent = `${last.textContent} ${first.textContent}`
      first.dataset.joined = '1'
      first.hide()
    }
  }

  private scrollTextTo(n: number) {
    const sec = this.textView.querySelector<HTMLElement>(`[data-page="${n}"]`)
    if (sec) this.textView.scrollTop = sec.offsetTop - 40
  }

  private textScrollTimer = 0
  private onTextScroll() {
    window.clearTimeout(this.textScrollTimer)
    this.textScrollTimer = window.setTimeout(() => {
      const top = this.textView.scrollTop + this.textView.clientHeight * 0.3
      let p = this.page
      const secs = Array.from(this.textView.querySelectorAll<HTMLElement>('.octavo-reflow-page'))
      for (const sec of secs) {
        if (sec.offsetTop <= top) p = Number(sec.dataset.page); else break
      }
      // scrolled to the end: a short last page never reaches the 30% line, but it is the page being read
      const v = this.textView
      if (secs.length && v.scrollTop + v.clientHeight >= v.scrollHeight - 2) p = Number(secs.at(-1)!.dataset.page)
      if (p !== this.page) {
        this.page = p
        this.updateFooter()
        window.clearTimeout(this.saveTimer)
        this.saveTimer = window.setTimeout(() => void this.savePosition(), 2000)
      }
    }, 80)
  }

  // a one-page PDF is finished once open (see savePosition), so it reads as 100%, not 0%
  private fraction() { return !this.doc ? 0 : this.doc.numPages <= 1 ? 1 : (this.page - 1) / (this.doc.numPages - 1) }

  /** Tap on the footer: chapter → time left → page and percent. The page grid is the button next to the slider. */
  private cycleFooter() {
    const order = ['chapter', 'time', 'book'] as const
    const s = this.plugin.settings
    const i = order.indexOf(s.footer as typeof order[number])
    s.footer = order[(i + 1) % order.length]
    void this.plugin.saveSettings()
    this.updateFooter()
  }

  private updateFooter() {
    if (!this.doc) return
    this.activity()
    const total = this.doc.numPages
    const pct = Math.round(this.fraction() * 100)
    this.chrome.progressBar.setCssProps({ '--octavo-progress': `${this.fraction() * 100}%` })
    const ch = this.chapterOf(this.page)
    const left = ch ? ch.end - this.page : 0
    const s = this.plugin.settings
    let text = `${footerPage(this.labels, this.page, total)} · ${pct}%`
    if (s.footer === 'chapter' && ch) text = `${left === 0 ? 'Last page in chapter' : `${left} page${left === 1 ? '' : 's'} left in chapter`} · ${pct}%`
    if (s.footer === 'time') {
      const perPage = this.plugin.pace.estimate(1800)
      text = `${ch ? `${Math.max(1, Math.round((left + 1) * perPage / 60))} min left in chapter · ` : ''}${Math.round((total - this.page) * perPage / 3600 * 10) / 10} h left`
    }
    // Simple mode keeps the footer to the percentage (design v7, screen 7)
    if (s.simple.on) text = `${pct}%`
    this.chrome.footerText.setText(text)
    this.scrub.max = String(total)
    if (!this.scrub.parentElement?.parentElement?.hasClass('is-dragging')) this.scrub.value = String(this.page)
    this.chrome.title.setText(ch ? `${this.title} — ${ch.title}` : this.title)
    const bms: unknown = this.note ? this.plugin.library.getProps(this.note).bookmarks : null
    this.chrome.setBookmarked(Array.isArray(bms) && bms.includes(this.page))
  }

  private async savePosition() {
    if (!this.note || !this.doc) return
    const props = this.plugin.library.getProps(this.note)
    const progress = Math.round(this.fraction() * 1000) / 1000
    if (props.page === this.page && props.progress === progress) return
    const patch: Record<string, unknown> = { page: this.page, progress, 'last-read': moment().format('YYYY-MM-DDTHH:mm'), ...(props.started ? {} : { started: moment().format('YYYY-MM-DD') }) }
    // in a two-page spread (1, 2|3, 4|5 …) the current page is the left one: the last spread shows the last page too
    const n = this.doc.numPages
    const lastShown = this.root.hasClass('is-spread') && !this.root.hasClass('is-textview') && this.page % 2 === 0 ? Math.min(this.page + 1, n) : this.page
    // the end marks it finished; a "Want to read" book (Up next) becomes Reading once reading moves, as EPUBs do
    const next = statusOnProgress(props.status, lastShown === n)
    if (next) patch.status = next
    if (next === 'finished') { patch.finished = moment().format('YYYY-MM-DD'); patch.progress = 1 }
    await this.plugin.library.setProps(this.note, patch)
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
    const to = this.fraction()
    await this.plugin.library.logSession({ book: this.file, note: this.note, title: this.title, minutes, from: this.session.from, to, highlights: this.session.highlights, day })
    if (goOn && this.ready) { this.session = { from: to, highlights: 0 }; this.clock.start() }
    await this.plugin.saveSettings()
  }

  private offerBack(page: number) {
    this.chrome.showBack(`Back to page ${page}`, () => this.goToPage(page))
    // a newer jump gets its full 15 seconds
    window.clearTimeout(this.backTimer)
    this.backTimer = window.setTimeout(() => this.chrome.hideBack(), 15000)
  }
  private backTimer = 0

  private async loadOutline() {
    this.outline = []
    const doc = this.doc!
    const raw = await doc.getOutline().catch(() => null)
    const walk = async (items: OutlineNode[], depth: number) => {
      for (const it of items ?? []) {
        let page = 0
        try {
          const dest: unknown[] | null = typeof it.dest === 'string' ? await doc.getDestination(it.dest) : it.dest
          if (dest?.[0]) page = (await doc.getPageIndex(dest[0] as Parameters<PDFDocumentProxy['getPageIndex']>[0])) + 1
        } catch { /* unresolved */ }
        if (page) this.outline.push({ title: String(it.title ?? '').trim(), page, depth })
        if (it.items?.length && depth < 3) await walk(it.items, depth + 1)
      }
    }
    if (raw) await walk(raw, 0)
  }

  private async saveCover() {
    try {
      const page = await this.doc!.getPage(1)
      const v = page.getViewport({ scale: 360 / page.getViewport({ scale: 1 }).width })
      const c = createEl('canvas'); c.width = v.width; c.height = v.height
      await page.render({ canvasContext: c.getContext('2d')!, viewport: v }).promise
      const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.82))
      const path = await this.plugin.library.saveCover(this.bookId, blob)
      if (path && this.note) await this.plugin.library.setProps(this.note, { cover: `[[${path}]]` })
    } catch { /* no cover */ }
  }

  private onClick(e: MouseEvent) {
    if (Date.now() < this.noTapUntil) return
    if (this.hasSel() || (e.target as Element).closest('.octavo-pdf-hlmark, a, .annotationLayer section')) return
    if (this.popover.visible) { this.popover.hide(); return }
    if (this.panel.isOpen) { this.panel.close(); return }
    if (Platform.isMobile && this.mode === 'pages') {
      // a second tap within 300ms is a double-tap (zoom); single taps wait that long to be sure
      const now = Date.now(), { clientX: x, clientY: y } = e
      if (now - this.lastTap.t < 300 && Math.hypot(x - this.lastTap.x, y - this.lastTap.y) < 40) {
        window.clearTimeout(this.tapTimer)
        this.lastTap.t = 0
        this.zoomToBlock(x, y)
        return
      }
      this.lastTap = { t: now, x, y }
      window.clearTimeout(this.tapTimer)
      this.tapTimer = window.setTimeout(() => this.tapAt(x), 260)
      return
    }
    this.tapAt(e.clientX)
  }

  /** Mobile: outer quarters turn (paged) or scroll a screen (vertical); the centre toggles the chrome. */
  private tapAt(clientX: number) {
    const r = this.root.getBoundingClientRect()
    const fx = (clientX - r.left) / r.width
    if (Platform.isMobile && (fx < 0.25 || fx > 0.75)) {
      const side = fx < 0.25 ? 'left' : 'right'
      if (this.mode === 'pages' && this.layout.scroll === 'paged') return this.turn(turnFor(side, this.layout.dir, this.plugin.settings.leftHanded))
      const dir = turnFor(side, 'ltr', this.plugin.settings.leftHanded)
      ;(this.mode === 'text' ? this.textView : this.container).scrollBy({ top: dir * this.container.clientHeight * 0.9, behavior: 'smooth' })
      return
    }
    this.chrome.toggle()
  }

  private onKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement).closest('input, textarea, select, .octavo-panel, .octavo-peek')) return
    const mod = e.metaKey || e.ctrlKey
    this.activity()
    if (e.key === 'Escape' && this.peek.visible) { this.peek.hide(); return }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.ruler.on && !mod && !e.shiftKey) {
      e.preventDefault()
      const dir = e.key === 'ArrowDown' ? 1 : -1
      if (!this.ruler.step(dir)) this.turn(dir)
      return
    }
    // page turners: up and down turn pages when pages turn one at a time; Bluetooth clickers on phones may send media keys
    const paged = this.mode === 'pages' && this.layout.scroll === 'paged'
    if (!mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key.startsWith('MediaTrack')) && isPageTurnKey(e.key, e.key === 'ArrowDown' || e.key === 'MediaTrackNext' ? 'forward' : 'back', paged, Platform.isMobile)) {
      e.preventDefault(); this.turn(e.key === 'ArrowDown' || e.key === 'MediaTrackNext' ? 1 : -1); return
    }
    if (this.autoRaf && e.key === ' ' && !mod) { e.preventDefault(); this.autoPaused = !this.autoPaused; new Notice(this.autoPaused ? 'Auto-scroll paused — Space resumes' : 'Auto-scroll resumed'); return }
    if (this.autoRaf && e.key === 'Escape' && !this.area.active) { e.preventDefault(); this.stopAutoScroll(); return }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); this.turnSide(e.key === 'ArrowRight' ? 'right' : 'left') }
    else if (e.key === 'PageDown' || e.key === 'PageUp') { e.preventDefault(); this.turn(e.key === 'PageDown' ? 1 : -1) }
    else if ((e.key === '=' || e.key === '+') && mod) { e.preventDefault(); this.zoomBy(1.15) }
    else if (e.key === '-' && mod) { e.preventDefault(); this.zoomBy(1 / 1.15) }
    else if (e.key === '0' && mod) { e.preventDefault(); this.resetZoom() }
    else if (e.key === 'Escape' && this.area.active) { e.preventDefault(); this.area.cancel() }
    else if (e.key === 'Escape') { if (!this.popover.visible && !this.panel.isOpen) this.focusMode.exit(); this.popover.hide(); this.panel.close() }
    else if ((e.key === 'h' || e.key === 'H') && this.hasSel()) { e.preventDefault(); void this.createHighlight(this.plugin.settings.defaultColor, 'highlight') }
    else if ((e.key === 'n' || e.key === 'N') && this.hasSel()) { e.preventDefault(); void this.createHighlight(this.plugin.settings.defaultColor, 'highlight', true) }
    else if ((e.key === 't' || e.key === 'T') && !mod && !Platform.isMobile && this.hasSel()) { e.preventDefault(); void this.createHighlight(this.plugin.settings.defaultColor, 'highlight', false, true) }
  }

  private async toggleBookmark() {
    if (!this.note) return
    let next: number[] = []
    await this.app.fileManager.processFrontMatter(this.note, (fm: { bookmarks?: unknown }) => {
      const cur: number[] = Array.isArray(fm.bookmarks) ? fm.bookmarks.filter((x): x is number => typeof x === 'number') : []
      next = cur.includes(this.page) ? cur.filter(p => p !== this.page) : [...cur, this.page].sort((a, b) => a - b)
      if (next.length) fm.bookmarks = next; else delete fm.bookmarks
    })
    this.chrome.setBookmarked(next.includes(this.page))
  }

  private speakPage() {
    if (!this.doc) return
    const starting = !this.tts?.active
    this.readAloud().toggle()
    const t = this.plugin.settings.tts
    const systemVoice = t.engine !== 'cloud' || !this.plugin.cloud.signedIn
    if (starting && systemVoice && this.file) void maybeCloudPrompt(this.plugin, this.root, 'voice', this.file, this.bookId, { systemVoice })
  }

  /** Sentence-by-sentence read-aloud (reading order, highlight, mini player); see readAloud.ts. */
  private readAloud(): PdfReadAloudUi {
    return this.tts ??= new PdfReadAloudUi(this.plugin, {
      root: this.root,
      pageCount: () => this.doc?.numPages ?? 0,
      pageInput: async n => {
        if (!this.doc) return null
        const page = await this.doc.getPage(n)
        let raw = this.rawCache.get(n)
        if (!raw) { raw = (await page.getTextContent()).items.filter(isText); this.rawCache.set(n, raw) }
        return { items: raw, height: vp1h(page) }
      },
      spans: n => this.pageView(n)?.textLayer?.textLayer?.textDivs,
      goToPage: n => this.goToPage(n),
      currentPage: () => this.page,
      sections: () => this.outline.filter(o => o.depth === 0).map(o => o.page),
      setSpeaking: on => this.chrome.setSpeaking(on),
      bookId: () => this.bookId,
      onSpoken: span => window.setTimeout(() => { const r = span.getBoundingClientRect(); if (r.height) this.ruler.follow(r.top, r.bottom, (r.left + r.right) / 2) }, 450),
    })
  }

  private moreMenu(e: MouseEvent) {
    const m = new Menu()
    m.addItem(i => i.setTitle(this.focusMode.active ? 'Exit focus mode' : 'Focus mode (full screen)').setIcon(this.focusMode.active ? 'minimize' : 'maximize').onClick(() => this.focusMode.toggle()))
    if (canPopout()) m.addItem(i => i.setTitle('Read in new window').setIcon('picture-in-picture-2').onClick(() => this.file && void this.plugin.openInOctavo(this.file, this.app.workspace.openPopoutLeaf({ size: { width: 900, height: 1000 } }))))
    m.addItem(i => i.setTitle(this.mode === 'text' ? 'Page view' : 'Text view (reflow)').setIcon(this.mode === 'text' ? 'file' : 'align-left').onClick(() => { this.plugin.settings.pdfMode = this.mode === 'text' ? 'pages' : 'text'; void this.plugin.saveSettings(); this.applyLook() }))
    m.addItem(i => i.setTitle('Open book note').setIcon('file-text').onClick(() => this.note && besideLeaf(this.app).openFile(this.note)))
    m.addItem(i => i.setTitle('Flip through pages').setIcon('book-open').onClick(() => this.openPeek()))
    m.addItem(i => i.setTitle(this.plugin.proMenuTitle('Story so far', 'ai')).setIcon('history').onClick(() => void this.plugin.recap(this)))
    if (!this.plugin.settings.simple.on) m.addItem(i => i.setTitle('Study this chapter').setIcon('list-checks').onClick(() => void this.plugin.openStudy(this)))
    m.addItem(i => i.setTitle('Simple mode').setIcon('leaf').setChecked(this.plugin.settings.simple.on).onClick(() => void this.plugin.setSimple(!this.plugin.settings.simple.on)))
    if (this.mode === 'pages') m.addItem(i => i.setTitle(this.area.active ? 'Cancel area selection' : 'Select area').setIcon('box-select').onClick(() => this.toggleAreaSelect()))
    m.addItem(i => i.setTitle('Export highlights to note').setIcon('file-output').onClick(() => this.file && void this.plugin.exportHighlights(this.file)))
    m.addItem(i => i.setTitle(this.autoRaf ? 'Stop auto-scroll' : 'Auto-scroll').setIcon('arrow-down-wide-narrow').onClick(() => this.toggleAutoScroll()))
    m.addItem(i => i.setTitle('Zoom in').setIcon('zoom-in').onClick(() => this.zoomBy(1.2)))
    m.addItem(i => i.setTitle('Zoom out').setIcon('zoom-out').onClick(() => this.zoomBy(1 / 1.2)))
    m.addItem(i => i.setTitle('Fit (reset zoom)').setIcon('maximize-2').onClick(() => this.resetZoom()))
    m.addItem(i => i.setTitle('Go to page…').setIcon('hash').onClick(async () => {
      const v = await new TextPromptModal(this.app, 'Go to page', pageLabel(this.labels, this.page), this.labels ? `A printed page number (e.g. ${pageLabel(this.labels, Math.min(this.doc?.numPages ?? 1, 12))}) or 1–${this.doc?.numPages}` : `1–${this.doc?.numPages}`).result()
      const n = v ? resolvePageInput(this.labels, v, this.doc?.numPages ?? 0) : null
      if (n) { const from = this.page; this.goToPage(n); this.offerBack(from) }
    }))
    if (this.pageView(this.page)?.div?.hasClass('is-scanned')) m.addItem(i => i.setTitle(this.plugin.proMenuTitle('Make searchable (OCR)', 'ocr')).setIcon('scan-text').onClick(() => this.file && void this.plugin.makeSearchable(this.file)))
    m.addItem(i => i.setTitle('Open in Obsidian’s PDF viewer').setIcon('file').onClick(() => this.leaf.setViewState({ type: 'pdf', state: { file: this.file?.path } })))
    m.showAtMouseEvent(e)
  }

  private renderPanel(tab: PanelTab, body: HTMLElement) {
    if (tab === 'appearance') return renderAppearance(body, forBook(this.plugin.settings, this.bookId), this.containerEl.doc.body.hasClass('theme-dark'), () => { this.applyLook(); void this.plugin.saveSettings() },
      { pdf: true, pdfLayout: { get: () => this.layout, set: p => this.setLayout(p) }, bookId: this.bookId })
    if (tab === 'toc') {
      if (!this.outline.length) el('div', 'octavo-empty', body, 'This PDF has no outline.')
      const cur = this.chapterOf(this.page)
      for (const o of this.outline) {
        const row = el('div', `octavo-toc-item depth-${Math.min(o.depth, 3)}`, body)
        el('span', '', row, o.title)
        el('span', 'octavo-toc-page', row, String(o.page))
        if (cur && o.page === cur.start && o.depth === 0) row.addClass('is-active')
        row.onclick = () => { const from = this.page; this.goToPage(o.page); this.panel.close(); this.offerBack(from) }
      }
      return
    }
    if (tab === 'highlights') {
      const all = [...this.highlights.values()].sort((a, b) => (a.anchor.pdf?.page ?? 0) - (b.anchor.pdf?.page ?? 0))
      if (!all.length) el('div', 'octavo-empty', body, 'Select text to highlight. Highlights are saved to the book note.')
      const bar = el('div', 'octavo-hl-filter', body)
      const listEl = el('div', 'octavo-hl-list', body)
      const draw = () => {
        listEl.empty()
        const list = filterByTags(all, this.tagFilter)
        if (all.length && !list.length) el('div', 'octavo-empty', listEl, 'No matches')
        for (const g of chapterGroups(list)) {
          // grouped by chapter (design v7, screen 7); a header folds its group
          const head = el('button', 'octavo-hl-group is-open', listEl)
          setIcon(el('span', 'octavo-hl-group-chev', head), 'chevron-right')
          el('span', '', head, g.chapter)
          el('span', 'octavo-hl-group-n', head, `· ${g.items.length} highlight${g.items.length === 1 ? '' : 's'}`)
          const box = el('div', 'octavo-hl-groupbox', listEl)
          head.onclick = () => { const open = !head.hasClass('is-open'); head.toggleClass('is-open', open); box.toggle(open) }
        for (const h of g.items) {
          const card = el('div', `octavo-hl-card octavo-hl-${h.color}`, box)
          if (h.label) el('div', 'octavo-hl-label', card, h.label)
          el('div', 'octavo-hl-quote', card, h.anchor.quote.exact)
          if (h.note) el('div', 'octavo-hl-note', card, h.note)
          cardTags(card, h.tags)
          card.onclick = () => { const sel = h.anchor.pdf; if (sel) { this.goToPage(sel.page); this.whenTextLayer(sel.page, () => this.flashSelection(sel)) } }
        }
        }
      }
      tagFilterChips(bar, all, this.tagFilter, draw)
      if (!bar.childElementCount) bar.remove()
      draw()
      return
    }
    if (tab === 'search') return this.renderSearch(body)
    if (tab === 'map') return this.renderThumbs(body)
  }

  private renderSearch(body: HTMLElement) {
    const input = el('input', 'octavo-search-input', body)
    input.type = 'search'; input.placeholder = 'Search this PDF'
    const opts = el('div', 'octavo-hl-chips octavo-search-opts', body)
    const chip = (label: string, key: keyof typeof this.searchOpts) => {
      const b = el('button', `octavo-chip${this.searchOpts[key] ? ' is-active' : ''}`, opts, label)
      b.setAttribute('aria-pressed', String(this.searchOpts[key]))
      b.onclick = () => { this.searchOpts[key] = !this.searchOpts[key]; b.toggleClass('is-active', this.searchOpts[key]); b.setAttribute('aria-pressed', String(this.searchOpts[key])); if (input.value.trim()) void run() }
    }
    chip('Whole words', 'whole')
    chip('Match case', 'matchCase')
    if (this.chapterOf(this.page)) chip('This chapter', 'chapter')
    const status = el('div', 'octavo-search-status', body)
    const list = el('div', 'octavo-search-results', body)
    let token = 0
    const run = async () => {
      const o = this.searchOpts
      const raw = input.value.trim(), my = ++token
      const q = o.matchCase ? raw : raw.toLowerCase()
      list.empty()
      if (!q) return
      const ch = o.chapter ? this.chapterOf(this.page) : null
      const [from, to] = ch ? [ch.start, ch.end] : [1, this.doc!.numPages]
      let n = 0
      for (let p = from; p <= to && my === token; p++) {
        const { text } = this.pageString(await this.pageItems(p))
        const low = o.matchCase ? text : text.toLowerCase()
        for (let i = low.indexOf(q); i >= 0 && n < 500; i = low.indexOf(q, i + q.length)) {
          if (o.whole && !wholeWordAt(low, i, q.length)) continue
          n++
          const row = el('div', 'octavo-search-hit', list)
          el('span', 'octavo-toc-page', row, `p. ${p}`)
          el('span', '', row, text.slice(Math.max(0, i - 40), i))
          el('mark', '', row, text.slice(i, i + q.length))
          el('span', '', row, text.slice(i + q.length, i + q.length + 40))
          const quote = { exact: text.slice(i, i + q.length), prefix: text.slice(Math.max(0, i - 32), i), suffix: text.slice(i + q.length, i + q.length + 32) }
          row.onclick = () => {
            this.goToPage(p)
            this.whenTextLayer(p, () => { const sel = this.anchorQuote(p, { id: '', color: 'yellow', style: 'highlight', created: '', lines: [0, 0], anchor: { quote } }); if (sel) this.flashSelection(sel) })
          }
        }
        if (p % 10 === 0) status.setText(`Searching… page ${p} of ${to}`)
      }
      if (my === token) status.setText(n ? `${n} result${n === 1 ? '' : 's'}${ch ? ` in ${ch.title}` : ''}` : 'No results')
    }
    input.addEventListener('keydown', e => { if (e.key === 'Enter') void run() })
    window.setTimeout(() => input.focus())
  }

  /** Page Flip-style thumbnail grid; current page highlighted. */
  private renderThumbs(body: HTMLElement) {
    const grid = el('div', 'octavo-thumbs', body)
    const io = new IntersectionObserver(detach(async (entries: IntersectionObserverEntry[]) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        const c = e.target as HTMLCanvasElement
        io.unobserve(c)
        const page = await this.doc!.getPage(Number(c.dataset.page))
        const v = page.getViewport({ scale: 140 / page.getViewport({ scale: 1 }).width })
        c.width = v.width; c.height = v.height
        await page.render({ canvasContext: c.getContext('2d')!, viewport: v }).promise
      }
    }), { root: this.panel.body })
    for (let p = 1; p <= this.doc!.numPages; p++) {
      const cell = el('div', `octavo-thumb${p === this.page ? ' is-current' : ''}`, grid)
      const c = el('canvas', '', cell)
      c.dataset.page = String(p)
      el('div', 'octavo-thumb-n', cell, String(p))
      cell.onclick = () => { const from = this.page; this.goToPage(p); this.panel.close(); if (from !== p) this.offerBack(from) }
      io.observe(c)
      if (p === this.page) window.setTimeout(() => cell.scrollIntoView({ block: 'center' }))
    }
    this.register(() => io.disconnect())
  }
}
