import { MarkdownView, TFile, normalizePath, type App } from 'obsidian'
import type OctavoPlugin from '../main'
import { cardsPath } from '../ai/hosted'
import { cardFragments, hasCard } from './cards'

/** Highlights longer than this get "Show more" (the three-line shortening itself is CSS: styles.css). */
export const LONG_HIGHLIGHT = 280
const CALLOUT = '.callout[data-callout^="octavo-"]:not([data-callout="octavo-think"])'

/**
 * Calmer book notes (design v7, screen 7). Long highlights show three lines (pure CSS, so it works in Reading view and
 * Live Preview); this adds "Show more" to them and a small "card" mark to highlights a Blank word card was made from.
 * A document observer, not a post-processor: post-processors run in Reading view only.
 */
export class CalmNotes {
  private stop = new Map<Document, () => void>()
  private timers = new Map<Document, number>()
  /** Card texts per cards file, kept until the file changes. */
  private cards = new Map<string, { mtime: number; frags: string[] }>()

  constructor(private plugin: OctavoPlugin) {}
  private get app(): App { return this.plugin.app }

  register() {
    const { plugin } = this
    this.observe(activeDocument)
    plugin.registerEvent(this.app.workspace.on('window-open', (_w, win) => this.observe(win.document)))
    plugin.registerEvent(this.app.workspace.on('window-close', (_w, win) => this.stop.get(win.document)?.()))
    plugin.registerEvent(this.app.vault.on('modify', f => { if (f.path.endsWith(' cards.md')) { this.cards.delete(f.path); this.rescanAll() } }))
    plugin.register(() => { for (const s of [...this.stop.values()]) s() })
  }

  rescanAll() { for (const d of this.stop.keys()) this.schedule(d) }

  private observe(doc: Document) {
    if (this.stop.has(doc)) return
    const mo = new MutationObserver(muts => {
      if (muts.some(m => Array.from(m.addedNodes).some(n => n.nodeType === 1 && ((n as HTMLElement).matches?.(CALLOUT) || !!(n as HTMLElement).querySelector?.(CALLOUT))))) this.schedule(doc)
    })
    mo.observe(doc.body, { childList: true, subtree: true })
    this.stop.set(doc, () => { mo.disconnect(); this.stop.delete(doc); window.clearTimeout(this.timers.get(doc)) })
    this.schedule(doc)
  }

  private schedule(doc: Document) {
    if (this.timers.get(doc)) return
    this.timers.set(doc, window.setTimeout(() => { this.timers.set(doc, 0); void this.scan(doc) }, 120))
  }

  private async scan(doc: Document) {
    const clamp = this.plugin.settings.notes.clampLong
    for (const c of Array.from(doc.querySelectorAll<HTMLElement>(CALLOUT))) {
      const quote = c.querySelector<HTMLElement>('.callout-content > p')
      if (!quote) continue
      const text = quote.textContent ?? ''
      // Show more: long highlights only, once per rendered callout
      if (clamp && text.length > LONG_HIGHLIGHT && !c.querySelector('.octavo-showmore')) {
        const b = doc.createElement('button')
        b.className = 'octavo-showmore'
        b.textContent = c.hasClass('is-open') ? 'Show less' : 'Show more'
        b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); c.toggleClass('is-open', !c.hasClass('is-open')); b.textContent = c.hasClass('is-open') ? 'Show less' : 'Show more' })
        quote.insertAdjacentElement('afterend', b)
      }
      // the card mark: a Blank word card was made from this highlight
      if (!c.querySelector('.octavo-card-tag')) {
        const frags = await this.fragmentsFor(c)
        if (frags.length && hasCard(text, frags)) {
          const tag = doc.createElement('span')
          tag.className = 'octavo-card-tag'
          // the word "card" comes from CSS (styles.css), as the design shows it
          tag.setAttribute('aria-label', 'Has a card')
          c.querySelector('.callout-title-inner')?.appendChild(tag)
        }
      }
    }
  }

  /** The cards of the book whose note this callout is in (its title gives the cards file). */
  private async fragmentsFor(el: HTMLElement): Promise<string[]> {
    let file: TFile | null = null
    this.app.workspace.iterateAllLeaves(l => { if (!file && l.view instanceof MarkdownView && l.view.containerEl.contains(el)) file = l.view.file })
    const note = file as TFile | null
    if (!note) return []
    const fm = this.app.metadataCache.getFileCache(note)?.frontmatter
    const title: unknown = fm?.title
    if (!fm?.['octavo-id']) return []
    const path = normalizePath(cardsPath(this.plugin.settings.booksFolder, typeof title === 'string' ? title : note.basename))
    const f = this.app.vault.getAbstractFileByPath(path)
    if (!(f instanceof TFile)) return []
    const cached = this.cards.get(path)
    if (cached && cached.mtime === f.stat.mtime) return cached.frags
    const frags = cardFragments(await this.app.vault.cachedRead(f))
    this.cards.set(path, { mtime: f.stat.mtime, frags })
    return frags
  }
}
