/**
 * Things that belong to a highlight in its book note, written after it as their own blocks (a blank line apart), so a
 * highlight can be edited without touching them:
 *
 *   > [!octavo-think]- Inversion: what would make this fail?      ← Think with: questions, answers on A: lines
 *   > 1. When would appealing to self-interest not get you your dinner?
 *   >    A: When the other person has nothing to gain.
 *   >
 *   > [About this method](https://untools.co/inversion) %%octavo-think:{"for":"k3j2","m":"inversion"}%%
 *
 *   Permanent note: [[Notes/Trade runs on…|Trade runs on…]] %%octavo-for:k3j2%%
 *
 * They are found by their markers (`%%octavo-think:{"for":…}%%`, `%%octavo-for:<id>%%`), never by position, and the
 * highlight they belong to by its `^oct-<id>` block id. Answers go on `A:` lines because an empty `-` under a
 * numbered question can turn it into a heading in Markdown.
 */

export interface ThinkQuestion { q: string; a: string }
export interface ThinkBlock {
  /** the highlight id */
  for: string
  method: string
  title: string
  questions: ThinkQuestion[]
  /** "About this method" link */
  about?: string
  /** [start, end) in the note */
  lines: [number, number]
}

export interface Attachment { kind: 'think' | 'link'; for: string; method?: string; lines: [number, number] }

const THINK_HEAD_RE = /^> \[!octavo-think\]([+-]?)\s?([^\n]*)$/
const THINK_META_RE = /%%octavo-think:(\{[^\n]*\})%%/
const FOR_RE = /%%octavo-for:([A-Za-z0-9_-]+)%%/
const CALLOUT_HEAD_RE = /^> \[!/

const clean = (s: string) => s.replace(/[\r\n\u2028\u2029]+/g, ' ').trim()

export function renderThink(t: Omit<ThinkBlock, 'lines'>, folded = true): string {
  const lines = [`> [!octavo-think]${folded ? '-' : ''} ${clean(t.title)}`.trimEnd()]
  t.questions.forEach((x, i) => {
    lines.push(`> ${i + 1}. ${clean(x.q)}`)
    // an answer over several lines keeps them: the first after "A:", the rest indented under it
    const parts = x.a.split('\n').map(l => clean(l)).filter(Boolean)
    lines.push(`>    A:${parts.length ? ` ${parts[0]}` : ''}`)
    for (const more of parts.slice(1)) lines.push(`>       ${more}`)
  })
  lines.push('>')
  const meta = `%%octavo-think:${JSON.stringify({ for: t.for, m: t.method }).replace(/%%/g, '%\\u0025')}%%`
  lines.push(`> ${t.about ? `[About this method](${t.about}) ` : ''}${meta}`)
  return lines.join('\n')
}

/** The line a permanent note leaves under its highlight. */
export function permanentLinkLine(notePath: string, title: string, highlightId: string): string {
  return `Permanent note: [[${notePath}|${clean(title).replace(/[|\]]/g, ' ')}]] %%octavo-for:${highlightId}%%`
}

export function parseThinks(markdown: string): ThinkBlock[] {
  const lines = markdown.split('\n')
  const out: ThinkBlock[] = []
  for (let i = 0; i < lines.length; i++) {
    const head = THINK_HEAD_RE.exec(lines[i]!)
    if (!head) continue
    let j = i + 1
    while (j < lines.length && lines[j]!.startsWith('>') && !CALLOUT_HEAD_RE.test(lines[j]!)) j++
    const body = lines.slice(i + 1, j).map(l => l.replace(/^> ?/, ''))
    const metaIdx = body.findIndex(l => THINK_META_RE.test(l))
    if (metaIdx < 0) continue
    let meta: { for?: string; m?: string }
    try { meta = JSON.parse(THINK_META_RE.exec(body[metaIdx]!)![1]!) } catch { continue }
    if (!meta.for) continue
    const questions: ThinkQuestion[] = []
    let inAnswer = false
    for (const l of body.slice(0, metaIdx)) {
      const q = /^\d+\.\s+(.*)$/.exec(l)
      if (q) { questions.push({ q: q[1]!.trim(), a: '' }); inAnswer = false; continue }
      const a = /^\s+A:\s?(.*)$/.exec(l)
      if (a && questions.length) { questions[questions.length - 1]!.a = a[1]!.trim(); inAnswer = true; continue }
      // an answer that runs onto more (indented) lines
      const more = /^\s+(\S.*)$/.exec(l)
      if (more && inAnswer && questions.length) { const last = questions[questions.length - 1]!; last.a = last.a ? `${last.a}\n${more[1]!.trim()}` : more[1]!.trim() }
      else if (!l.trim()) inAnswer = false
    }
    const about = /\[About this method\]\(([^)\s]+)\)/.exec(body[metaIdx]!)?.[1]
    out.push({ for: meta.for, method: meta.m ?? '', title: head[2]!.trim(), questions, ...(about ? { about } : {}), lines: [i, i + 1 + metaIdx + 1] })
    i += metaIdx + 1
  }
  return out
}

