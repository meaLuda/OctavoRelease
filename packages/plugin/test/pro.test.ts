import { describe, expect, it } from 'vitest'
import { aiRoute, decide, defineRoute, naturalVoice, triesLeft, resolveAiRoute, ttsChapterKey, freePath, PRO_FEATURES, rowLine, showProBadge, signInCard, trialNotice, triesLine, unlocks, upgradeCard, upgradeOffer, type Trials } from '../src/cloud/pro'

const ai = (provider: string, apiKey = '', model = '') => ({ ai: { provider, apiKey, model } as any, cloud: { token: '' } as any })
const trials = (features: Trials['features']): Trials => ({ limit: 4, features })

describe('which plan unlocks what', () => {
  it('AI needs Pro + AI; every other Pro feature needs any paid plan', () => {
    expect(unlocks('cloud_ai', 'ai')).toBe(true)
    expect(unlocks('cloud', 'ai')).toBe(false)
    expect(unlocks('founder', 'ai')).toBe(false)
    for (const f of ['tts', 'ocr', 'library', 'inbox', 'koreader'] as const) {
      expect(unlocks('cloud', f), f).toBe(true); expect(unlocks('founder', f), f).toBe(true); expect(unlocks('cloud_ai', f), f).toBe(true)
      expect(unlocks('free', f), f).toBe(false); expect(unlocks(undefined, f), f).toBe(false)
    }
  })

  it('names and units for the meter and the upgrade card', () => {
    expect(PRO_FEATURES.ai).toMatchObject({ name: 'Octavo AI', units: 'answers', unlockedBy: 'cloud_ai' })
    expect(PRO_FEATURES.tts).toMatchObject({ name: 'Natural voices', units: 'chapters', unlockedBy: 'cloud' })
    expect(Object.values(PRO_FEATURES).map(f => f.title)).toEqual(['Octavo AI', 'Natural voices', 'OCR for scanned PDFs', 'Cloud library', 'Send to Octavo inbox', 'KOReader sync'])
  })

  it('the badge shows wherever the plan does not include the feature', () => {
    expect(showProBadge('ai', 'cloud')).toBe(true)
    expect(showProBadge('ai', 'cloud_ai')).toBe(false)
    expect(showProBadge('ocr', 'founder')).toBe(false)
    expect(showProBadge('ocr', 'free')).toBe(true)
  })
})

describe('AI route', () => {
  it('a key of the reader own (or local Ollama) is always free and never a Pro feature', () => {
    expect(aiRoute(ai('anthropic', 'sk-x'), true)).toBe('own')
    expect(aiRoute(ai('openai', 'sk-x', 'gpt'), false)).toBe('own')
    expect(aiRoute(ai('ollama'), undefined)).toBe('own')
  })
  it('Octavo AI chosen, or no provider while the AI plan is on sale → Octavo AI (Pro with free tries)', () => {
    expect(aiRoute(ai('octavo'), true)).toBe('octavo')
    expect(aiRoute(ai('none'), true)).toBe('octavo')
  })
  it('no provider and the AI plan not on sale (or unknown) → off: nobody is offered a plan they cannot buy', () => {
    expect(aiRoute(ai('none'), false)).toBe('off')
    expect(aiRoute(ai('none'), undefined)).toBe('off')
  })
  it('an own provider chosen but not finished (no key) → off', () => {
    expect(aiRoute(ai('openai', '', ''), true)).toBe('off')
  })
})

describe('free uses line (design v7: "N of 4 free uses left", settings rows "N of 4 free <units>")', () => {
  it('counts down from the server count, and says when they are used', () => {
    expect(triesLine('ai', 'free', trials({ ai: { used: 1, left: 3 } }))).toBe('3 of 4 free uses left')
    expect(triesLine('ai', 'free', trials({ ai: { used: 3, left: 1 } }))).toBe('1 of 4 free uses left')
    expect(triesLine('ai', 'free', trials({ ai: { used: 4, left: 0 } }))).toBe('No free uses left')
  })
  it('signed out (nothing from the server yet): 4 free uses', () => {
    expect(triesLine('ocr', undefined, undefined)).toBe('4 free uses')
  })
  it('settings rows count in the feature unit: answers, chapters, scans, books, books, days', () => {
    expect(rowLine('ai', 3, 4)).toBe('3 of 4 free answers')
    expect(rowLine('tts', 4, 4)).toBe('4 of 4 free chapters')
    expect(rowLine('ocr', 1, 4)).toBe('1 of 4 free scans')
    expect(rowLine('koreader', 2, 4)).toBe('2 of 4 free days')
    expect(rowLine('library', 0, 4)).toBe('Free tries used')
  })
  it('nothing when the plan includes it, or when the server offers no tries', () => {
    expect(triesLine('ocr', 'cloud', null)).toBeNull()
    expect(triesLine('ai', 'cloud_ai', null)).toBeNull()
    expect(triesLine('ai', 'cloud', null)).toBeNull()
  })
})

