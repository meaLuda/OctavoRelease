import { App, Modal, Notice, Platform, Setting, TFile, moment, normalizePath, setIcon } from 'obsidian'
import { addThink, insertAttachment, permanentLinkLine, type Highlight } from '@octavo/shared'
import type OctavoPlugin from '../main'
import { METHODS, methodById, thinkBlock, thinkTitle, type ThinkMethod } from './think'
import { cardCounts, clozeParagraph } from './cards'
import { permanentNote, permanentPath, permanentTitle } from './permanent'
import { cardsPath } from '../ai/hosted'
import { aiRoute, unlocks, upgradeCard } from '../cloud/pro'
import { ACTIONS } from './actions'
import { meterEl, proBadge } from '../cloud/proUi'

/** What a reading tool needs from the reader it was opened in. */
export interface ToolHost { book: TFile; note: TFile; title: string }

const sheet = (m: Modal) => { if (Platform.isPhone) m.modalEl.addClass('octavo-sheet') }

/** Adds a method's questions under the highlight, unless they are there already (then the reader's answers stay). */
async function addThinkNotice(app: App, note: TFile, m: ThinkMethod, highlightId: string) {
  let added = false
  await app.vault.process(note, md => { const r = addThink(md, thinkBlock(m, highlightId)); added = r.added; return r.md })
  new Notice(added ? `Added ${m.name} questions under the highlight.` : `${m.name} questions are already under this highlight; your answers are kept.`)
}

// ───────────────────────── Think with (design v7, screens 2 and 6) ─────────────────────────

/**
 * Think with on a highlight. Desktop: "Questions in my note" | "Ask me (AI)" and the seven methods; picking one in
 * note mode adds its questions under the highlight. Phone: a bottom sheet with the methods as chips, the questions,
 * and "Ask me" or "Add to note".
 */
export class ThinkModal extends Modal {
  private mode: 'note' | 'ai'
  private method: ThinkMethod
  constructor(app: App, private plugin: OctavoPlugin, private host: ToolHost, private h: Highlight) {
    super(app)
    this.mode = plugin.settings.think.mode
    this.method = methodById(plugin.settings.think.method) ?? METHODS[1]
  }

  onOpen() { sheet(this); this.modalEl.addClass('octavo-think'); this.draw() }

  private remember() {
    this.plugin.settings.think = { mode: this.mode, method: this.method.id }
    void this.plugin.saveSettings()
  }

  private draw() {
    const c = this.contentEl
    c.empty()
    const head = c.createDiv({ cls: 'octavo-think-head' })
    setIcon(head.createSpan({ cls: 'octavo-think-icon' }), 'lightbulb')
    head.createSpan({ cls: 'octavo-think-title', text: 'Think with' })
    if (Platform.isPhone) return this.drawPhone(c)
    const seg = c.createDiv({ cls: 'octavo-seg octavo-think-seg' })
    for (const [m, label] of [['note', 'Questions in my note'], ['ai', 'Ask me (AI)']] as const) {
      const b = seg.createEl('button', { text: label, cls: this.mode === m ? 'is-active' : '' })
      if (m === 'ai' && this.plugin.proBadgeShown('ai')) proBadge(b)
      b.onclick = () => { this.mode = m; this.remember(); this.draw() }
    }
    const list = c.createDiv({ cls: 'octavo-think-list', attr: { role: 'radiogroup', 'aria-label': 'Thinking method' } })
    for (const m of METHODS) {
      const b = list.createEl('button', { cls: `octavo-lens${m.id === this.method.id ? ' is-active' : ''}`, attr: { role: 'radio', 'aria-checked': String(m.id === this.method.id) } })
      b.createSpan({ cls: 'octavo-lens-r' })
      const t = b.createSpan()
      t.createEl('b', { text: m.name })
      t.createSpan({ text: m.hint })
      b.onclick = () => { this.method = m; this.remember(); void this.pick() }
    }
    this.footer(c)
  }

