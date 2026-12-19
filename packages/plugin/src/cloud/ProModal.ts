import { App, Modal, Setting, setIcon } from 'obsidian'
import { signInCard, upgradeCard, type ProFeature } from './pro'
import { meterEl, proBadge } from './proUi'

export type ProChoice = 'sign-in' | 'buy' | 'free' | 'close'

/**
 * The card a Pro feature shows when it can't go ahead (design v7, screens 2 and 9): signed out → "Try … free" and
 * Sign in; tries used up or not offered → what the plan keeps on, the free way when there is one, and the plan.
 */
export class ProModal extends Modal {
  private choice: ProChoice = 'close'
  private done: (c: ProChoice) => void = () => {}
  constructor(app: App, private f: ProFeature, private kind: 'sign-in' | 'trial-ended' | 'not-in-plan') { super(app) }

  result(): Promise<ProChoice> { return new Promise(res => { this.done = res; this.open() }) }

  onOpen() {
    const c = this.contentEl
    c.addClass('octavo-pro-card')
    const pick = (x: ProChoice) => { this.choice = x; this.close() }
    if (this.kind === 'sign-in') {
      const card = signInCard(this.f)
      const h = c.createEl('h3')
      setIcon(h.createSpan({ cls: 'octavo-pro-card-icon' }), 'sparkles')
      h.appendText(card.title)
      proBadge(h)
      const m = c.createDiv({ cls: 'octavo-pro-card-meter' })
      meterEl(m, 4)
      m.createSpan({ text: '4 of 4 free uses left' })
      c.createEl('p', { cls: 'setting-item-description', text: card.body })
      new Setting(c)
        .addButton(b => b.setButtonText('Not now').onClick(() => pick('close')))
        .addButton(b => b.setButtonText('Sign in').setCta().onClick(() => pick('sign-in')))
      return
    }
    const card = upgradeCard(this.f, this.kind)
    const h = c.createEl('h3')
    setIcon(h.createSpan({ cls: 'octavo-pro-card-icon' }), 'sparkles')
    h.appendText(card.title)
    if (this.kind === 'trial-ended') { const m = c.createDiv({ cls: 'octavo-pro-card-meter' }); meterEl(m, 0); m.createSpan({ text: 'No free uses left' }) }
    c.createEl('p', { cls: 'setting-item-description', text: card.body })
    if (card.free) {
      const f = c.createDiv({ cls: 'octavo-pro-card-free' })
      f.createDiv({ text: card.free.text })
    }
    const row = new Setting(c).addButton(b => b.setButtonText('Not now').onClick(() => pick('close')))
    if (card.free) row.addButton(b => b.setButtonText(card.free!.label).onClick(() => pick('free')))
    row.addButton(b => b.setButtonText(card.primary.label).setCta().onClick(() => pick('buy')))
  }

  onClose() { this.contentEl.empty(); this.done(this.choice) }
}
