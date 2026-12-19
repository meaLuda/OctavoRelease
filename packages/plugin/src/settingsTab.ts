import { App, PluginSettingTab, Setting } from 'obsidian'
import { settingsSection } from './compat'
import type OctavoPlugin from './main'
import type { TapAction } from './settings'
import { THEMES } from './reader/themes'
import { DEFAULT_MODELS, askAI, listOllamaModels, switchAiProvider } from './ai/ask'
import { Notice } from 'obsidian'
import { ImportModal } from './library/ImportModal'
import { renderLibrarySettings } from './library/librarySettings'
import { renderCopySettings } from './reader/copySettings'
import { renderDevStrip } from './devStrip'
import { renderProTab } from './cloud/proSettings'
import { proBadge } from './cloud/proUi'
import { MissingBooksModal, ReorganizeModal } from './library/followModals'
import { LIBRARY_VIEW, LibraryView } from './library/LibraryView'
import { ChooseFourModal } from './reader/toolsUi'

/** Settings tabs, as in the agreed design (v7, screens 5 and 9). */
type Tab = 'reading' | 'library' | 'highlights' | 'ai' | 'pro'
const TABS: Array<[Tab, string]> = [['reading', 'Reading'], ['library', 'Library'], ['highlights', 'Highlights'], ['ai', 'AI'], ['pro', 'Pro']]

const TAP_LABELS: Record<TapAction, string> = { prev: 'Previous page', next: 'Next page', menu: 'Show controls', bookmark: 'Bookmark', toc: 'Contents', search: 'Search', none: 'Nothing' }

export class OctavoSettingTab extends PluginSettingTab {
  private fontTimer = 0
  private tab: Tab = 'reading'
  constructor(app: App, private plugin: OctavoPlugin) { super(app, plugin) }

  display(): void { this.render() }

  /** Opens settings on one tab (the Pro tab from an upgrade card, the AI tab from "Add my key"). */
  show(tab: Tab) { this.tab = tab }

  private render(): void {
    const { containerEl: root } = this
    root.empty()
    const bar = root.createDiv({ cls: 'octavo-stabs', attr: { role: 'tablist', 'aria-label': 'Octavo Reader settings' } })
    for (const [id, label] of TABS) {
      const b = bar.createEl('button', { cls: `octavo-stab${this.tab === id ? ' is-active' : ''}`, text: label, attr: { role: 'tab', 'aria-selected': String(this.tab === id) } })
      b.onclick = () => { this.tab = id; this.render() }
    }
    const c = root.createDiv({ cls: 'octavo-stab-body', attr: { role: 'tabpanel' } })
    if (this.tab === 'reading') this.renderReading(c)
    else if (this.tab === 'library') this.renderLibrary(c)
    else if (this.tab === 'highlights') this.renderHighlights(c)
    else if (this.tab === 'ai') this.renderAi(c)
    else renderProTab(c, this.plugin, () => this.render())
    renderDevStrip(root)
  }

