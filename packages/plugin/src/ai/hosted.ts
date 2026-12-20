/**
 * Octavo AI (hosted, Cloud + AI) request shaping, the prompts used with your own key for the same features,
 * flashcard parsing and the Spaced Repetition cards writer. Pure: no Obsidian imports, unit-tested.
 */

export type AiFeature = 'explain' | 'summarise' | 'chapter' | 'ask' | 'flashcards' | 'translate' | 'recap' | 'questions' | 'think'
export interface Card { q: string; a: string }

export interface ExplainInput { text: string; context?: string; bookTitle?: string }
export interface SummariseInput { text: string }
export interface ChapterInput { text: string; title?: string }
export interface AskInput { question: string; passages: string[]; position?: number | string; bookTitle?: string }
export interface FlashcardsInput { highlights: Array<string | { text: string; note?: string }>; bookTitle?: string }
export interface TranslateInput { text: string; to: string }
/** "Story so far": only what the reader has passed (summaries, highlights, the pages just before their place). */
export interface RecapInput { bookTitle?: string; position?: number | string; summaries?: string[]; highlights?: string[]; recent: string }
/** Chapter study: questions to read for, from the chapter text. */
export interface QuestionsInput { text: string; title?: string; bookTitle?: string }
/** Think with, "Ask me": the passage, the method, the exchanges so far and the session (one free try per session). */
export interface ThinkInput { passage: string; method?: string; history: Array<{ q: string; a: string }>; session: string; bookTitle?: string }
export type AiInput = ExplainInput | SummariseInput | ChapterInput | AskInput | FlashcardsInput | TranslateInput | RecapInput | QuestionsInput | ThinkInput

/** Server reply for POST /v1/ai/:feature. */
export interface HostedReply { text?: string; cards?: Card[]; questions?: string[]; reply?: string; done?: boolean; provider: string; cached: boolean; creditsLeft: number; truncated?: boolean }

/** Input caps (characters), matching the server's, so we never send more than it will read. */
export const INPUT_CAPS: Record<AiFeature, number> = { explain: 4_000, summarise: 20_000, chapter: 120_000, ask: 16_000, flashcards: 8_000, translate: 6_000, recap: 24_000, questions: 32_000, think: 8_000 }
/** The server keeps the passage of a Think with session to this many characters. */
export const THINK_PASSAGE = 3_000

/** The request for Octavo AI. `allowFallback: false` keeps DeepSeek (servers in China) out of the route entirely. */
export function hostedRequest(feature: AiFeature, input: AiInput, allowFallback: boolean): { path: string; method: 'POST'; body: string } {
  const cap = INPUT_CAPS[feature]
  const clip = (s: string | undefined, n = cap) => (s ?? '').slice(0, n)
  let body: Record<string, unknown>
  switch (feature) {
    case 'explain': { const i = input as ExplainInput; const text = clip(i.text); body = { text, context: clip(i.context, Math.max(0, cap - text.length)), bookTitle: i.bookTitle }; break }
    case 'summarise': body = { text: clip((input as SummariseInput).text) }; break
    case 'chapter': { const i = input as ChapterInput; body = { text: clip(i.text), title: i.title }; break }
    case 'ask': { const i = input as AskInput; body = { question: clip(i.question, 1_000), passages: budget(i.passages, cap), position: i.position, bookTitle: i.bookTitle }; break }
    case 'flashcards': { const i = input as FlashcardsInput; body = { highlights: budgetHighlights(i.highlights, cap), bookTitle: i.bookTitle }; break }
    case 'translate': { const i = input as TranslateInput; body = { text: clip(i.text), to: clip(i.to, 60) }; break }
    case 'recap': { const i = input as RecapInput; body = { ...recapParts(i), bookTitle: i.bookTitle, position: i.position }; break }
    case 'questions': { const i = input as QuestionsInput; body = { text: clip(i.text), title: i.title, bookTitle: i.bookTitle }; break }
    case 'think': { const i = input as ThinkInput; body = { passage: clip(i.passage, THINK_PASSAGE), method: i.method, history: i.history, session: i.session, bookTitle: i.bookTitle }; break }
  }
  return { path: `/v1/ai/${feature}`, method: 'POST', body: JSON.stringify({ ...body, allowFallback }) }
}

