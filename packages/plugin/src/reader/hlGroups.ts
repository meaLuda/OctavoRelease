/** The reader's Highlights panel grouped by chapter (the book note keeps its own format). */
export const chapterOfLabel = (label: string | undefined): string => {
  const first = (label ?? '').split(' · ')[0].trim()
  return /^p\.\s*\S+$/.test(first) ? '' : first
}

/** Consecutive highlights of one chapter, in the order given (book order). */
export function chapterGroups<T extends { label?: string }>(items: T[]): Array<{ chapter: string; items: T[] }> {
  const out: Array<{ chapter: string; items: T[] }> = []
  for (const h of items) {
    const ch = chapterOfLabel(h.label) || 'Other highlights'
    const last = out[out.length - 1]
    if (last && last.chapter === ch) last.items.push(h)
    else out.push({ chapter: ch, items: [h] })
  }
  return out
}