  private renderLibrary(c: HTMLElement): void {
    const s = this.plugin.settings
    const save = () => void this.plugin.saveSettings()
    const refreshLibraries = () => { for (const leaf of this.app.workspace.getLeavesOfType(LIBRARY_VIEW)) if (leaf.view instanceof LibraryView) leaf.view.refresh() }
    renderLibrarySettings(c, this.plugin, () => this.render())
    new Setting(c).setName('Show folders as shelves').setDesc('Each folder under the scanned folders appears next to “All” and “Reading”.')
      .addToggle(t => t.setValue(s.library.folderShelves).onChange(v => { s.library.folderShelves = v; save(); refreshLibraries() }))
    new Setting(c).setName('Covers folder')
      .addText(t => t.setValue(s.coversFolder).onChange(v => { s.coversFolder = v.trim() || 'Books/covers'; save() }))
    new Setting(c).setName('Open PDFs in Octavo').setDesc('Use Octavo instead of the built-in PDF viewer. Existing PDF++ links keep working.')
      .addToggle(t => t.setValue(s.openPdfInOctavo).onChange(v => { s.openPdfInOctavo = v; this.plugin.applyPdfRouting(); save() }))
    new Setting(c).setName('Import highlights').setDesc('From Annotator, Zotero, Elton, Weave, Kindle, KOReader or Readest.')
      .addButton(b => b.setButtonText('Import…').onClick(() => new ImportModal(this.app, this.plugin).open()))

    // Book notes (design v7, screen 5)
    const n = settingsSection(c, 'Book notes')
    new Setting(n).setName('Book notes folder').setDesc('Each book gets one note here. Highlights are written to it as callouts.')
      .addText(t => t.setValue(s.booksFolder).onChange(v => { s.booksFolder = v.trim() || 'Books'; save() }))
    const radio = (value: 'single' | 'mirror', name: string, desc: string) => {
      const row = n.createEl('label', { cls: `octavo-radio${s.notes.layout === value ? ' is-active' : ''}` })
      const input = row.createEl('input', { attr: { type: 'radio', name: 'octavo-notes-layout' } })
      input.checked = s.notes.layout === value
      const text = row.createSpan()
      text.createEl('b', { text: name })
      text.createSpan({ text: desc })
      input.onchange = () => { s.notes.layout = value; save(); this.render() }
    }
    radio('single', 'One folder for all book notes', 'Simple and predictable. Default.')
    radio('mirror', 'Mirror the book’s folders', 'Notes sit in the same folder structure as their books.')
    const notes = s.booksFolder || 'Books'
    n.createEl('p', { cls: 'setting-item-description octavo-radio-example', text: s.notes.layout === 'mirror'
      ? `A book in ${s.library.folders[0] || 'Books'}/Farming/ gets its note in ${notes}/Farming/. Move the book in Obsidian and its note moves with it.`
      : `Every book note stays in ${notes}/, wherever the book is.` })
    new Setting(n).setName('Reconnect books moved outside Obsidian').setDesc('When a book is moved in Finder or by sync, Octavo finds its note by the book’s fingerprint and fixes the links in it.')
      .addToggle(t => t.setValue(s.notes.reconnect).onChange(v => { s.notes.reconnect = v; save() }))
    new Setting(n).setName('Find missing books').setDesc('Lists notes whose book can’t be found, with the closest match.')
      .addButton(b => b.setButtonText('Find…').onClick(() => new MissingBooksModal(this.app, this.plugin).open()))
    new Setting(n).setName('Reorganize book notes').setDesc('Shows every move first.')
      .addButton(b => b.setButtonText('Preview moves…').onClick(() => new ReorganizeModal(this.app, this.plugin).open()))
  }

