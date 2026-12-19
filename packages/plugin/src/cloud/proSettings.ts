import { Notice, Setting } from 'obsidian'
import { settingsSection } from '../compat'
import type OctavoPlugin from '../main'
import { PRO_FEATURES, rowLine, triesLeft, unlocks, type ProFeature } from './pro'
import { meterEl, proBadge } from './proUi'

/** The six Pro features as the design lists them (v7, screen 9). */
const ROWS: Array<{ f: ProFeature; desc: string; free?: string }> = [
  { f: 'ai', desc: 'Ask, Summarise, Think with (Ask me), chapter summaries and suggested questions, with no API key.', free: 'Free with your own Anthropic, OpenAI or Ollama key' },
  { f: 'tts', desc: 'Read aloud in natural voices. Your system voices stay free.' },
  { f: 'ocr', desc: 'Makes scanned books searchable and lets you highlight them.' },
  { f: 'library', desc: 'Keep books outside your vault, on every device.' },
  { f: 'inbox', desc: 'Email a book to your own address and it lands in your library.' },
  { f: 'koreader', desc: 'Your reading place moves between KOReader and Obsidian.' },
]

/** A setting name with the Pro badge after it (settings are plain DOM, so the badge shows on phones too). */
function nameWithBadge(doc: Document, label: string, pro: boolean): DocumentFragment {
  const f = doc.createDocumentFragment()
  f.appendChild(doc.createTextNode(label))
  if (pro) proBadge(f)
  return f
}

/** Settings → Pro: what is free, what each Pro feature does, its free uses left, the plans, and the account. */
export function renderProTab(c: HTMLElement, plugin: OctavoPlugin, redraw: () => void) {
  const cloud = plugin.cloud
  c.createEl('p', { cls: 'setting-item-description octavo-pro-intro', text: 'Everything that runs on your device is free. Pro features run on our servers, so they cost money to run. Each one can be tried 4 times free.' })
  const rows = c.createDiv({ cls: 'octavo-pro-rows' })
  const drawRows = () => {
    rows.empty()
    const me = cloud.me
    const tier = cloud.signedIn ? cloud.ent?.tier ?? me?.tier ?? 'free' : undefined
    for (const r of ROWS) {
      const included = unlocks(tier, r.f)
      const set = new Setting(rows).setName(nameWithBadge(c.doc, PRO_FEATURES[r.f].title, !included)).setDesc(r.desc)
      set.settingEl.addClass('octavo-pro-row')
      if (r.free) set.descEl.createDiv({ cls: 'octavo-pro-free', text: `✓ ${r.free}` })
      const right = set.controlEl.createDiv({ cls: 'octavo-pro-count' })
      if (r.f === 'ai' && me && !me.aiForSale) right.setText('Coming soon')
      else if (included) right.setText('Included in your plan')
      else {
        // signed out: nothing counted yet; no tries offered for this account (or an older server): the plan is needed
        const limit = me?.trials?.limit ?? 4
        const left = triesLeft(cloud.signedIn, me?.trials, r.f)
        if (left === null) right.setText('Needs a plan')
        else { meterEl(right, left, limit); right.createDiv({ text: rowLine(r.f, left, limit) }) }
      }
      if (r.f === 'library') set.addButton(b => b.setButtonText('Browse').onClick(() => void plugin.cloudLibrary()))
      if (r.f === 'inbox' && me?.inbox) {
        set.descEl.createDiv({ cls: 'octavo-pro-inbox', text: `Your address: ${me.inbox}` })
        set.addButton(b => b.setButtonText('Copy address').onClick(() => void navigator.clipboard.writeText(me.inbox!).then(() => new Notice('Inbox address copied'))))
      }
      if (r.f === 'koreader' && cloud.signedIn) set.addButton(b => b.setButtonText('Set sync password').onClick(() => void plugin.koreaderPassword()))
    }
  }
  drawRows()
  const plans = settingsSection(c, 'Plans')
  cloud.renderAccount(plans, redraw, drawRows)
  new Setting(plans).setName('Pro tips in the reader').setDesc('A small, dismissible hint at most once per book: a book over Obsidian Sync’s 5 MB limit, a scanned PDF, or read aloud with the system voice.')
    .addToggle(t => t.setValue(plugin.settings.cloudPrompts).onChange(v => { plugin.settings.cloudPrompts = v; void plugin.saveSettings() }))
  cloud.renderTools(settingsSection(c, 'Account'), redraw)
}
