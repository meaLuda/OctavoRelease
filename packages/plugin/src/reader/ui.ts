import { setIcon, Platform, Menu } from 'obsidian'
import { HIGHLIGHT_COLORS, type HighlightColor } from '@octavo/shared'
import { collectTags } from './tags'
import { ACTIONS, actionById, splitActions, type ActionId } from './actions'

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, parent?: HTMLElement, text?: string) => {
  const e = createEl(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  parent?.appendChild(e)
  return e
}

export const iconButton = (parent: HTMLElement, icon: string, label: string, onClick: (e: MouseEvent) => void, cls = '') => {
  const b = el('button', `octavo-icon-btn clickable-icon ${cls}`.trim(), parent)
  b.setAttribute('aria-label', label)
  b.setAttribute('data-tooltip-position', 'bottom')
  setIcon(b, icon)
  b.addEventListener('click', e => { e.stopPropagation(); onClick(e) })
  return b
}

export interface ChromeActions {
  toc(): void
  search(): void
  highlights(): void
  bookmark(): void
  appearance(): void
  speak(): void
  more(e: MouseEvent): void
  prev(): void
  next(): void
  footerTap(): void
  /** Simple mode (design v7, screen 7): the header switch, on desktop. */
  simple?: { on(): boolean; toggle(): void }
}

/**
 * Reader chrome: top bar + footer + edge arrows. Fades out `autoHideMs`
 * after it appears; comes back on a centre tap (touch) or when the pointer
 * reaches the top edge (desktop). Controls are opaque (no glass over text).
 */
export class ReaderChrome {
  readonly top: HTMLElement
  readonly title: HTMLElement
  readonly footer: HTMLElement
  readonly footerText: HTMLElement
  readonly progressBar: HTMLElement
  readonly bookmarkBtn: HTMLButtonElement
  readonly speakBtn: HTMLButtonElement
  readonly backChip: HTMLElement
  private timer = 0
  private visible = true
  private pinned = false

  constructor(private root: HTMLElement, actions: ChromeActions, private autoHideMs: () => number, private onVisible: (visible: boolean) => void = () => {}) {
    this.top = el('div', 'octavo-topbar', root)
    const left = el('div', 'octavo-topbar-group', this.top)
    // octavo-hide-simple: what Simple mode hides from the header (appearance, contents and search)
    iconButton(left, 'list', 'Contents', () => actions.toc(), 'octavo-hide-simple')
    iconButton(left, 'highlighter', 'Highlights & notes', () => actions.highlights(), 'octavo-hide-simple')
    this.title = el('div', 'octavo-title', this.top)
    const right = el('div', 'octavo-topbar-group', this.top)
    if (actions.simple && !Platform.isPhone) {
      const sw = el('label', 'octavo-simple-switch', right)
      const cb = el('input', '', sw)
      cb.type = 'checkbox'
      cb.checked = actions.simple.on()
      cb.setAttribute('aria-label', 'Simple mode')
      el('span', '', sw, 'Simple mode')
      cb.addEventListener('click', e => e.stopPropagation())
      cb.addEventListener('change', () => actions.simple!.toggle())
    }
    iconButton(right, 'search', 'Search in book', () => actions.search(), 'octavo-hide-simple')
    this.speakBtn = iconButton(right, 'audio-lines', 'Read aloud', () => actions.speak())
    iconButton(right, 'type', 'Themes & settings', () => actions.appearance(), 'octavo-hide-simple')
    this.bookmarkBtn = iconButton(right, 'bookmark', 'Bookmark this page', () => actions.bookmark())
    iconButton(right, 'more-horizontal', 'More', e => actions.more(e))

    this.footer = el('div', 'octavo-footer', root)
    this.progressBar = el('div', 'octavo-progress', this.footer)
    this.footerText = el('div', 'octavo-footer-text', this.footer)
    this.footerText.setAttribute('aria-live', 'polite')
    this.footerText.addEventListener('click', e => { e.stopPropagation(); actions.footerTap() })

    if (!Platform.isMobile) {
      const prev = iconButton(root, 'chevron-left', 'Previous page', () => actions.prev(), 'octavo-edge octavo-edge-left')
      const next = iconButton(root, 'chevron-right', 'Next page', () => actions.next(), 'octavo-edge octavo-edge-right')
      void prev; void next
      root.addEventListener('mousemove', e => this.pointerAt(e.clientX, e.clientY))
      root.addEventListener('mouseleave', () => root.removeClasses(['octavo-edge-left-hot', 'octavo-edge-right-hot']))
    }
    this.backChip = el('button', 'octavo-back-chip', root)
    this.backChip.hide()
    for (const bar of [this.top, this.footer]) {
      bar.addEventListener('pointerenter', () => { this.pinned = true; this.show() })
      bar.addEventListener('pointerleave', () => { this.pinned = false; this.scheduleHide() })
    }
    this.show()
  }

  /** Desktop: the pointer near the top brings the bar back; near a side lights that page arrow. Takes
   *  window coordinates, so views can forward moves from inside a book's iframe (which the root never sees). */
  pointerAt(clientX: number, clientY: number): void {
    if (Platform.isMobile) return
    const r = this.root.getBoundingClientRect()
    const y = clientY - r.top, x = clientX - r.left
    this.root.toggleClass('octavo-edge-left-hot', x < 64)
    this.root.toggleClass('octavo-edge-right-hot', x > r.width - 64)
    if (y < 56) this.show()
  }

  show(): void {
    this.visible = true
    this.root.removeClass('octavo-chrome-hidden')
    this.onVisible(true)
    this.scheduleHide()
  }
  hide(): void {
    if (this.pinned || this.root.hasClass('octavo-panel-open')) return
    this.visible = false
    this.root.addClass('octavo-chrome-hidden')
    this.onVisible(false)
  }
  toggle(): void { this.visible ? this.hide() : this.show() }
  scheduleHide(): void {
    window.clearTimeout(this.timer)
    const ms = this.autoHideMs()
    if (ms > 0) this.timer = window.setTimeout(() => this.hide(), ms)
  }
  setBookmarked(on: boolean): void {
    this.bookmarkBtn.toggleClass('is-active', on)
    this.bookmarkBtn.setAttribute('aria-pressed', String(on))
  }
  setSpeaking(on: boolean): void {
    this.speakBtn.toggleClass('is-active', on)
    setIcon(this.speakBtn, on ? 'pause' : 'audio-lines')
  }
  showBack(label: string, onClick: () => void): void {
    this.backChip.empty()
    setIcon(el('span', 'octavo-back-icon', this.backChip), 'undo-2')
    el('span', '', this.backChip, label)
    this.backChip.onclick = e => { e.stopPropagation(); this.backChip.hide(); onClick() }
    this.backChip.show()
  }
  hideBack(): void { this.backChip.hide() }
  destroy(): void { window.clearTimeout(this.timer) }
}

export interface PopoverActions {
  color: (c: HighlightColor) => void
  underline: () => void
  note: () => void
  /** Add or edit tags (creates the highlight first when used on a fresh selection). */
  tags?: () => void
  copyLink: () => void
  /** "Copy as…" submenu: copy templates and citation. */
  copyAs?: (e: MouseEvent) => void
  define: () => void
  ask: () => void
  /** Summarise the selection with AI (fresh selections only). */
  summarise?: () => void
  speak: () => void
  /** Translate the text with AI. */
  translate?: () => void
  /** Turn the passage into a shareable image. */
  card?: () => void
  remove?: () => void
  openInNote?: () => void
  /** Think with: questions on the passage (written into the note, or asked one at a time with AI). */
  think?: () => void
  /** Blank word: a fill-in-the-blank card from a word of the highlight. */
  blank?: () => void
  /** Permanent note: the idea in the reader's own words, as its own note linked back here. */
  permanent?: () => void
}

export interface PopoverOptions {
  /** Simple mode: four chosen actions and More. */
  simple?: { on: boolean; four: readonly string[] }
  /** Adds a badge (the Pro badge) to an action's button or menu item, when it applies. */
  decorate?: (id: ActionId, target: HTMLElement | null) => string | null
  /** Simple mode's "Choose the four…", at the end of More. */
  chooseFour?: () => void
}

/** Selection / highlight popover: five colours + underline + Note + Tags + Copy link + Define + Ask. */
export class SelectionPopover {
  readonly el: HTMLElement
  /** `options`: Simple mode and the Pro badge, read on every show so a settings change applies at once. */
  constructor(private root: HTMLElement, private options: () => PopoverOptions = () => ({})) {
    this.el = el('div', 'octavo-popover', root)
    this.el.hide()
    this.el.addEventListener('pointerdown', e => e.stopPropagation())
  }
  show(rect: DOMRect, actions: PopoverActions, current?: { color: HighlightColor; underline: boolean }, opts: PopoverOptions = this.options()): void {
    const p = this.el
    p.empty()
    const row = el('div', 'octavo-popover-colors', p)
    for (const c of HIGHLIGHT_COLORS) {
      const b = el('button', `octavo-swatch octavo-swatch-${c}`, row)
      b.setAttribute('aria-label', `Highlight ${c}`)
      if (current?.color === c && !current.underline) b.addClass('is-active')
      b.addEventListener('click', e => { e.stopPropagation(); actions.color(c) })
    }
    const u = iconButton(row, 'underline', 'Underline', () => actions.underline())
    if (current?.underline) u.addClass('is-active')
    const tools = el('div', 'octavo-popover-tools', p)
    const tool = (icon: string, label: string, fn: (e: MouseEvent) => void, id?: ActionId) => {
      const b = el('button', 'octavo-tool', tools)
      setIcon(el('span', '', b), icon)
      el('span', 'octavo-tool-label', b, label)
      if (id) opts.decorate?.(id, b)
      b.addEventListener('click', e => { e.stopPropagation(); fn(e) })
    }
    const fns = actions as unknown as Partial<Record<ActionId, (e: MouseEvent) => void>>
    const available = ACTIONS.filter(a => typeof fns[a.id] === 'function').map(a => a.id)
    const { main, more } = splitActions(available, opts.simple ?? { on: false, four: [] })
    for (const id of main) { const a = actionById(id)!; tool(a.icon, a.label, e => fns[id]!(e), id) }
    if (more.length) tool('more-horizontal', 'More', e => {
      const menu = new Menu()
      for (const id of more) {
        const a = actionById(id)!
        const badge = opts.decorate?.(id, null)
        menu.addItem(i => i.setTitle(badge ? `${a.label} · ${badge}` : a.label).setIcon(a.icon).onClick(ev => fns[id]!(ev as MouseEvent)))
      }
      if (opts.chooseFour) { menu.addSeparator(); menu.addItem(i => i.setTitle('Choose the four…').setIcon('sliders-horizontal').onClick(() => { this.hide(); opts.chooseFour!() })) }
      menu.showAtMouseEvent(e)
    })
    p.show()
    // position above the selection, flip below if no room; clamp horizontally
    const r = this.root.getBoundingClientRect()
    const pw = p.offsetWidth, ph = p.offsetHeight
    let x = rect.left + rect.width / 2 - r.left - pw / 2
    x = Math.max(8, Math.min(x, r.width - pw - 8))
    let y = rect.top - r.top - ph - 10
    if (y < 8) y = rect.bottom - r.top + 10
    p.setCssStyles({ left: `${x}px`, top: `${Math.min(y, r.height - ph - 8)}px` })
  }
  hide(): void { this.el.hide() }
  get visible(): boolean { return this.el.isShown() }
}

export type PanelTab = 'toc' | 'highlights' | 'search' | 'map' | 'appearance'

/** Right-hand drawer hosting Contents / Highlights / Search / Book map / Appearance. */
export class SidePanel {
  readonly el: HTMLElement
  readonly body: HTMLElement
  private header: HTMLElement
  tab: PanelTab | null = null
  constructor(private root: HTMLElement, private render: (tab: PanelTab, body: HTMLElement) => void) {
    this.el = el('div', 'octavo-panel', root)
    this.el.setAttribute('role', 'dialog')
    this.header = el('div', 'octavo-panel-header', this.el)
    this.body = el('div', 'octavo-panel-body', this.el)
    this.el.addEventListener('pointerdown', e => e.stopPropagation())
    this.el.addEventListener('click', e => e.stopPropagation())
    this.el.hide()
  }
  open(tab: PanelTab): void {
    if (this.tab === tab && this.el.isShown()) return this.close()
    this.tab = tab
    this.header.empty()
    const tabs: Array<[PanelTab, string, string]> = [
      ['toc', 'list', 'Contents'], ['highlights', 'highlighter', 'Highlights'],
      ['search', 'search', 'Search'], ['map', 'map', 'Book map'], ['appearance', 'type', 'Appearance'],
    ]
    for (const [t, icon, label] of tabs) {
      const b = iconButton(this.header, icon, label, () => this.open(t))
      if (t === tab) b.addClass('is-active')
    }
    el('div', 'octavo-panel-spacer', this.header)
    iconButton(this.header, 'x', 'Close', () => this.close())
    this.body.empty()
    this.render(tab, this.body)
    this.el.show()
    this.root.addClass('octavo-panel-open')
  }
  refresh(): void { if (this.tab && this.el.isShown()) { this.body.empty(); this.render(this.tab, this.body) } }
  close(): void {
    this.el.hide()
    this.tab = null
    this.root.removeClass('octavo-panel-open')
  }
  get isOpen(): boolean { return this.el.isShown() }
}

/**
 * Tag filter chips for a highlights sidebar. `selected` holds lower-case tags and is kept across redraws;
 * renders nothing when no highlight has tags.
 */
export function tagFilterChips(parent: HTMLElement, items: Iterable<{ tags?: string[] }>, selected: Set<string>, onChange: () => void): void {
  const tags = collectTags(items)
  for (const s of [...selected]) if (!tags.some(t => t.tag.toLowerCase() === s)) selected.delete(s)
  if (!tags.length) return
  const row = parent.createDiv({ cls: 'octavo-hl-chips octavo-hl-tags', attr: { role: 'group', 'aria-label': 'Filter by tag' } })
  for (const { tag, count } of tags) {
    const low = tag.toLowerCase()
    const b = row.createEl('button', { cls: 'octavo-chip', text: `#${tag}`, attr: { 'aria-label': `Only #${tag} (${count})` } })
    const sync = () => { b.toggleClass('is-active', selected.has(low)); b.setAttribute('aria-pressed', String(selected.has(low))) }
    sync()
    b.addEventListener('click', e => {
      e.stopPropagation()
      if (selected.has(low)) selected.delete(low); else selected.add(low)
      sync()
      onChange()
    })
  }
}

/** The tags of a highlight, shown on its sidebar card. */
export function cardTags(card: HTMLElement, tags: string[] | undefined): void {
  if (!tags?.length) return
  card.createDiv({ cls: 'octavo-hl-tagline', text: tags.map(t => `#${t}`).join(' ') })
}
