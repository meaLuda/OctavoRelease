/**
 * Octavo Pro in the plugin, as pure rules (no Obsidian imports, unit-tested): which plan unlocks each Pro feature,
 * which way an AI action goes (the reader's own key, Octavo AI, or nowhere), the "N of 4 free" line, what a click
 * does, and which plan the upgrade card offers. Paid features are only the ones that run on Octavo's servers: anything
 * on the device or with the reader's own AI key stays free, and Define is never a Pro feature.
 */
export type ProFeature = 'ai' | 'tts' | 'ocr' | 'library' | 'inbox' | 'koreader'
type PaidTier = 'cloud' | 'cloud_ai'

/** Names and units as the agreed design shows them (settings Pro tab, meters, upgrade card). */
export const PRO_FEATURES: Record<ProFeature, { name: string; title: string; units: string; unlockedBy: PaidTier }> = {
  ai: { name: 'Octavo AI', title: 'Octavo AI', units: 'answers', unlockedBy: 'cloud_ai' },
  tts: { name: 'Natural voices', title: 'Natural voices', units: 'chapters', unlockedBy: 'cloud' },
  ocr: { name: 'OCR', title: 'OCR for scanned PDFs', units: 'scans', unlockedBy: 'cloud' },
  library: { name: 'Cloud library', title: 'Cloud library', units: 'books', unlockedBy: 'cloud' },
  inbox: { name: 'Send to Octavo inbox', title: 'Send to Octavo inbox', units: 'books', unlockedBy: 'cloud' },
  koreader: { name: 'KOReader sync', title: 'KOReader sync', units: 'days', unlockedBy: 'cloud' },
}

/** The server's count, from /v1/me (`trials`); null there means no tries for this account (or none needed). */
export interface TrialInfo { used: number; left: number; unit?: string; unlockedBy?: string }
export interface Trials { limit: number; features: Partial<Record<ProFeature, TrialInfo>> }

const PAID = new Set(['cloud', 'cloud_ai', 'founder'])
/** AI needs Pro + AI; every other feature any paid plan (Founder included). */
export const unlocks = (tier: string | undefined, f: ProFeature): boolean => (f === 'ai' ? tier === 'cloud_ai' : PAID.has(tier ?? ''))

/** The gold Pro badge shows on a feature wherever the reader's plan does not include it. */
export const showProBadge = (f: ProFeature, tier: string | undefined): boolean => !unlocks(tier, f)

export type AiRoute = 'own' | 'octavo' | 'off'
interface AiSettings { ai: { provider: string; apiKey?: string; model?: string } }

/**
 * Where an AI action goes. A key of the reader's own (or local Ollama) is free and never Pro. Octavo AI when chosen,
 * or when nothing is chosen and the AI plan is on sale (otherwise nobody is offered a plan they cannot buy).
 */
export function aiRoute(s: AiSettings, aiForSale: boolean | undefined): AiRoute {
  const a = s.ai
  if (a.provider === 'ollama') return 'own'
  if (a.provider === 'anthropic') return a.apiKey ? 'own' : 'off'
  if (a.provider === 'openai') return a.apiKey && a.model ? 'own' : 'off'
  if (a.provider === 'octavo') return 'octavo'
  return aiForSale ? 'octavo' : 'off'
}

/** "3 of 4 free uses left", "No free uses left", "4 free uses" (signed out), or null when no meter applies. */
export function triesLine(f: ProFeature, tier: string | undefined, trials: Trials | null | undefined): string | null {
  if (unlocks(tier, f)) return null
  if (trials === undefined) return tier === undefined ? '4 free uses' : null
  const t = trials?.features[f]
  if (!t) return null
  return t.left > 0 ? `${t.left} of ${trials.limit} free uses left` : 'No free uses left'
}

/** A settings row's count: "3 of 4 free answers", or "Free tries used". */
export const rowLine = (f: ProFeature, left: number, limit: number): string =>
  (left > 0 ? `${left} of ${limit} free ${PRO_FEATURES[f].units}` : 'Free tries used')

export type ProDecision = { kind: 'go'; trial: boolean } | { kind: 'sign-in' } | { kind: 'upgrade'; reason: 'trial-ended' | 'not-in-plan' }

/**
 * What a click on a Pro action does. Signed out: sign in first, then a try. The plan includes it: go. Tries left:
 * go on a try (the server counts it). None left, or no tries offered (an older server sends no `trials`: today's
 * rule, a plan is needed): the upgrade card.
 */
export function decide(f: ProFeature, s: { signedIn: boolean; tier?: string; trials?: Trials | null }): ProDecision {
  if (!s.signedIn) return { kind: 'sign-in' }
  if (unlocks(s.tier, f)) return { kind: 'go', trial: false }
  const t = s.trials?.features[f]
  if (!t) return { kind: 'upgrade', reason: 'not-in-plan' }
  return t.left > 0 ? { kind: 'go', trial: true } : { kind: 'upgrade', reason: 'trial-ended' }
}

export interface Offer { tier: PaidTier; name: string; price: string; plans: string[] }
/** The cheapest plan that unlocks the feature. */
export function upgradeOffer(f: ProFeature): Offer {
  return PRO_FEATURES[f].unlockedBy === 'cloud_ai'
    ? { tier: 'cloud_ai', name: 'Pro + AI', price: '$9.99 a month or $84 a year', plans: ['cloud_ai_monthly', 'cloud_ai_yearly'] }
    : { tier: 'cloud', name: 'Octavo Pro', price: '$4 a month or $36 a year', plans: ['cloud_monthly', 'cloud_yearly'] }
}