/** Recap input within its cap: the recent pages first (they matter most), then summaries, then highlights. */
export function recapParts(i: RecapInput): { recent: string; summaries: string[]; highlights: string[] } {
  const cap = INPUT_CAPS.recap
  // the end of the recent text is where the reader stopped: keep the end
  const recent = i.recent.length > cap / 2 ? i.recent.slice(i.recent.length - cap / 2) : i.recent
  const summaries = budget(i.summaries ?? [], Math.floor((cap - recent.length) * 0.6))
  const used = recent.length + summaries.reduce((a, s) => a + s.length, 0)
  const highlights = budget((i.highlights ?? []).slice(-40), cap - used)
  return { recent, summaries, highlights }
}

function budget(list: string[], cap: number): string[] {
  const out: string[] = []
  let left = cap
  for (const s of list) { if (left <= 0 || !s) continue; const t = s.slice(0, left); out.push(t); left -= t.length }
  return out
}
function budgetHighlights(list: FlashcardsInput['highlights'], cap: number): Array<{ text: string; note?: string }> {
  const out: Array<{ text: string; note?: string }> = []
  let left = cap
  for (const h of list.slice(0, 60)) {
    const text = (typeof h === 'string' ? h : h.text).trim(), note = typeof h === 'string' ? undefined : h.note?.trim() || undefined
    if (!text || left <= 0) continue
    const t = text.slice(0, left)
    out.push(note ? { text: t, note: note.slice(0, 300) } : { text: t })
    left -= t.length
  }
  return out
}

/** One line under a hosted answer: credits left, and when the fallback or the cache answered. */
export function hostedFooter(r: Pick<HostedReply, 'provider' | 'cached' | 'creditsLeft' | 'truncated'>): string {
  const parts = [`Octavo AI · ${r.creditsLeft} credit${r.creditsLeft === 1 ? '' : 's'} left this month`]
  if (r.cached) parts.push('saved answer, no credits used')
  if (r.provider?.includes('deepseek')) parts.push('answered by the DeepSeek fallback')
  if (r.truncated) parts.push('long text was shortened')
  return `*${parts.join(' · ')}*`
}

// ───────────── prompts for your own key (same features, one user message) ─────────────

const pct = (p: number | string | undefined) => (typeof p === 'number' ? `${Math.round(p * 100)}% of the way through the book` : p || 'partway through the book')