  private drawPhone(c: HTMLElement) {
    const chips = c.createDiv({ cls: 'octavo-think-chips' })
    for (const m of METHODS) {
      const b = chips.createEl('button', { text: m.name, cls: m.id === this.method.id ? 'is-active' : '' })
      b.onclick = () => { this.method = m; this.remember(); this.draw() }
    }
    c.createDiv({ cls: 'setting-item-description', text: this.method.hint })
    const ol = c.createEl('ol', { cls: 'octavo-think-qs' })
    for (const q of this.method.questions) ol.createEl('li', { text: q })
    const row = c.createDiv({ cls: 'octavo-think-buttons' })
    const ask = row.createEl('button', { text: 'Ask me' })
    setIcon(ask.createSpan({ cls: 'octavo-think-btn-icon' }), 'sparkles')
    if (this.plugin.proBadgeShown('ai')) proBadge(ask)
    ask.onclick = () => { this.mode = 'ai'; this.remember(); void this.pick() }
    const add = row.createEl('button', { cls: 'mod-cta', text: 'Add to note' })
    add.onclick = () => { this.mode = 'note'; this.remember(); void this.pick() }
    this.footer(c)
  }

  private footer(c: HTMLElement) {
    const f = c.createDiv({ cls: 'octavo-think-foot' })
    f.createSpan({ text: 'Methods explained on untools.co' })
    const a = f.createEl('a', { text: `About ${this.method.name} ↗`, href: this.method.url })
    a.setAttr('target', '_blank')
  }

  private async pick() {
    if (this.mode === 'note') {
      await addThinkNotice(this.app, this.host.note, this.method, this.h.id)
      this.close()
      return
    }
    this.close()
    new AskMeModal(this.app, this.plugin, this.host, this.h, this.method).open()
  }

  onClose() { this.contentEl.empty() }
}

/**
 * "Thinking with <method>": the AI asks three questions one at a time; the reader's answers are what get saved.
 * Octavo AI (Pro, 4 free tries) or the reader's own key (free).
 */
