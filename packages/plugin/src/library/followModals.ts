import { App, Modal, Notice, Setting, TFile, TFolder, normalizePath } from 'obsidian'
import type OctavoPlugin from '../main'
import { isBookFile } from './BookLibrary'
import { closestBook, planReorganize, type NoteMove } from './follow'
import { cleanBookName } from '@octavo/shared'

/** "Reorganize book notes": every move listed first, ticked; nothing moves until confirmed (design v7, screen 5). */
export class ReorganizeModal extends Modal {
  constructor(app: App, private plugin: OctavoPlugin) { super(app) }

  onOpen() {
    const s = this.plugin.settings
    const notesFolder = normalizePath(s.booksFolder || 'Books')
    const plan = planReorganize(this.plugin.library.notesWithBooks(), s.notes.layout, notesFolder, s.library.folders, p => !!this.app.vault.getAbstractFileByPath(p))
    this.setTitle('Reorganize book notes')
    const c = this.contentEl
    c.addClass('octavo-moves')
    if (!plan.moves.length) {
      c.createEl('p', { cls: 'setting-item-description', text: s.notes.layout === 'mirror' ? 'Every book note is already next to its book’s folder. Nothing to move.' : `All book notes are in ${notesFolder}/. Nothing to move.` })
      if (plan.clashes.length) this.clashes(plan.clashes)
      new Setting(c).addButton(b => b.setButtonText('Close').onClick(() => this.close()))
      return
    }
    const n = plan.moves.length
    c.createEl('p', { cls: 'setting-item-description', text: `${n} note${n === 1 ? '' : 's'} will move to match ${s.notes.layout === 'mirror' ? 'their book’s folder' : 'the book notes folder'}. Nothing moves until you confirm.` })
    const chosen = new Set(plan.moves)
    const list = c.createDiv({ cls: 'octavo-moves-list' })
    for (const m of plan.moves) {
      const row = list.createEl('label', { cls: 'octavo-move' })
      const cb = row.createEl('input', { attr: { type: 'checkbox', 'aria-label': `Move ${m.from}` } })
      cb.checked = true
      const text = row.createDiv()
      text.createDiv({ cls: 'octavo-path', text: m.from })
      const to = text.createDiv({ cls: 'octavo-move-to' })
      to.appendText('↓ to ')
      to.createSpan({ cls: 'octavo-path', text: `${m.to.slice(0, m.to.lastIndexOf('/'))}/` })
      cb.onchange = () => { if (cb.checked) chosen.add(m); else chosen.delete(m); go.setButtonText(`Move ${chosen.size} note${chosen.size === 1 ? '' : 's'}`); go.setDisabled(!chosen.size) }
    }
    if (plan.clashes.length) this.clashes(plan.clashes)
    c.createEl('p', { cls: 'setting-item-description', text: 'Moved with Obsidian’s own rename, so links to these notes stay correct. Notes you placed yourself are left alone.' })
    let go!: import('obsidian').ButtonComponent
    new Setting(c)
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(b => { go = b.setButtonText(`Move ${n} note${n === 1 ? '' : 's'}`).setCta().onClick(async () => { this.close(); await this.move([...chosen]) }) })
  }

  private clashes(list: NoteMove[]) {
    const d = this.contentEl.createEl('details', { cls: 'octavo-moves-clash' })
    d.createEl('summary', { text: `${list.length} note${list.length === 1 ? '' : 's'} can’t move: a note with that name is already there` })
    for (const m of list) d.createDiv({ cls: 'octavo-path', text: `${m.from} → ${m.to}` })
  }

  private async move(moves: NoteMove[]) {
    let n = 0
    const failed: string[] = []
    for (const m of moves) {
      const f = this.app.vault.getAbstractFileByPath(m.from)
      if (!(f instanceof TFile) || this.app.vault.getAbstractFileByPath(m.to)) { failed.push(m.from); continue }
      try {
        await this.plugin.library.ensureFolder(m.to.slice(0, m.to.lastIndexOf('/')))
        await this.app.fileManager.renameFile(f, m.to)
        n++
      } catch (e) { failed.push(`${m.from} (${(e as Error).message})`) }
    }
    new Notice(`Moved ${n} book note${n === 1 ? '' : 's'}.${failed.length ? ` Not moved: ${failed.join(', ')}.` : ''}`, failed.length ? 0 : undefined)
  }

  onClose() { this.contentEl.empty() }
}

/** "Find missing books": notes whose book can't be found, each with the closest match to reconnect it to. */
export class MissingBooksModal extends Modal {
  constructor(app: App, private plugin: OctavoPlugin) { super(app) }

  onOpen() {
    this.setTitle('Find missing books')
    const c = this.contentEl
    const missing = this.plugin.library.missingBooks()
    if (!missing.length) {
      c.createEl('p', { cls: 'setting-item-description', text: 'Every book note finds its book.' })
      return
    }
    c.createEl('p', { cls: 'setting-item-description', text: `${missing.length} book note${missing.length === 1 ? '' : 's'} can’t find ${missing.length === 1 ? 'its' : 'their'} book. Reconnect one to the closest match, or open the note.` })
    const books = this.app.vault.getFiles().filter(isBookFile).filter(b => !this.plugin.library.noteFor(b))
      .map(b => ({ path: b.path, title: cleanBookName(b.name).title || b.basename, file: b }))
    for (const m of missing) {
      const best = closestBook(m.title, books)
      const row = new Setting(c).setName(m.title).setDesc(best ? `Closest match: ${best.path}` : 'No close match in the vault.')
      if (best) row.addButton(b => b.setButtonText('Reconnect').setCta().onClick(async () => {
        await this.plugin.library.reconnect(best.file, m.note)
        this.plugin.library.reindex()
        row.settingEl.remove()
      }))
      row.addButton(b => b.setButtonText('Open note').onClick(() => { void this.app.workspace.getLeaf('tab').openFile(m.note); this.close() }))
    }
  }

  onClose() { this.contentEl.empty() }
}

/** A renamed book folder in mirror mode: its notes folder is renamed once, before the per-book moves. */
export async function renameNotesFolder(app: App, from: string, to: string): Promise<boolean> {
  const f = app.vault.getAbstractFileByPath(from)
  if (!(f instanceof TFolder) || app.vault.getAbstractFileByPath(to)) return false
  await app.fileManager.renameFile(f, to)
  return true
}