/** Every attachment in the note, or only the ones of one highlight, in note order. */
export function findAttachments(markdown: string, highlightId?: string): Attachment[] {
  const out: Attachment[] = parseThinks(markdown).map(t => ({ kind: 'think' as const, for: t.for, method: t.method, lines: t.lines }))
  markdown.split('\n').forEach((l, k) => {
    const m = FOR_RE.exec(l)
    if (m && !l.startsWith('>')) out.push({ kind: 'link', for: m[1]!, lines: [k, k + 1] })
  })
  return out.filter(a => !highlightId || a.for === highlightId).sort((a, b) => a.lines[0] - b.lines[0])
}

/** What would be lost if the highlight's attachments went: Octavo asks first when answers or a permanent note link exist. */
export function attachmentsOf(markdown: string, highlightId: string): { think: number; answered: boolean; permanent: boolean } {
  const thinks = parseThinks(markdown).filter(t => t.for === highlightId)
  return {
    think: thinks.length,
    answered: thinks.some(t => t.questions.some(q => q.a.trim())),
    permanent: findAttachments(markdown, highlightId).some(a => a.kind === 'link'),
  }
}

/** The line after a highlight's block (its meta line ends with `^oct-<id>`), or -1. */
function highlightEnd(lines: string[], id: string): number {
  const k = lines.findIndex(l => l.startsWith('>') && l.includes('%%octavo:') && l.trimEnd().endsWith(`^oct-${id}`))
  return k < 0 ? -1 : k + 1
}

/** Adds a block after the highlight and the attachments it already has, one blank line apart. Unchanged if the highlight is missing. */
export function insertAttachment(markdown: string, highlightId: string, block: string): string {
  const lines = markdown.split('\n')
  let end = highlightEnd(lines, highlightId)
  if (end < 0) return markdown
  const mine = findAttachments(markdown, highlightId)
  for (;;) {
    let k = end
    while (k < lines.length && lines[k]!.trim() === '') k++
    const next = mine.find(a => a.lines[0] === k)
    if (!next) break
    end = next.lines[1]
  }
  const insert = ['', ...block.split('\n')]
  if (end < lines.length && lines[end]!.trim() !== '') insert.push('')
  lines.splice(end, 0, ...insert)
  return lines.join('\n')
}

/**
 * Adds a Think with block for a method the highlight doesn't have yet. A block that is already there is left exactly
 * as it is (it may hold the reader's answers): `added` says which happened.
 */
export function addThink(markdown: string, t: Omit<ThinkBlock, 'lines'>): { md: string; added: boolean } {
  if (parseThinks(markdown).some(x => x.for === t.for && x.method === t.method)) return { md: markdown, added: false }
  return { md: insertAttachment(markdown, t.for, renderThink(t)), added: true }
}

/** Writes a Think with block: replaces the one for the same highlight and method, or adds it after the highlight. */
export function upsertThink(markdown: string, t: Omit<ThinkBlock, 'lines'>): string {
  const block = renderThink(t)
  const existing = parseThinks(markdown).find(x => x.for === t.for && x.method === t.method)
  if (!existing) return insertAttachment(markdown, t.for, block)
  const lines = markdown.split('\n')
  lines.splice(existing.lines[0], existing.lines[1] - existing.lines[0], ...block.split('\n'))
  return lines.join('\n')
}

/** Removes a highlight's attachments (each with the blank line before it). The permanent note file itself is never touched. */
export function removeAttachments(markdown: string, highlightId: string): string {
  const lines = markdown.split('\n')
  for (const a of findAttachments(markdown, highlightId).reverse()) {
    let [s, e] = a.lines
    if (s > 0 && lines[s - 1]!.trim() === '') s--
    else if (lines[e]?.trim() === '') e++
    lines.splice(s, e - s)
  }
  return lines.join('\n')
}