describe('what happens on a click of a Pro action', () => {
  it('signed out → sign in first (then a try)', () => {
    expect(decide('ocr', { signedIn: false })).toEqual({ kind: 'sign-in' })
  })
  it('plan includes it → go', () => {
    expect(decide('ocr', { signedIn: true, tier: 'cloud', trials: null })).toEqual({ kind: 'go', trial: false })
    expect(decide('ai', { signedIn: true, tier: 'cloud_ai', trials: null })).toEqual({ kind: 'go', trial: false })
  })
  it('tries left → go on a try; none left → upgrade card', () => {
    expect(decide('ai', { signedIn: true, tier: 'cloud', trials: trials({ ai: { used: 1, left: 3 } }) })).toEqual({ kind: 'go', trial: true })
    expect(decide('ai', { signedIn: true, tier: 'cloud', trials: trials({ ai: { used: 4, left: 0 } }) })).toEqual({ kind: 'upgrade', reason: 'trial-ended' })
  })
  it('the server offers no tries for this account or feature → upgrade card', () => {
    expect(decide('ocr', { signedIn: true, tier: 'free', trials: null })).toEqual({ kind: 'upgrade', reason: 'not-in-plan' })
    expect(decide('inbox', { signedIn: true, tier: 'free', trials: trials({ ai: { used: 0, left: 4 } }) })).toEqual({ kind: 'upgrade', reason: 'not-in-plan' })
  })
  it('an older server that sends no trials field: today checks (a plan is needed)', () => {
    expect(decide('ocr', { signedIn: true, tier: 'free', trials: undefined })).toEqual({ kind: 'upgrade', reason: 'not-in-plan' })
    expect(decide('ocr', { signedIn: true, tier: 'cloud', trials: undefined })).toEqual({ kind: 'go', trial: false })
  })
})

describe('upgrade offer and free path', () => {
  it('offers the cheapest plan that unlocks the feature', () => {
    expect(upgradeOffer('ai')).toEqual({ tier: 'cloud_ai', name: 'Pro + AI', price: '$9.99 a month or $84 a year', plans: ['cloud_ai_monthly', 'cloud_ai_yearly'] })
    expect(upgradeOffer('ocr')).toEqual({ tier: 'cloud', name: 'Octavo Pro', price: '$4 a month or $36 a year', plans: ['cloud_monthly', 'cloud_yearly'] })
  })
  it('the free way to do it: own key for AI, system voices for read aloud', () => {
    expect(freePath('ai')).toEqual({ kind: 'own-key', label: 'Use my own key' })
    expect(freePath('tts')).toEqual({ kind: 'system-voice', label: 'Use system voices' })
    expect(freePath('ocr')).toBeNull()
  })
})

describe('upgrade card, sign-in card and the after-a-try notice (design v7 wording)', () => {
  it('tries used up: AI card offers Pro + AI and the own-key way', () => {
    expect(upgradeCard('ai', 'trial-ended')).toEqual({
      title: 'You\'ve used your 4 free tries of Octavo AI',
      body: 'To keep using it without a key, get Pro + AI. Everything that runs on your device stays free.',
      free: { kind: 'own-key', label: 'Add my key', text: 'Or keep going for free: add your own Anthropic, OpenAI or Ollama key in Settings → AI. Octavo then sets no limit.' },
      primary: { label: 'Get Pro + AI · $9.99', plan: 'cloud_ai_monthly' },
    })
  })
  it('a non-AI feature offers Octavo Pro; natural voices also offer the system voices', () => {
    const c = upgradeCard('tts', 'trial-ended')
    expect(c.title).toBe('You\'ve used your 4 free tries of natural voices')
    expect(c.primary).toEqual({ label: 'Get Octavo Pro · $4', plan: 'cloud_monthly' })
    expect(c.free).toEqual({ kind: 'system-voice', label: 'Use system voices', text: 'Or keep going for free with your system voices. They work offline.' })
    expect(upgradeCard('ocr', 'not-in-plan').title).toBe('OCR is part of Octavo Pro')
    expect(upgradeCard('ocr', 'not-in-plan').free).toBeUndefined()
  })
  it('signed out: sign in first to use the free tries', () => {
    expect(signInCard('library')).toEqual({ title: 'Try the Cloud library free', body: 'Sign in with your email, no password. Each Pro feature can be tried 4 times free, counted the same on every device.' })
  })
  it('after a counted try: the uses left, and a word before the last one', () => {
    expect(trialNotice('ai', 3, 4)).toBe('Octavo AI · 3 of 4 free uses left')
    expect(trialNotice('ai', 1, 4)).toBe('Octavo AI · 1 of 4 free uses left. This is your last free try. After it, Octavo AI needs Pro + AI or your own key.')
    expect(trialNotice('ocr', 1, 4)).toBe('OCR · 1 of 4 free uses left. This is your last free try. After it, OCR needs Octavo Pro.')
    expect(trialNotice('tts', 0, 4)).toBe('Natural voices · no free uses left')
  })
})