export const BYO_PROMPTS = {
  summarise: (text: string) =>
    `Summarise the text below in a few short bullet points, at most 150 words. Keep names and key terms. No preamble.\n\nText:\n"""${text.slice(0, INPUT_CAPS.summarise)}"""`,
  chapter: (title: string, text: string) =>
    `Summarise this chapter${title ? ` ("${title}")` : ''}: a two-sentence overview, then 4 to 8 bullet points with the key events, arguments, names and terms. At most 300 words. No preamble.\n\nChapter text:\n"""${text.slice(0, 60_000)}"""`,
  ask: (i: AskInput) =>
    `You are a reading companion for the book "${i.bookTitle ?? ''}". The reader is ${pct(i.position)}. Answer the question using only the passages below, in at most 150 words. Never reveal or hint at events beyond the reader's position (no spoilers). If the passages don't contain the answer, say so.\n\n` +
    `${budget(i.passages, INPUT_CAPS.ask).map((p, n) => `Passage ${n + 1}:\n"""${p}"""`).join('\n\n')}\n\nQuestion: ${i.question}`,
  translate: (i: TranslateInput) =>
    `Translate the text below into ${i.to}. Keep the meaning, tone and paragraph breaks. Reply with the translation only.\n\nText:\n"""${i.text.slice(0, INPUT_CAPS.translate)}"""`,
  recap: (i: RecapInput) => {
    const p = recapParts(i)
    return `You are a reading companion for the book "${i.bookTitle ?? ''}". The reader is ${pct(i.position)} and is coming back after a break. ` +
      `Write "the story so far": a short recap (at most 200 words, a few short paragraphs or bullets) of what they have read, ending with where they stopped. ` +
      `Use only the material below. Never mention or hint at anything that comes later in the book (no spoilers).\n\n` +
      (p.summaries.length ? `Chapter summaries the reader saved:\n${p.summaries.map(s => `- ${s}`).join('\n')}\n\n` : '') +
      (p.highlights.length ? `Passages the reader highlighted:\n${p.highlights.map(h => `- "${h}"`).join('\n')}\n\n` : '') +
      `The pages just before where they stopped:\n"""${p.recent}"""`
  },
  questions: (i: QuestionsInput) =>
    `Write 3 to 8 questions for a reader to think about after this chapter${i.title ? ` ("${i.title}")` : ''}${i.bookTitle ? ` of "${i.bookTitle}"` : ''}: what the chapter says, why it matters and how it connects. ` +
    `Each question must be answerable from the chapter text alone and be under 25 words. Never mention or hint at anything that happens after this chapter. ` +
    `Return JSON only: {"questions":["question"]}.\n\nChapter text:\n"""${i.text.slice(0, INPUT_CAPS.questions)}"""`,
  think: (i: ThinkInput) =>
    `You are a thinking partner for a passage the reader chose${i.bookTitle ? ` from "${i.bookTitle}"` : ''}. Ask one open question at a time. ` +
    `When the reader has answered, first tell them in a sentence what is right in it, speaking to them as you (for example: You are right that…), then ask your next question. Never answer your own question and never lecture.` +
    `${i.method ? ` Shape your questions by this thinking method: ${i.method}.` : ''} Return JSON only: {"reply":"what you say","done":false}.\n\n` +
    `Passage:\n"""${i.passage.slice(0, THINK_PASSAGE)}"""\n\n` +
    (i.history.length ? `The conversation so far:\n${i.history.map(h => `You asked: ${h.q}\nThe reader answered: ${h.a}`).join('\n\n')}\n\n` : '') +
    (i.history.length ? 'Tell the reader what is right in their last answer, speaking to them as you, then ask your next question.' : 'Ask your first question.'),
  flashcards: (i: FlashcardsInput) =>
    `Make study flashcards from these highlights${i.bookTitle ? ` from "${i.bookTitle}"` : ''}. Return JSON only, in this shape: {"cards":[{"q":"question","a":"answer"}]}. One to three cards per highlight, at most 40 cards; answers under 25 words.\n\n` +
    budgetHighlights(i.highlights, INPUT_CAPS.flashcards).map((h, n) => `${n + 1}. ${h.text}${h.note ? `\n(Reader's note: ${h.note})` : ''}`).join('\n\n'),
}

/** Saved chapter summaries in a book note ("## Chapter summaries", one "### title" each), oldest first. */
export function savedSummaries(md: string): string[] {
  const m = /\n## Chapter summaries\n([\s\S]*?)(?=\n## |$)/.exec(`\n${md}`)
  if (!m) return []
  return m[1].split(/\n(?=### )/).map(b => b.replace(/^### /, '').replace(/\s+/g, ' ').trim()).filter(Boolean)
}

// ───────────── Think with and chapter questions ─────────────

const jsonIn = (raw: string): unknown => {
  const t = raw.replace(/```(?:json)?/gi, '').trim()
  const start = t.search(/[[{]/)
  if (start < 0) return undefined
  try { return JSON.parse(t.slice(start, Math.max(t.lastIndexOf('}'), t.lastIndexOf(']')) + 1)) } catch { return undefined }
}

/** A thinking partner's turn: JSON {reply, done}, or plain text taken as the reply. */
export function parseThink(raw: string): { reply: string; done: boolean } {
  const v = jsonIn(raw) as { reply?: unknown; done?: unknown } | undefined
  if (v && typeof v.reply === 'string') return { reply: v.reply.trim(), done: v.done === true }
  const text = raw.replace(/```(?:json)?/gi, '').trim()
  // cut off right after opening the JSON (a local model spending its tokens on blank space): no reply
  if (/^\{\s*("reply"\s*:\s*"?)?$/.test(text)) return { reply: '', done: false }
  // local models sometimes leave quotes inside the reply unescaped, which breaks the JSON: take the reply anyway
  const loose = /^\{\s*"reply"\s*:\s*"([\s\S]*)"\s*(?:,?\s*"done"\s*:\s*(true|false)\s*)?\}$/.exec(text)
  if (loose) return { reply: loose[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').trim(), done: loose[2] === 'true' }
  return { reply: text, done: false }
}

/**
 * One Think with turn on your own AI (`ask` sends the prompt). A reply that comes back empty, as a local model
 * sometimes does, is asked for once more; empty twice is an error the panel shows, never raw JSON.
 */
export async function thinkTurnOwn(ask: () => Promise<string>): Promise<{ reply: string; done: boolean }> {
  for (let i = 0; i < 2; i++) {
    const r = parseThink(await ask())
    if (r.reply) return r
  }
  throw new Error('The AI gave no answer. Please try again.')
}

/** Questions from a model answer: JSON (a list or {questions}) or numbered lines; repeated and 25-word-plus ones dropped. */
export function parseQuestions(raw: string): string[] {
  const v = jsonIn(raw)
  const list = Array.isArray(v) ? v : Array.isArray((v as { questions?: unknown } | undefined)?.questions) ? (v as { questions: unknown[] }).questions : null
  const items = list ? list.map(x => (typeof x === 'string' ? x : '')) : raw.split('\n').map(l => l.replace(/^\s*(?:[-*]|\d+[.)])\s*/, ''))
  const seen = new Set<string>(), out: string[] = []
  for (const q of items.map(x => x.replace(/\s+/g, ' ').trim())) {
    if (!q || q.split(' ').length >= 25 || seen.has(q.toLowerCase())) continue
    seen.add(q.toLowerCase())
    out.push(q)
  }
  return out.slice(0, 8)
}

// ───────────── flashcards ─────────────

/** Parses cards from a model answer: JSON (fenced, wrapped, trailing commas, cut off) or `q::a` / `Q: A:` lines. */
export function parseCards(raw: string): Card[] {
  const text = raw.replace(/```(?:json)?/gi, '').trim()
  const tryParse = (s: string): unknown => { try { return JSON.parse(s) } catch { try { return JSON.parse(s.replace(/,\s*([}\]])/g, '$1')) } catch { return undefined } } }
  type RawCard = { q?: unknown; question?: unknown; a?: unknown; answer?: unknown } | null | undefined
  const fromValue = (v: unknown): Card[] | null => {
    const cards = (v as { cards?: unknown } | null | undefined)?.cards
    const list = (Array.isArray(v) ? v : Array.isArray(cards) ? cards : null) as RawCard[] | null
    return list ? cleanCards(list.map(c => ({ q: c?.q ?? c?.question, a: c?.a ?? c?.answer }))) : null
  }
  const start = text.search(/[[{]/)
  if (start >= 0) {
    const body = text.slice(start)
    const whole = fromValue(tryParse(body)) ?? fromValue(tryParse(body.slice(0, Math.max(body.lastIndexOf(']'), body.lastIndexOf('}')) + 1)))
    if (whole?.length) return whole
    const arr = body.indexOf('['), lastObj = body.lastIndexOf('}')
    if (arr >= 0 && lastObj > arr) { const r = fromValue(tryParse(`${body.slice(arr, lastObj + 1)}]`)); if (r?.length) return r }
  }
  const out: Array<{ q: string; a: string }> = []
  let q = ''
  for (const line of text.split('\n')) {
    const qa = /^\s*(?:[-*\d.)]+\s*)?(.+?)\s*::\s*(.+)$/.exec(line)
    if (qa) { out.push({ q: qa[1], a: qa[2] }); continue }
    const qm = /^\s*(?:[-*\d.)]+\s*)?(?:Q|Question)\s*[:.]\s*(.+)$/i.exec(line), am = /^\s*(?:A|Answer)\s*[:.]\s*(.+)$/i.exec(line)
    if (qm) q = qm[1]!
    else if (am && q) { out.push({ q, a: am[1] }); q = '' }
  }
  return cleanCards(out)
}

function cleanCards(list: Array<{ q: unknown; a: unknown }>): Card[] {
  const seen = new Set<string>(), out: Card[] = []
  for (const c of list) {
    const q = typeof c.q === 'string' ? c.q.replace(/\s+/g, ' ').trim() : '', a = typeof c.a === 'string' ? c.a.replace(/\s+/g, ' ').trim() : ''
    if (!q || !a || seen.has(q.toLowerCase())) continue
    seen.add(q.toLowerCase())
    out.push({ q, a })
  }
  return out.slice(0, 40)
}

/** `Books/<Title> cards.md`, with characters Obsidian rejects in file names removed. */
export function cardsPath(booksFolder: string, title: string): string {
  const safe = title.replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Book'
  return `${(booksFolder || 'Books').replace(/\/+$/, '')}/${safe} cards.md`
}

/** A new cards file: tagged for the Spaced Repetition plugin, like Vocabulary.md. */
export const cardsFileHeader = (title: string) => `---\ntags:\n  - flashcards\n---\n# ${title} cards\n\n`

/** One Spaced Repetition single-line card. `::` inside a side would split the card, so it becomes `:`. */
export const cardLine = (c: Card) => `${c.q.replace(/\s+/g, ' ').replace(/::+/g, ':').trim()}::${c.a.replace(/\s+/g, ' ').replace(/::+/g, ':').trim()}`

/** Lines to append for cards whose question isn't already in the file. */
export function newCardLines(cards: Card[], existing: string): string[] {
  const have = new Set(existing.split('\n').map(l => l.split('::')[0].trim().toLowerCase()).filter(Boolean))
  const out: string[] = []
  for (const c of cards) {
    const line = cardLine(c)
    const q = line.split('::')[0].toLowerCase()
    if (have.has(q)) continue
    have.add(q)
    out.push(line)
  }
  return out
}
