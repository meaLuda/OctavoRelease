import { ItemView, Notice, TFile, WorkspaceLeaf, moment, setIcon } from 'obsidian'
import type OctavoPlugin from '../main'
import { PLAIN_QUESTION, parseStudy, recallLine, studyState, upsertStudy, type StudyRow } from './study'
import { proBadge } from '../cloud/proUi'
import { cardLine } from '../ai/hosted'
import { titleKey } from '../library/follow'

export const STUDY_VIEW = 'octavo-study'

/** What the Study panel needs from the open reader. */
export interface StudyContext {
  book: TFile
  note: TFile
  title: string
  chapter: string
  text: () => Promise<string>
  /** The chapter's highlights, each with its ↗ link. */
  highlights: () => Array<{ text: string; link: string }>
}

interface Q { text: string; source: 'title' | 'yours' | 'ai' }

/**
 * Chapter study (design v7, screen 4): before a chapter, questions to read for (from its title, no AI needed; your own;
 * or suggested by AI); after it, three points from memory, compared with your highlights (you tick what you
 * remembered) or with an AI summary. Everything is saved to the book note under "## Chapter study".
 */
export class StudyView extends ItemView {
  private ctx: StudyContext | null = null
  private tab: 'before' | 'after' = 'before'
  private qs: Q[] = []
  private points = ['', '', '']
  private compare: 'hl' | 'ai' | null = null
  private rows: StudyRow[] = []
  private busy = false

  constructor(leaf: WorkspaceLeaf, private plugin: OctavoPlugin) { super(leaf) }
  getViewType() { return STUDY_VIEW }
  getDisplayText() { return this.ctx ? `Study · ${this.ctx.title}` : 'Study' }
  getIcon() { return 'list-checks' }

  async onOpen() { this.draw() }

  /** A chapter to study (called when the panel is opened from a reader). */
  /** A chapter to study, carried on from what the book note already holds for it (nothing written before is lost). */
  async setContext(ctx: StudyContext) {
    if (this.ctx?.note.path !== ctx.note.path || this.ctx.chapter !== ctx.chapter) {
      const saved = parseStudy(await this.app.vault.read(ctx.note), ctx.chapter)
      const st = studyState(saved, ctx.chapter)
      this.qs = st.qs; this.points = st.points; this.rows = st.rows; this.compare = st.compare; this.tab = st.tab
    }
    this.ctx = ctx
    this.draw()
  }

  private short(): string { return (this.ctx?.chapter ?? '').split(/[.:]/)[0].trim() || 'this chapter' }

  private draw() {
    const c = this.contentEl
    c.empty()
    c.addClass('octavo-study')
    if (!this.ctx) { c.createEl('p', { cls: 'setting-item-description', text: 'Open a book and choose “Study this chapter” from its menu.' }); return }
    const h = c.createDiv({ cls: 'octavo-think-head' })
    setIcon(h.createSpan({ cls: 'octavo-think-icon' }), 'list-checks')
    h.createSpan({ cls: 'octavo-think-title', text: `Study ${this.short()}` })
    const seg = c.createDiv({ cls: 'octavo-seg octavo-study-seg' })
    for (const [t, label] of [['before', 'Before reading'], ['after', 'After reading']] as const) {
      const b = seg.createEl('button', { text: label, cls: this.tab === t ? 'is-active' : '' })
      b.onclick = () => { this.tab = t; this.draw() }
    }
    if (this.tab === 'before') this.drawBefore(c); else this.drawAfter(c)
  }

  private drawBefore(c: HTMLElement) {
    c.createEl('p', { cls: 'setting-item-description', text: 'Read with these questions in mind. They are saved to the book note under “Chapter study”.' })
    for (const q of this.qs) {
      const row = c.createDiv({ cls: 'octavo-chk' })
      setIcon(row.createSpan({ cls: 'octavo-chk-m is-q' }), 'help-circle')
      const t = row.createDiv()
      t.createDiv({ text: q.text })
      t.createDiv({ cls: 'octavo-chk-s', text: q.source === 'title' ? (q.text === PLAIN_QUESTION ? 'A question to start with · no AI needed' : 'From the chapter title · no AI needed') : q.source === 'ai' ? 'Suggested' : 'Yours' })
    }
    const f = c.createDiv({ cls: 'octavo-field' })
    f.createEl('label', { text: 'Add a question' })
    const input = f.createEl('input', { attr: { type: 'text', placeholder: 'What do you want this chapter to answer?' } })
    input.onkeydown = e => { if (e.key === 'Enter' && input.value.trim()) { this.qs.push({ text: input.value.trim(), source: 'yours' }); this.draw() } }
    const row = c.createDiv({ cls: 'octavo-askme-row' })
    const suggest = row.createEl('button', { text: 'Suggest questions' })
    setIcon(suggest.createSpan({ cls: 'octavo-think-btn-icon' }), 'sparkles')
    if (this.plugin.proBadgeShown('ai')) proBadge(suggest)
    suggest.disabled = this.busy
    suggest.onclick = () => void this.suggest()
    row.createDiv({ cls: 'octavo-spacer' })
    const start = row.createEl('button', { cls: 'mod-cta', text: 'Start reading' })
    start.onclick = async () => {
      if (input.value.trim()) this.qs.push({ text: input.value.trim(), source: 'yours' })
      await this.save()
      this.tab = 'after'
      this.draw()
    }
  }

