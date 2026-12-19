/**
 * Mirror mode: book notes follow moves made inside Obsidian. Nothing moves while Obsidian is still renaming (its own
 * rename and the link updates after it): a notes folder renamed from inside the rename event made Obsidian's rename
 * fail with "Destination file already exists!". A renamed folder moves its notes folder once, a moment later; the
 * per-file rename events for the books inside it then change nothing, because the folder move already took their notes.
 */
export interface MirrorDeps {
  delay: (fn: () => void, ms: number) => void
  now: () => number
  /** The notes folder that follows a renamed book folder, or null (see notesFolderRename). */
  plan: (oldFolder: string, newFolder: string) => { from: string; to: string } | null
  moveFolder: (from: string, to: string) => Promise<unknown>
  moveNote: (oldBook: string, newBook: string) => Promise<unknown>
  log: (e: unknown) => void
}

const FOLDER_DELAY_MS = 1500
const BOOK_DELAY_MS = 2000
/** How long after a folder rename its books' own rename events count as part of it. */
const FOLDER_WINDOW_MS = 10_000

export class MirrorMoves {
  private folders: Array<{ old: string; until: number }> = []
  constructor(private d: MirrorDeps) {}

  folderRenamed(oldPath: string, newPath: string): void {
    const now = this.d.now()
    this.folders = [...this.folders.filter(f => f.until > now), { old: oldPath, until: now + FOLDER_WINDOW_MS }]
    const move = this.d.plan(oldPath, newPath)
    if (move) this.d.delay(() => void this.d.moveFolder(move.from, move.to).catch(e => this.d.log(e)), FOLDER_DELAY_MS)
  }

  bookRenamed(oldPath: string, newPath: string): void {
    const now = this.d.now()
    if (this.folders.some(f => f.until > now && oldPath.startsWith(`${f.old}/`))) return
    this.d.delay(() => void this.d.moveNote(oldPath, newPath).catch(e => this.d.log(e)), BOOK_DELAY_MS)
  }
}