  private renderReading(root: HTMLElement): void {
    const s = this.plugin.settings
    const save = () => void this.plugin.saveSettings()
    const c = settingsSection(root, 'Reading')
    new Setting(c).setName('Simple mode').setDesc('The selection menu shows four actions and “More”; AI, study and stats wait until you switch it off. Also in the reader’s menu.')
      .addToggle(t => t.setValue(s.simple.on).onChange(v => void this.plugin.setSimple(v)))
      .addButton(b => b.setButtonText('Choose the four…').onClick(async () => {
        const four = await new ChooseFourModal(this.app, s.simple.four).result()
        if (four) { s.simple.four = four; save() }
      }))
    new Setting(c).setName('Default theme').setDesc('For books you have not picked a theme in. A theme picked inside a book stays with that book.').addDropdown(d => {
      for (const [id, t] of Object.entries(THEMES)) d.addOption(id, t.name)
      d.setValue(s.theme).onChange(v => { s.theme = v as typeof s.theme; save(); this.plugin.refreshReaders() })
    })
    new Setting(c).setName('Hide controls after').setDesc('In milliseconds. Set to 0 to keep them visible.')
      .addSlider(sl => sl.setLimits(0, 6000, 500).setValue(s.autoHideMs).onChange(v => { s.autoHideMs = v; save() }))
    new Setting(c).setName('Left-handed tap zones').setDesc('Mirror the left and right page-turn zones.')
      .addToggle(t => t.setValue(s.leftHanded).onChange(v => { s.leftHanded = v; save() }))
    const grid = c.createDiv({ cls: 'octavo-tapzone-editor' })
    grid.createDiv({ cls: 'setting-item-name', text: 'Tap zones' })
    const cells = grid.createDiv({ cls: 'octavo-tapzone-grid' })
    s.tapZones.forEach((a, i) => {
      const sel = cells.createEl('select', { cls: 'dropdown' })
      for (const [k, label] of Object.entries(TAP_LABELS)) { const o = sel.createEl('option', { text: label, value: k }); if (k === a) o.selected = true }
      sel.onchange = () => { s.tapZones[i] = sel.value as TapAction; save() }
    })
    new Setting(c).setName('Custom font file').setDesc('Path to a .ttf, .otf or .woff2 in your vault (e.g. Atkinson Hyperlegible, Literata, OpenDyslexic). Choose “Custom font” in Appearance.')
      .addText(t => t.setPlaceholder('Fonts/AtkinsonHyperlegible.ttf').setValue(s.customFontPath).onChange(v => { s.customFontPath = v.trim(); save(); window.clearTimeout(this.fontTimer); this.fontTimer = window.setTimeout(() => void this.plugin.loadCustomFont().then(() => this.plugin.refreshReaders()), 600) }))
    new Setting(c).setName('Auto-scroll speed').setDesc('Pixels per second.')
      .addSlider(sl => sl.setLimits(10, 200, 5).setValue(s.autoScrollSpeed).onChange(v => { s.autoScrollSpeed = v; save() }))
    new Setting(c).setName('Footnote pop-ups').setDesc('Tap a footnote mark to read the note where you are, instead of jumping to it.')
      .addToggle(t => t.setValue(s.footnotePopups).onChange(v => { s.footnotePopups = v; save() }))
    new Setting(c).setName('Double-tap to define').setDesc('On phones and tablets, double-tap a word to look it up.')
      .addToggle(t => t.setValue(s.doubleTapDefine).onChange(v => { s.doubleTapDefine = v; save() }))
    new Setting(c).setName('Translate into').setDesc('Language that the selection menu translates into. Leave empty for your device language.')
      .addText(t => t.setPlaceholder('Device language').setValue(s.translateTo).onChange(v => { s.translateTo = v.trim(); save() }))
    new Setting(c).setName('Offer a recap after').setDesc('Back in a book after this many days, Octavo offers a recap of the story so far (needs AI). Set to 0 to turn it off.')
      .addSlider(sl => sl.setLimits(0, 30, 1).setValue(s.recapAfterDays).onChange(v => { s.recapAfterDays = v; save() }))

    this.renderReadAloud(root)
    this.renderGoals(root)
  }

  private renderHighlights(root: HTMLElement): void {
    const s = this.plugin.settings
    const save = () => void this.plugin.saveSettings()
    let c = settingsSection(root, 'Daily highlights')
    new Setting(c).setName('Add highlights to the daily note').setDesc('Once a day, a few highlights from your books are embedded in today\'s daily note under its own heading.')
      .addToggle(t => t.setValue(s.dailyHighlights.enabled).onChange(v => { s.dailyHighlights.enabled = v; save() }))
    new Setting(c).setName('How many').addSlider(sl => sl.setLimits(1, 10, 1).setValue(s.dailyHighlights.count).onChange(v => { s.dailyHighlights.count = v; save() }))

    c = settingsSection(root, 'Highlights')
    new Setting(c).setName('Default colour').addDropdown(d => {
      for (const col of ['yellow', 'green', 'blue', 'pink', 'purple']) d.addOption(col, col[0].toUpperCase() + col.slice(1))
      d.setValue(s.defaultColor).onChange(v => { s.defaultColor = v as typeof s.defaultColor; save() })
    })
    new Setting(c).setName('Auto-paste into last note').setDesc('Every new highlight is also inserted, with its link, into the note you last edited — read on one side, write on the other.')
      .addToggle(t => t.setValue(s.autoPaste).onChange(v => { s.autoPaste = v; save() }))

    new Setting(c).setName('Show long highlights as three lines').setDesc('In book notes, a long highlight shows three lines and “Show more”. The note itself is unchanged.')
      .addToggle(t => t.setValue(s.notes.clampLong).onChange(v => { s.notes.clampLong = v; save(); this.plugin.applyNoteLook() }))
    new Setting(c).setName('Permanent notes folder').setDesc('Where “Permanent note” saves the notes you write in your own words. Empty: Obsidian’s folder for new notes.')
      .addText(t => t.setPlaceholder('Obsidian’s new-note folder').setValue(s.notes.permanentFolder).onChange(v => { s.notes.permanentFolder = v.trim(); save() }))

    renderCopySettings(root, this.plugin, () => this.render())
  }