export class AskMeModal extends Modal {
  private source: 'octavo' | 'own'
  private session = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).slice(0, 64)
  private turns: Array<{ q: string; a: string }> = []
  private asking = false
  private failed = ''
  constructor(app: App, private plugin: OctavoPlugin, private host: ToolHost, private h: Highlight, private method: ThinkMethod) {
    super(app)
    this.source = aiRoute(plugin.settings, plugin.cloud.aiForSaleKnown) === 'own' ? 'own' : 'octavo'
  }

  onOpen() { sheet(this); this.modalEl.addClass('octavo-askme'); void this.next() }

  /** Free uses left of Octavo AI for this account (-1: the plan includes it, or unknown). */
  private left(): number {
    const cloud = this.plugin.cloud
    if (unlocks(cloud.ent?.tier, 'ai')) return -1
    const t = cloud.me?.trials?.features.ai
    return t ? t.left : cloud.signedIn ? -1 : 4
  }

  private async next() {
    if (this.turns.length >= 3 || this.asking) return this.draw()
    if (this.source === 'octavo' && this.turns.length === 0 && !(await this.plugin.cloud.requirePro('ai'))) { this.draw(); return }
    this.asking = true; this.failed = ''; this.draw()
    try {
      const r = await this.plugin.thinkTurn({ passage: this.h.anchor.quote.exact, method: `${this.method.name} (${this.method.hint})`, history: this.turns.filter(t => t.a), session: this.session, bookTitle: this.host.title }, this.source)
      this.turns.push({ q: r.reply, a: '' })
    } catch (e) { this.failed = (e as Error).message }
    this.asking = false
    this.draw()
  }

  private draw() {
    const c = this.contentEl
    c.empty()
    const h = c.createDiv({ cls: 'octavo-think-head' })
    setIcon(h.createSpan({ cls: 'octavo-think-icon' }), 'sparkles')
    h.createSpan({ cls: 'octavo-think-title', text: `Thinking with ${this.method.name}` })
    const src = c.createDiv({ cls: 'octavo-seg octavo-askme-src' })
    const oct = src.createEl('button', { text: 'Octavo AI', cls: this.source === 'octavo' ? 'is-active' : '' })
    if (this.plugin.proBadgeShown('ai')) proBadge(oct)
    oct.onclick = () => { if (this.source !== 'octavo') { this.source = 'octavo'; this.turns = []; void this.next() } }
    const own = src.createEl('button', { text: 'My own key · free', cls: this.source === 'own' ? 'is-active' : '' })
    own.onclick = () => {
      if (aiRoute({ ai: { ...this.plugin.settings.ai, provider: this.plugin.settings.ai.provider === 'octavo' ? 'none' : this.plugin.settings.ai.provider } }, false) !== 'own') { this.close(); this.plugin.openSettings('ai'); return }
      if (this.source !== 'own') { this.source = 'own'; this.turns = []; void this.next() }
    }
    const uses = c.createDiv({ cls: 'octavo-askme-uses' })
    const left = this.left()
    if (this.source === 'own') uses.setText(`Uses your own ${providerName(this.plugin.settings.ai.provider)} key. Octavo sets no limit.`)
    else if (left >= 0) { meterEl(uses, left); uses.appendText(left > 0 ? ` ${left} of 4 free uses left. No key needed.` : ' No free uses left.') }

    if (this.source === 'octavo' && left === 0 && !this.turns.length) return this.blocked(c)

    this.turns.forEach((t, i) => {
      const q = c.createDiv({ cls: 'octavo-bubble is-ai' })
      q.createDiv({ cls: 'octavo-bubble-who', text: `Question ${i + 1} of 3` })
      q.createDiv({ text: t.q })
      if (t.a) { const a = c.createDiv({ cls: 'octavo-bubble is-me' }); a.createDiv({ cls: 'octavo-bubble-who', text: 'You' }); a.createDiv({ text: t.a }) }
    })
    if (this.asking) c.createDiv({ cls: 'octavo-bubble is-ai is-loading', text: '…' })
    if (this.failed) c.createDiv({ cls: 'octavo-askme-error', text: this.failed })
    const current = this.turns.at(-1)
    const ta = c.createEl('textarea', { cls: 'octavo-askme-answer', attr: { placeholder: 'Type your answer…', 'aria-label': 'Your answer', rows: '3' } })
    ta.value = current && !current.a ? '' : ''
    ta.disabled = this.asking || !current || !!current.a
    const row = c.createDiv({ cls: 'octavo-askme-row' })
    const steps = row.createDiv({ cls: 'octavo-steps' })
    for (let i = 0; i < 3; i++) steps.createEl('i', { cls: i < this.turns.length ? 'is-on' : '' })
    row.createDiv({ cls: 'octavo-spacer' })
    const restart = row.createEl('button', { text: 'Start over' })
    restart.onclick = () => { this.turns = []; this.session = `${this.session}-r`; void this.next() }
    const last = this.turns.length >= 3
    const go = row.createEl('button', { cls: 'mod-cta', text: last && current?.a !== '' ? 'Save answers to note' : last ? 'Save answers to note' : 'Next question' })
    go.disabled = this.asking || !current
    go.onclick = async () => {
      if (current && !current.a) {
        if (!ta.value.trim()) { ta.focus(); return }
        current.a = ta.value.trim()
      }
      if (this.turns.length >= 3) { await this.save(); return }
      void this.next()
    }
    c.createDiv({ cls: 'setting-item-description', text: 'The AI asks; your answers are what get saved.' })
    if (!ta.disabled) window.setTimeout(() => ta.focus(), 0)
  }

  /** Out of free tries (design v7, screen 2): the plan, my own key, or the questions in the note instead. */
  private blocked(c: HTMLElement) {
    const card = upgradeCard('ai', 'trial-ended')
    const b = c.createDiv({ cls: 'octavo-blocked' })
    b.createEl('h4', { text: card.title })
    b.createEl('p', { cls: 'setting-item-description', text: card.body })
    const row = new Setting(b)
    row.addButton(x => x.setButtonText('Get Pro + AI · $9.99 a month').setCta().onClick(() => void this.plugin.cloud.checkout('cloud_ai_monthly')))
    row.addButton(x => x.setButtonText('Use my own key (free)').onClick(() => { this.close(); this.plugin.openSettings('ai') }))
    row.addButton(x => x.setButtonText('Questions in my note instead').onClick(async () => {
      await addThinkNotice(this.app, this.host.note, this.method, this.h.id)
      this.close()
    }))
  }

  /** Each Ask me session is its own block, so answers already in the note (typed or from another session) stay. */
  private async save() {
    const answered = this.turns.filter(t => t.a)
    const block = { ...thinkBlock(this.method, this.h.id, answered.map(t => t.a), answered.map(t => t.q)), method: `${this.method.id}-ai-${this.session.replace(/[^a-z0-9]/gi, '').slice(0, 8)}`, title: `${thinkTitle(this.method)} (asked by AI)` }
    await this.app.vault.process(this.host.note, md => addThink(md, block).md)
    new Notice('Saved your answers under the highlight.')
    this.close()
  }

  onClose() { this.contentEl.empty() }
}

