/**
 * The selection menu's actions, in one table: the popover (EPUB and PDF) draws from it, Simple mode picks four of
 * them, and the Pro badge is shown on the ones marked `pro` when they would run on Octavo AI (no key of the reader's own).
 */
export type ActionId =
  | 'note' | 'tags' | 'copyLink' | 'copyAs' | 'define' | 'think' | 'ask' | 'summarise' | 'speak' | 'translate'
  | 'card' | 'blank' | 'permanent' | 'openInNote' | 'remove'

/** basic: reading and note-taking; ai: needs an AI (own key or Octavo AI); study: Think with, cards, permanent notes. */
export type ActionKind = 'basic' | 'ai' | 'study'

export interface ActionDef {
  id: ActionId
  label: string
  icon: string
  kind: ActionKind
  /** Uses a paid service: 'ai' on Octavo AI (no key of the reader's own), 'tts' when natural voices are picked. */
  pro?: 'ai' | 'tts'
}

/** In the order of the agreed design (v7): fresh selection ends with Think with; a highlight adds Blank word and Permanent note. */
export const ACTIONS: readonly ActionDef[] = [
  { id: 'note', label: 'Note', icon: 'sticky-note', kind: 'basic' },
  { id: 'tags', label: 'Tags', icon: 'tag', kind: 'basic' },
  { id: 'copyLink', label: 'Copy link', icon: 'link', kind: 'basic' },
  { id: 'copyAs', label: 'Copy as…', icon: 'clipboard-copy', kind: 'basic' },
  { id: 'define', label: 'Define', icon: 'book-a', kind: 'basic' },
  { id: 'ask', label: 'Ask', icon: 'sparkles', kind: 'ai', pro: 'ai' },
  { id: 'summarise', label: 'Summarise', icon: 'list', kind: 'ai', pro: 'ai' },
  { id: 'speak', label: 'Speak', icon: 'volume-2', kind: 'basic', pro: 'tts' },
  { id: 'translate', label: 'Translate', icon: 'languages', kind: 'ai', pro: 'ai' },
  { id: 'card', label: 'Quote card', icon: 'image', kind: 'basic' },
  { id: 'think', label: 'Think with', icon: 'lightbulb', kind: 'study' },
  { id: 'blank', label: 'Blank word', icon: 'layers', kind: 'study' },
  { id: 'permanent', label: 'Permanent note', icon: 'pen-line', kind: 'study' },
  { id: 'openInNote', label: 'In note', icon: 'file-text', kind: 'basic' },
  { id: 'remove', label: 'Remove', icon: 'trash-2', kind: 'basic' },
]

const BY_ID = new Map(ACTIONS.map(a => [a.id, a]))
export const actionById = (id: string): ActionDef | undefined => BY_ID.get(id as ActionId)

/**
 * Which of the available actions go in the menu and which in More. Simple mode off: all of them, in table order.
 * Simple mode on (design v7, screen 7): the four chosen, in the reader's order and skipping any not available here,
 * then More with every other action in table order (AI ones keep their Pro badge).
 */
export function splitActions(available: readonly string[], simple: { on: boolean; four: readonly string[] }): { main: ActionId[]; more: ActionId[] } {
  const have = ACTIONS.map(a => a.id).filter(id => available.includes(id))
  if (!simple.on) return { main: have, more: [] }
  const main = simple.four.filter((id): id is ActionId => have.includes(id as ActionId))
  return { main, more: have.filter(id => !main.includes(id)) }
}