  private renderReadAloud(root: HTMLElement): void {
    const s = this.plugin.settings
    const save = () => void this.plugin.saveSettings()
    const c = settingsSection(root, 'Read aloud')
    const voices = new Setting(c).setName('Voices').setDesc('System voices are free and offline. Natural voices run on Octavo’s servers.')
      .addDropdown(d => d.addOption('system', 'System voices').addOption('cloud', 'Natural voices')
        .setValue(s.tts.engine).onChange(v => { s.tts.engine = v as 'system' | 'cloud'; save(); this.render() }))
    if (this.plugin.proBadgeShown('tts')) proBadge(voices.nameEl)
    if (s.tts.engine === 'cloud') new Setting(c).setName('Natural voice').addDropdown(d => {
      const voices: Record<string, string> = { af_heart: 'Heart (US, warm)', af_bella: 'Bella (US)', af_nicole: 'Nicole (US, soft)', am_michael: 'Michael (US)', am_fenrir: 'Fenrir (US, deep)', bf_emma: 'Emma (UK)', bm_george: 'George (UK)', bm_fable: 'Fable (UK)' }
      for (const [k, v] of Object.entries(voices)) d.addOption(k, v)
      d.setValue(s.tts.cloudVoice).onChange(v => { s.tts.cloudVoice = v; save() })
    })
    if (typeof speechSynthesis === 'undefined') new Setting(c).setName('System voice').setDesc('System voices are not available on this device.')
    else new Setting(c).setName('System voice').addDropdown(d => {
      const fill = () => {
        d.selectEl.empty()
        d.addOption('', 'System default')
        for (const v of speechSynthesis.getVoices()) d.addOption(v.name, `${v.name} (${v.lang})`)
        d.setValue(s.tts.voice)
      }
      fill()
      // the voice list often arrives a moment after the page loads
      if (!speechSynthesis.getVoices().length) speechSynthesis.addEventListener('voiceschanged', fill, { once: true })
      d.onChange(v => { s.tts.voice = v; save() })
    })
    new Setting(c).setName('Speed').addSlider(sl => sl.setLimits(0.5, 3, 0.1).setValue(s.tts.rate).onChange(v => { s.tts.rate = v; save() }))

  }

  private renderGoals(root: HTMLElement): void {
    const s = this.plugin.settings
    const save = () => void this.plugin.saveSettings()
    const c = settingsSection(root, 'Goals')
    new Setting(c).setName('Reading goals').setDesc('Private and off by default: a daily minutes goal with a forgiving streak. Nothing leaves your device.')
      .addToggle(t => t.setValue(s.goals.enabled).onChange(v => { s.goals.enabled = v; save(); this.render() }))
    if (s.goals.enabled) {
      new Setting(c).setName('Minutes per day').addText(t => t.setValue(String(s.goals.dailyMinutes)).onChange(v => { s.goals.dailyMinutes = Math.max(1, Number(v) || 15); save() }))
      new Setting(c).setName('Books per year').addText(t => t.setValue(String(s.goals.yearlyBooks)).onChange(v => { s.goals.yearlyBooks = Math.max(1, Number(v) || 12); save() }))
    }
    new Setting(c).setName('Log reading sessions to the daily note').setDesc('Adds a line like “📖 Book · 25 min · 40% → 52%” under a Reading heading.')
      .addToggle(t => t.setValue(s.dailyNoteLog).onChange(v => { s.dailyNoteLog = v; save() }))

  }