const providerName = (p: string) => (p === 'anthropic' ? 'Anthropic' : p === 'openai' ? 'OpenAI' : p === 'ollama' ? 'Ollama' : 'AI')

// ───────────────────────── Blank word (design v7, screen 3) ─────────────────────────

/** A fill-in-the-blank card from one word of a highlight, for the Spaced Repetition plugin. */
export class BlankWordModal extends Modal {
  private index: number
  private word: string
  constructor(app: App, private plugin: OctavoPlugin, private host: ToolHost, private h: Highlight, pick?: { word: string; index: number }) {
    super(app)
    const text = h.anchor.quote.exact
    this.word = pick?.word ?? ''
    this.index = pick && pick.index >= 0 ? pick.index : -1
    if (this.index < 0 && this.word) this.index = text.toLowerCase().lastIndexOf(this.word.toLowerCase())
  }

  onOpen() { sheet(this); this.modalEl.addClass('octavo-blank'); this.setTitle('Blank word'); void this.draw() }

  private async draw() {
    const c = this.contentEl
    c.empty()
    const text = this.h.anchor.quote.exact.replace(/\s+/g, ' ')
    c.createDiv({ cls: 'setting-item-description', text: this.word ? 'The word in the box becomes the blank. Tap another word to change it.' : 'Tap the word to blank out.' })
    const q = c.createDiv({ cls: 'octavo-blank-quote' })
    let pos = 0
    for (const part of text.split(/(\s+)/)) {
      const start = pos
      pos += part.length
      if (!part.trim()) { q.appendText(part); continue }
      const core = /^[\p{P}]*(.+?)[\p{P}]*$/u.exec(part)
      const lead = part.indexOf(core?.[1] ?? part)
      const w = core?.[1] ?? part
      if (lead > 0) q.appendText(part.slice(0, lead))
      const span = q.createSpan({ cls: `octavo-blank-word${start + lead === this.index ? ' is-on' : ''}`, text: w })
      span.onclick = () => { this.word = w; this.index = start + lead; void this.draw() }
      if (lead + w.length < part.length) q.appendText(part.slice(lead + w.length))
    }
    if (!this.word || this.index < 0) return
    const link = `[[${this.host.note.basename}#^oct-${this.h.id}|↗]]`
    const para = clozeParagraph(text, this.index, this.word, link)
    const prev = c.createDiv({ cls: 'octavo-cardprev' })
    const front = prev.createDiv(); front.createDiv({ cls: 'octavo-cardprev-k', text: 'Front' })
    front.createDiv({ text: para.replace(link, '').replace(/==[^=]+==/, '____').trim() })
    const back = prev.createDiv(); back.createDiv({ cls: 'octavo-cardprev-k', text: 'Back' }); back.createDiv({ text: this.word })
    const path = normalizePath(cardsPath(this.plugin.settings.booksFolder, this.host.title))
    const file = this.app.vault.getAbstractFileByPath(path)
    const counts = file instanceof TFile ? cardCounts(await this.app.vault.read(file), moment().format('YYYY-MM-DD')) : { cards: 0, due: 0 }
    c.createDiv({ cls: 'setting-item-description', text: `Written as ==${this.word}==, the Spaced Repetition plugin’s blank. ${counts.cards} card${counts.cards === 1 ? '' : 's'} in this book, ${counts.due} due.` })
    new Setting(c)
      .addButton(b => b.setButtonText('Review now').onClick(() => { this.close(); void this.plugin.reviewCards(this.host.title) }))
      .addButton(b => b.setButtonText('Add card').setCta().onClick(async () => {
        await this.plugin.writeCards(this.host.title, [para])
        new Notice(`Card added to ${path.split('/').pop()}.`)
        this.close()
      }))
  }

  onClose() { this.contentEl.empty() }
}

// ───────────────────────── Permanent note (design v7, screen 3) ─────────────────────────

/** "New permanent note": the idea in your own words, its own note, linking back to the passage. */
export class PermanentNoteModal extends Modal {
  constructor(app: App, private plugin: OctavoPlugin, private host: ToolHost, private h: Highlight) { super(app) }

