/** In-app Octavo Cloud hints: pure "show at most once per book" logic (unit-tested; no Obsidian imports). */

export type PromptKind = 'big' | 'scan' | 'voice'

/** Obsidian Sync Standard's per-file limit. */
export const SYNC_LIMIT_BYTES = 5 * 1024 * 1024
/** Keep the remembered list bounded; the oldest entries fall off. */
export const MAX_SEEN = 500

export interface PromptSettings { cloudPrompts: boolean; promptsSeen: string[] }

export interface PromptContext {
  /** File size in bytes (the vault copy; a cloud placeholder is tiny). */
  size?: number
  /** The file is already a cloud placeholder. */
  isStub?: boolean
  /** Read-aloud is about to use the system voice. */
  systemVoice?: boolean
}

export const promptKey = (kind: PromptKind, bookId: string) => `${kind}:${bookId}`

export function shouldPrompt(s: PromptSettings, kind: PromptKind, bookId: string, ctx: PromptContext = {}): boolean {
  if (!s.cloudPrompts || !bookId) return false
  if (s.promptsSeen.includes(promptKey(kind, bookId))) return false
  if (kind === 'big') return !ctx.isStub && (ctx.size ?? 0) > SYNC_LIMIT_BYTES
  if (kind === 'voice') return ctx.systemVoice === true
  return true
}

/** Records a prompt as shown; returns the new list (deduplicated, bounded). */
export function markPrompted(seen: string[], kind: PromptKind, bookId: string): string[] {
  const key = promptKey(kind, bookId)
  const next = seen.filter(k => k !== key)
  next.push(key)
  return next.length > MAX_SEEN ? next.slice(next.length - MAX_SEEN) : next
}

export interface PromptCopy { text: string; action: string; pro: boolean }

/**
 * Banner text and its action. Everyone gets the action itself (Pro features can be tried 4 times free); `pro` shows
 * the badge when the reader's plan does not include it.
 */
export function promptCopy(kind: PromptKind, included: boolean, _isStub = false): PromptCopy {
  const pro = !included
  if (kind === 'big') return { text: 'Over Obsidian Sync\'s 5 MB limit? Keep this book in your Cloud library.', action: 'Move to Octavo Cloud', pro }
  if (kind === 'scan') return { text: 'This looks like a scan. Make it searchable with OCR.', action: 'Make searchable (OCR)', pro }
  return included
    ? { text: 'Natural voices are included in your plan.', action: 'Use natural voices', pro }
    : { text: 'Natural voices read the book more clearly than system voices.', action: 'Use natural voices', pro }
}