  private async suggest() {
    if (!this.ctx) return
    this.busy = true; this.draw()
    try {
      const got = await this.plugin.chapterQuestions(await this.ctx.text(), this.ctx.chapter, this.ctx.title)
      const have = new Set(this.qs.map(q => q.text.toLowerCase()))
      for (const q of got) if (!have.has(q.toLowerCase())) this.qs.push({ text: q, source: 'ai' })
    } catch (e) { new Notice(`Could not suggest questions: ${(e as Error).message}`) }
    this.busy = false; this.draw()
  }

  private drawAfter(c: HTMLElement) {
    c.createEl('p', { cls: 'setting-item-description', text: 'From memory, before you look back:' })
    this.points.forEach((p, i) => {
      const f = c.createDiv({ cls: 'octavo-field' })
      f.createEl('label', { text: `Point ${i + 1}` })
      const ta = f.createEl('textarea', { attr: { rows: '2', placeholder: `Point ${i + 1}…` } })
      ta.value = p
      ta.oninput = () => { this.points[i] = ta.value }
    })
    c.createDiv({ cls: 'octavo-study-cmp', text: 'Compare with' })
    const seg = c.createDiv({ cls: 'octavo-seg octavo-study-seg' })
    const hl = seg.createEl('button', { text: 'My highlights (no AI)', cls: this.compare === 'hl' ? 'is-active' : '' })
    hl.onclick = () => void this.compareWith('hl')
    const ai = seg.createEl('button', { text: 'AI summary', cls: this.compare === 'ai' ? 'is-active' : '' })
    if (this.plugin.proBadgeShown('ai')) proBadge(ai)
    ai.onclick = () => void this.compareWith('ai')
    if (this.busy) c.createDiv({ cls: 'setting-item-description', text: 'Comparing…' })
    for (const r of this.rows) {
      const row = c.createDiv({ cls: 'octavo-chk is-toggle', attr: { role: 'checkbox', 'aria-checked': String(r.ok), tabindex: '0' } })
      const m = row.createSpan({ cls: `octavo-chk-m ${r.ok ? 'is-ok' : 'is-miss'}` })
      if (r.ok) setIcon(m, 'check')
      const t = row.createDiv()
      t.createDiv({ text: r.text })
      t.createDiv({ cls: 'octavo-chk-s', text: this.compare === 'hl' ? (r.ok ? 'Your highlight · you remembered it' : 'Your highlight · tick it if your points cover it') : (r.ok ? 'In your points' : 'Not in your points') })
      // the reader decides: a tick for what they remembered (the AI's marks can be corrected too)
      row.onclick = () => { r.ok = !r.ok; void this.save(); this.draw() }
    }
    if (this.rows.length) {
      const row = c.createDiv({ cls: 'octavo-askme-row' })
      row.createSpan({ cls: 'setting-item-description', text: `${recallLine(this.rows)}. Saved to the book note.` })
      row.createDiv({ cls: 'octavo-spacer' })
      const cards = row.createEl('button', { text: 'Make cards from misses' })
      setIcon(cards.createSpan({ cls: 'octavo-think-btn-icon' }), 'layers')
      cards.disabled = !this.rows.some(r => !r.ok)
      cards.onclick = () => void this.cardsFromMisses()
    }
  }

  private async compareWith(kind: 'hl' | 'ai') {
    if (!this.ctx) return
    this.compare = kind
    if (kind === 'hl') {
      const hls = this.ctx.highlights()
      if (!hls.length) new Notice('No highlights in this chapter yet.')
      this.rows = hls.map(h => ({ text: h.text.replace(/\s+/g, ' ').trim(), ok: false, link: h.link }))
      await this.save(); this.draw(); return
    }
    this.busy = true; this.rows = []; this.draw()
    try {
      const points = await this.plugin.chapterKeyPoints(await this.ctx.text(), this.ctx.chapter)
      const mine = this.points.filter(p => p.trim())
      this.rows = points.map(text => ({ text, ok: mine.some(p => overlap(p, text) >= 0.34) }))
      await this.save()
    } catch (e) { new Notice(`Could not compare: ${(e as Error).message}`); this.compare = null }
    this.busy = false; this.draw()
  }

  private async save() {
    if (!this.ctx) return
    const points = this.points.map(p => p.trim()).filter(Boolean)
    const entry = {
      chapter: this.ctx.chapter,
      readFor: this.qs.map(q => q.text),
      ...(points.length ? { points, date: moment().format('YYYY-MM-DD') } : {}),
      ...(this.rows.length ? { compared: { source: this.compare === 'ai' ? 'AI summary' : 'My highlights', rows: this.rows } } : {}),
    }
    await this.app.vault.process(this.ctx.note, md => upsertStudy(md, entry))
  }

  private async cardsFromMisses() {
    if (!this.ctx) return
    const misses = this.rows.filter(r => !r.ok)
    const lines = misses.map(r => cardLine({ q: `${this.short()}: ${r.text.split(/\s+/).slice(0, 6).join(' ')}…?`, a: r.text }))
    const file = await this.plugin.writeCards(this.ctx.title, lines)
    new Notice(`Added ${lines.length} card${lines.length === 1 ? '' : 's'} to ${file.basename}.`)
  }
}

/** Share of the key point's words that the reader's point has (a first guess; the reader can change any tick). */
function overlap(mine: string, point: string): number {
  const a = new Set(titleKey(mine).split(' ').filter(w => w.length > 3)), b = titleKey(point).split(' ').filter(w => w.length > 3)
  if (!b.length) return 0
  return b.filter(w => a.has(w)).length / b.length
}
