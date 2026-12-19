import type { SmartCollection } from './organise'

/**
 * Library settings kept by book path (pins, the Up next order, hidden books, Continue reading dismissals) and by
 * folder path (the scanned folders, folder filters in smart collections, folder shelves), carried over when a book or
 * a folder is renamed. Obsidian sends one event for a renamed folder and then one per file inside it: the folder event
 * moves everything under it at once, so the file events find nothing left and settings are saved once.
 */
export interface PathKeyed {
  folders: string[]
  hidden: string[]
  pinned: string[]
  upNext: string[]
  continueDismissed?: Record<string, number>
  smart: SmartCollection[]
}

/** The new path of `p` after `from` became `to`: the file itself, or anything under a renamed folder. */
export function movedPath(p: string, from: string, to: string, folder: boolean): string {
  if (p === from) return to
  if (folder && p.startsWith(`${from}/`)) return to + p.slice(from.length)
  return p
}

export function renamePathKeys<T extends PathKeyed>(lib: T, from: string, to: string, folder: boolean): { lib: T; changed: boolean } {
  let changed = false
  const move = (p: string) => { const q = movedPath(p, from, to, folder); if (q !== p) changed = true; return q }
  const out: T = { ...lib, hidden: lib.hidden.map(move), pinned: lib.pinned.map(move), upNext: lib.upNext.map(move) }
  if (lib.continueDismissed) out.continueDismissed = Object.fromEntries(Object.entries(lib.continueDismissed).map(([k, v]) => [move(k), v]))
  if (folder) {
    out.folders = lib.folders.map(move)
    out.smart = lib.smart.map(s => (s.filter.folders.some(f => movedPath(f, from, to, true) !== f) ? { ...s, filter: { ...s.filter, folders: s.filter.folders.map(move) } } : s))
  }
  return { lib: changed ? out : lib, changed }
}

/** A folder shelf key (`f:<path>`) after a folder rename; other shelf keys are returned as they are. */
export function renameShelfKey(key: string, from: string, to: string): string {
  return key.startsWith('f:') ? `f:${movedPath(key.slice(2), from, to, true)}` : key
}