  private renderAi(root: HTMLElement): void {
    const s = this.plugin.settings
    const save = () => void this.plugin.saveSettings()
    const c = settingsSection(root, 'AI')
    c.createEl('p', { cls: 'setting-item-description', text: 'Optional. AI runs only when you press define, ask, summarise or make flashcards. With your own key, requests go straight from this device to that provider and are free. Octavo AI is part of Pro + AI, needs no key, and can be tried 4 times free.' })
    new Setting(c).setName('AI provider').addDropdown(d => d
      .addOption('none', 'Off').addOption('octavo', 'Octavo AI (Pro + AI)').addOption('anthropic', 'Your own key: Anthropic').addOption('openai', 'Your own key: OpenAI-compatible').addOption('ollama', 'Ollama (local)')
      .setValue(s.ai.provider).onChange(v => { switchAiProvider(s.ai, v as typeof s.ai.provider); save(); this.render() }))
    if (s.ai.provider === 'octavo') {
      const tier = this.plugin.cloud.ent?.tier
      const me = this.plugin.cloud.me
      const t = me?.trials?.features.ai
      const status = !this.plugin.cloud.signedIn ? 'Sign in under Pro to use Octavo AI. It can be tried 4 times free.'
        : tier && tier !== 'cloud_ai' ? (t ? `${t.left > 0 ? `${t.left} of ${me?.trials?.limit ?? 4} free uses left.` : 'No free uses left.'} Get Pro + AI under Pro, or choose your own key.` : 'Your plan does not include Octavo AI. Get Pro + AI under Pro, or choose your own key.')
          : me?.ai ? `${me.ai.creditsLeft} credits left this month. Explain uses 1 credit, Summarise, Ask and Flashcards 2, a chapter summary 6. Saved answers are free.`
            : 'Explain uses 1 credit, Summarise, Ask and Flashcards 2, a chapter summary 6.'
      const st = new Setting(c).setName('Octavo AI').setDesc(status)
      if (this.plugin.proBadgeShown('ai')) proBadge(st.nameEl)
      new Setting(c).setName('Allow DeepSeek fallback')
        .setDesc('Octavo AI uses Google Gemini. If Gemini is down, DeepSeek answers instead; DeepSeek processes text on servers in China. Turn off to never send text to DeepSeek (you may then see "AI temporarily unavailable").')
        .addToggle(t => t.setValue(s.ai.allowFallback !== false).onChange(v => { s.ai.allowFallback = v; save() }))
    } else if (s.ai.provider !== 'none') {
      if (s.ai.provider !== 'ollama') new Setting(c).setName('API key').addText(t => { t.inputEl.type = 'password'; t.setValue(s.ai.apiKey).onChange(v => { s.ai.apiKey = v.trim(); save() }) })
      if (s.ai.provider === 'ollama') {
        const ms = new Setting(c).setName('Model').setDesc('Models installed in your local Ollama. Everything stays on this machine.')
        ms.addDropdown(d => {
          d.addOption('', 'Loading…')
          void listOllamaModels(s).then(models => {
            if (s.ai.provider !== 'ollama') return // switched away while the list loaded
            d.selectEl.empty()
            if (!models.length) { d.addOption('', 'Ollama not reachable — is it running?'); return }
            for (const m of models) d.addOption(m, m)
            if (!s.ai.model || !models.includes(s.ai.model)) { s.ai.model = models[0]!; save() }
            d.setValue(s.ai.model)
          })
          d.onChange(v => { s.ai.model = v; save() })
        })
      } else {
        const provider = s.ai.provider
        new Setting(c).setName('Model').setDesc(provider === 'openai' ? 'Required.' : `Default: ${DEFAULT_MODELS[provider]}`)
          .addText(t => t.setValue(s.ai.model).onChange(v => { s.ai.model = v.trim(); save() }))
      }
      new Setting(c).setName('Base URL').setDesc(s.ai.provider === 'ollama' ? 'Default http://localhost:11434. On a phone, use your computer\'s LAN address (e.g. http://192.168.1.20:11434) with OLLAMA_HOST=0.0.0.0.' : 'Leave empty for the default endpoint.')
        .addText(t => t.setValue(s.ai.baseUrl).onChange(v => { s.ai.baseUrl = v.trim(); save() }))
      new Setting(c).setName('Test connection').addButton(b => b.setButtonText('Test').onClick(async () => {
        b.setDisabled(true); b.setButtonText('Testing…')
        try {
          const t0 = performance.now()
          const out = await askAI(s, 'Reply with exactly: OK')
          new Notice(`AI connected (${Math.round(performance.now() - t0)} ms): ${out.trim().slice(0, 40)}`)
        } catch (e) { new Notice(`AI test failed: ${(e as Error).message}`) }
        b.setDisabled(false); b.setButtonText('Test')
      }))
    }

  }
}
