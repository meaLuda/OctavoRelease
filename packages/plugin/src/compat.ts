import { ConfirmationModal, requireApiVersion, Setting, SettingGroup, type App, type Plugin } from 'obsidian'
import { ConfirmModal } from './library/filterUi'
import { destructive } from './platform'

/**
 * Newer Obsidian APIs, each used only where the running app has it (minAppVersion stays 1.10.0), with the old way
 * kept for older apps.
 */

/** Asks before something that can't be undone: Obsidian's own confirmation dialog on 1.13+, Octavo's before that. */
export function askToConfirm(app: App, heading: string, message: string, yes: string): Promise<boolean> {
  // written as `if (requireApiVersion(…)) { … }`: the directory's scanner doesn't count an early exit as a guard
  if (requireApiVersion('1.13.0')) {
    return new Promise(resolve => {
      let chosen = false
      const m = new ConfirmationModal(app)
      m.setTitle(heading)
      m.setContent(message)
      m.addButton(b => destructive(b).setButtonText(yes).onClick(() => { chosen = true }))
      m.addCancelButton()
      const onClose = m.onClose.bind(m)
      m.onClose = () => { onClose(); resolve(chosen) }
      m.open()
    })
  }
  return new ConfirmModal(app, heading, message, yes).result()
}

/** A settings section: an Obsidian setting group on 1.11+, a heading row before that. Returns where its settings go. */
export function settingsSection(containerEl: HTMLElement, heading: string): HTMLElement {
  if (requireApiVersion('1.11.0')) return new SettingGroup(containerEl).setHeading(heading).listEl
  new Setting(containerEl).setName(heading).setHeading()
  return containerEl
}

/**
 * Shows `rating` as a number in Properties (Obsidian 1.16+, while Octavo is on). A vault where the reader already gave
 * `rating` another type keeps theirs.
 */
export async function registerRatingType(plugin: Plugin): Promise<void> {
  const p = plugin as Plugin & { registerPropertyType?: (name: string, type: string) => void }
  const register = requireApiVersion('1.16.0') ? p.registerPropertyType?.bind(p) : undefined
  if (!register) return
  let theirs: unknown
  try {
    const types = JSON.parse(await p.app.vault.adapter.read(`${p.app.vault.configDir}/types.json`)) as { types?: Record<string, unknown> }
    theirs = Object.entries(types.types ?? {}).find(([k]) => k.toLowerCase() === 'rating')?.[1]
  } catch { /* no types file yet */ }
  if (theirs && theirs !== 'number') return
  register('rating', 'number')
}