/** The free way to do the same thing, offered on the upgrade card. */
export function freePath(f: ProFeature): { kind: 'own-key' | 'system-voice'; label: string } | null {
  if (f === 'ai') return { kind: 'own-key', label: 'Use my own key' }
  if (f === 'tts') return { kind: 'system-voice', label: 'Use system voices' }
  return null
}

/** How a feature is named inside a sentence ("4 free tries of natural voices"). */
const IN_SENTENCE: Record<ProFeature, string> = {
  ai: 'Octavo AI', tts: 'natural voices', ocr: 'OCR', library: 'the Cloud library', inbox: 'the Send to Octavo inbox', koreader: 'KOReader sync',
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export interface UpgradeCard {
  title: string
  body: string
  /** The free way, when there is one: a key of the reader's own, or the system voices. */
  free?: { kind: 'own-key' | 'system-voice'; label: string; text: string }
  primary: { label: string; plan: string }
}

/** The card shown when a Pro feature is blocked: tries used up, or not offered for this account. */
export function upgradeCard(f: ProFeature, reason: 'trial-ended' | 'not-in-plan'): UpgradeCard {
  const offer = upgradeOffer(f)
  const name = IN_SENTENCE[f]
  const title = reason === 'trial-ended' ? `You've used your 4 free tries of ${name}` : `${capital(name)} is part of ${offer.name}`
  const body = f === 'ai'
    ? 'To keep using it without a key, get Pro + AI. Everything that runs on your device stays free.'
    : `${offer.name} keeps ${name} on, with natural voices, OCR and your Cloud library. Everything that runs on your device stays free.`
  const fp = freePath(f)
  const free = fp?.kind === 'own-key'
    ? { kind: fp.kind, label: 'Add my key', text: 'Or keep going for free: add your own Anthropic, OpenAI or Ollama key in Settings → AI. Octavo then sets no limit.' }
    : fp ? { kind: fp.kind, label: fp.label, text: 'Or keep going for free with your system voices. They work offline.' } : undefined
  const primary = offer.tier === 'cloud_ai' ? { label: 'Get Pro + AI · $9.99', plan: 'cloud_ai_monthly' } : { label: 'Get Octavo Pro · $4', plan: 'cloud_monthly' }
  return { title, body, ...(free ? { free } : {}), primary }
}

/** Signed out: free tries need an account, so the first click asks to sign in. */
export function signInCard(f: ProFeature): { title: string; body: string } {
  return { title: `Try ${IN_SENTENCE[f]} free`, body: 'Sign in with your email, no password. Each Pro feature can be tried 4 times free, counted the same on every device.' }
}

/** Shown once after a counted try, never while reading. */
export function trialNotice(f: ProFeature, left: number, limit: number): string {
  const title = PRO_FEATURES[f].name === 'Natural voices' ? 'Natural voices' : PRO_FEATURES[f].name
  if (left <= 0) return `${title} · no free uses left`
  const line = `${title} · ${left} of ${limit} free uses left`
  if (left > 1) return line
  return `${line}. This is your last free try. After it, ${IN_SENTENCE[f] === 'natural voices' ? 'Natural voices' : capital(IN_SENTENCE[f])} needs ${upgradeOffer(f).name}${f === 'ai' ? ' or your own key' : ''}.`
}

/**
 * Define never spends a try: it asks an AI only with the reader's own key, or on a plan that includes Octavo AI;
 * otherwise (and whenever the AI fails) it uses Wiktionary or the offline dictionary.
 */
export const defineRoute = (route: AiRoute, tier: string | undefined): 'ai' | 'dictionary' =>
  route === 'own' || (route === 'octavo' && unlocks(tier, 'ai')) ? 'ai' : 'dictionary'

/**
 * The chapter a natural-voice request belongs to (the server counts one free try per chapter): the book id and the
 * first page of the outline section the page is in (for an EPUB, its section index); without an outline, blocks of 20 pages.
 */
export function ttsChapterKey(bookId: string, page: number, sections: number[]): string {
  const starts = [...sections].sort((a, b) => a - b)
  if (!starts.length) return `${bookId}#p${Math.floor((page - 1) / 20) * 20 + 1}`
  const start = starts.filter(s => s <= page).pop() ?? 1
  return `${bookId}#${start}`
}

/**
 * Free uses left of a feature the plan doesn't include, for the Pro tab's meter: 4 before sign-in, what the server
 * says after it, or null (shown as "Needs a plan") when the server offers no tries for it: tries off or for testers
 * only, a blocked domain, a payment past due, an older server, or a feature without tries.
 */
export function triesLeft(signedIn: boolean, trials: Trials | null | undefined, f: ProFeature): number | null {
  if (!signedIn) return 4
  return trials?.features[f]?.left ?? null
}

/**
 * Natural voices for one press of play: the chapter is taken once, when play is pressed, and sent with every sentence
 * after it, so reading on into later chapters never spends another free try (the server caps one try at 60 minutes).
 */
export function naturalVoice(
  tts: (text: string, voice: string, signal?: { cancelled: boolean }, chapter?: string) => Promise<string>,
  voice: string,
  chapterAtPlay: () => string,
): (text: string, signal: { cancelled: boolean }) => Promise<string> {
  const chapter = chapterAtPlay()
  return (text, signal) => tts(text, voice, signal, chapter)
}

/**
 * The AI route, asking the server whether Pro + AI is on sale only when the answer matters: no AI provider chosen and
 * not known yet. With your own AI (or Octavo AI chosen) nothing is asked.
 */
export async function resolveAiRoute(s: AiSettings, known: boolean | undefined, fetchSale: () => Promise<boolean | undefined>): Promise<AiRoute> {
  if (s.ai.provider !== 'none' || known !== undefined) return aiRoute(s, known)
  return aiRoute(s, await fetchSale())
}
