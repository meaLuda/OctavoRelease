import { App, FuzzySuggestModal, Modal, Setting, TFolder, type FuzzyMatch } from 'obsidian'

/** Rate a book 1 to 5 (frontmatter `rating`), or clear the rating. Resolves to the rating, 0 to clear, or null. */
export class RateModal extends Modal {
  private done: (v: number | null) => void = () => {}
  private picked: number | null = null
  constructor(app: App, private title: string, private current: number) { super(app) }

  result(): Promise<number | null> {
    return new Promise(res => { this.done = res; this.open() })
  }

  onOpen() {
    this.setTitle(`Rate “${this.title}”`)
    const row = this.contentEl.createDiv({ cls: 'octavo-rate', attr: { role: 'radiogroup', 'aria-label': 'Rating' } })
    const stars: HTMLButtonElement[] = []
    const paint = (n: number) => stars.forEach((s, i) => { s.setText(i < n ? '★' : '☆'); s.toggleClass('is-on', i < n) })
    for (let n = 1; n <= 5; n++) {
      const b = row.createEl('button', { cls: 'octavo-rate-star', attr: { role: 'radio', 'aria-checked': String(n === this.current), 'aria-label': `${n} star${n === 1 ? '' : 's'}` } })
      stars.push(b)
      b.onmouseenter = () => paint(n)
      b.onclick = () => { this.picked = n; this.close() }
    }
    row.onmouseleave = () => paint(this.current)
    paint(this.current)
    if (this.current) new Setting(this.contentEl).addButton(b => b.setButtonText('Clear rating').onClick(() => { this.picked = 0; this.close() }))
  }

  onClose() { this.contentEl.empty(); this.done(this.picked) }
}

/** "Move to folder…": pick any folder of the vault with Obsidian's fuzzy search. */
export class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
  private done: (f: TFolder | null) => void = () => {}
  private chosen: TFolder | null = null
  constructor(app: App, private current?: string) {
    super(app)
    this.setPlaceholder(current ? `Move from ${current || '/'} to…` : 'Move to folder…')
  }

  result(): Promise<TFolder | null> {
    return new Promise(res => { this.done = res; this.open() })
  }

  getItems(): TFolder[] {
    return this.app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder && f.path !== this.current)
      .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
  }

  getItemText(f: TFolder): string { return f.isRoot() ? '/' : f.path }

  renderSuggestion(m: FuzzyMatch<TFolder>, el: HTMLElement) { super.renderSuggestion(m, el) }

  onChooseItem(f: TFolder) { this.chosen = f }

  onClose() {
    super.onClose()
    // onChooseItem runs after close in some Obsidian versions: wait a tick before answering
    window.setTimeout(() => this.done(this.chosen), 0)
  }
}