  onOpen() {
    sheet(this)
    this.modalEl.addClass('octavo-permanent')
    const c = this.contentEl
    const head = c.createEl('h3')
    setIcon(head.createSpan({ cls: 'octavo-think-icon' }), 'pen-line')
    head.appendText('New permanent note')
    const folder = this.folder()
    let title = '', words = ''
    new Setting(c).setName('Title').addText(t => { t.setPlaceholder('The idea, as a short sentence').onChange(v => { title = v }); window.setTimeout(() => t.inputEl.focus(), 0) })
    const area = c.createDiv({ cls: 'octavo-field' })
    area.createEl('label', { text: 'In your own words' })
    const ta = area.createEl('textarea', { attr: { rows: '5', 'aria-label': 'In your own words' } })
    ta.oninput = () => { words = ta.value }
    const links = c.createDiv({ cls: 'octavo-field' })
    links.createEl('label', { text: 'Links back to' })
    const pill = (icon: string, text: string) => { const p = links.createSpan({ cls: 'octavo-pill' }); setIcon(p.createSpan(), icon); p.appendText(text) }
    pill('file-text', this.host.title)
    pill('link', `the passage${this.h.label ? `, ${this.h.label.split(' · ')[0]}` : ''}`)
    new Setting(c).setDesc(`Saved in ${folder || '/'}${folder ? '/' : ''}, and listed under the highlight.`)
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(b => b.setButtonText('Create note').setCta().onClick(async () => {
        if (!title.trim()) { new Notice('Give the note a title.'); return }
        await this.create(folder, title, words)
        this.close()
      }))
  }

  /** The folder setting, or Obsidian's own folder for new notes. */
  private folder(): string {
    const set = this.plugin.settings.notes.permanentFolder.trim()
    if (set) return normalizePath(set)
    const parent = this.app.fileManager.getNewFileParent(this.host.note.path)
    return parent.isRoot() ? '' : parent.path
  }

  private async create(folder: string, title: string, words: string) {
    let path = normalizePath(permanentPath(folder, title))
    for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(permanentPath(folder, `${permanentTitle(title)} ${i}`))
    if (folder) await this.plugin.library.ensureFolder(folder)
    const body = permanentNote({ title, words, bookNote: this.host.note.basename, highlightId: this.h.id, label: this.h.label?.split(' · ')[0], quote: this.h.anchor.quote.exact, today: moment().format('YYYY-MM-DD') })
    const file = await this.app.vault.create(path, body)
    const linkPath = file.path.replace(/\.md$/, '')
    await this.app.vault.process(this.host.note, md => insertAttachment(md, this.h.id, permanentLinkLine(linkPath, permanentTitle(title), this.h.id)))
    new Notice(`Created ${file.basename}.`)
  }

  onClose() { this.contentEl.empty() }
}

// ───────────────────────── Simple mode: choose the four (design v7, screen 7) ─────────────────────────

/** Picks the four actions the selection menu shows in Simple mode, in the order ticked. */
export class ChooseFourModal extends Modal {
  private picked: string[]
  private done: (v: string[] | null) => void = () => {}
  private saved = false
  constructor(app: App, current: readonly string[]) { super(app); this.picked = [...current] }

  result(): Promise<string[] | null> { return new Promise(res => { this.done = res; this.open() }) }

  onOpen() { sheet(this); this.setTitle('Choose the four'); this.draw() }

  private draw() {
    const c = this.contentEl
    c.empty()
    c.createEl('p', { cls: 'setting-item-description', text: 'Simple mode shows these four in the selection menu, in this order. The rest wait under “More”.' })
    for (const a of ACTIONS.filter(x => x.id !== 'remove' && x.id !== 'openInNote')) {
      const n = this.picked.indexOf(a.id)
      const row = c.createEl('label', { cls: 'octavo-four-row' })
      const cb = row.createEl('input', { attr: { type: 'checkbox' } })
      cb.checked = n >= 0
      cb.disabled = n < 0 && this.picked.length >= 4
      setIcon(row.createSpan({ cls: 'octavo-think-icon' }), a.icon)
      row.createSpan({ text: a.label })
      if (n >= 0) row.createSpan({ cls: 'octavo-four-n', text: String(n + 1) })
      cb.onchange = () => { if (cb.checked) this.picked.push(a.id); else this.picked = this.picked.filter(x => x !== a.id); this.draw() }
    }
    new Setting(c)
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(b => b.setButtonText('Save').setCta().setDisabled(this.picked.length !== 4).onClick(() => { this.saved = true; this.close() }))
  }

  onClose() { this.contentEl.empty(); this.done(this.saved ? this.picked : null) }
}