describe('Define is never a Pro feature', () => {
  it('uses AI only with a key of the reader own or a plan that includes Octavo AI; otherwise the dictionary, never a try', () => {
    expect(defineRoute('own', 'free')).toBe('ai')
    expect(defineRoute('octavo', 'cloud_ai')).toBe('ai')
    expect(defineRoute('octavo', 'cloud')).toBe('dictionary')
    expect(defineRoute('octavo', undefined)).toBe('dictionary')
    expect(defineRoute('off', 'cloud_ai')).toBe('dictionary')
  })
})

describe('natural voices: one free try per chapter', () => {
  it('the chapter key: the book id and the chapter (outline section) the page is in; pages without an outline count in blocks of 20', () => {
    expect(ttsChapterKey('b1', 57, [1, 12, 40, 90])).toBe('b1#40')
    expect(ttsChapterKey('b1', 5, [12, 40])).toBe('b1#1')
    expect(ttsChapterKey('b1', 57, [])).toBe('b1#p41')
    expect(ttsChapterKey('b1', 3, [])).toBe('b1#p1')
  })
})

describe('the AI route asks the server only when it has to', () => {
  it('with your own AI (or Octavo AI chosen) it never asks whether Pro + AI is on sale', async () => {
    let asked = 0
    const ask = async () => { asked++; return true }
    expect(await resolveAiRoute(ai('ollama'), undefined, ask)).toBe('own')
    expect(await resolveAiRoute(ai('anthropic', 'k'), undefined, ask)).toBe('own')
    expect(await resolveAiRoute(ai('octavo'), undefined, ask)).toBe('octavo')
    expect(asked).toBe(0)
  })
  it('with no provider it asks once (unless already known)', async () => {
    let asked = 0
    const ask = async () => { asked++; return true }
    expect(await resolveAiRoute(ai('none'), undefined, ask)).toBe('octavo')
    expect(await resolveAiRoute(ai('none'), false, ask)).toBe('off')
    expect(asked).toBe(1)
  })
})

describe('review fix: one press of play spends at most one natural-voice try', () => {
  it('the chapter is taken when play is pressed and kept while reading moves on to later chapters', async () => {
    const sent: Array<string | undefined> = []
    const tts = async (_t: string, _v: string, _s?: { cancelled: boolean }, chapter?: string) => { sent.push(chapter); return 'blob:x' }
    let page = 3
    const fetchUrl = naturalVoice(tts, 'af_heart', () => ttsChapterKey('b1', page, [1, 12, 40]))
    const sig = { cancelled: false }
    await fetchUrl('first sentence', sig)
    page = 15; await fetchUrl('the next chapter', sig)
    page = 41; await fetchUrl('and the one after', sig)
    expect(sent).toEqual(['b1#1', 'b1#1', 'b1#1'])
  })
})

describe('review fix: the Pro tab says "Needs a plan" when the server offers no tries', () => {
  const trials: Trials = { limit: 4, features: { ai: { used: 1, left: 3 } } }
  it('signed out: 4 to try; tries offered: what is left', () => {
    expect(triesLeft(false, undefined, 'ocr')).toBe(4)
    expect(triesLeft(true, trials, 'ai')).toBe(3)
  })
  it('tries off, testers only, a blocked domain or past due (trials null), an older server (no trials), or a feature without tries: no meter', () => {
    expect(triesLeft(true, null, 'ocr')).toBeNull()
    expect(triesLeft(true, undefined, 'ocr')).toBeNull()
    expect(triesLeft(true, trials, 'ocr')).toBeNull()
  })
})
