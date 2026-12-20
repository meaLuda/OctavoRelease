import { describe, expect, it } from 'vitest'
import { BYO_PROMPTS, cardLine, cardsFileHeader, cardsPath, hostedFooter, hostedRequest, newCardLines, parseCards, parseQuestions, parseThink, thinkTurnOwn } from '../src/ai/hosted'
import { usageLine, usageMeters } from '../src/cloud/account'

const body = (r: { body: string }) => JSON.parse(r.body)

describe('Octavo AI request shaping', () => {
  it('posts each feature to /v1/ai/:feature with the fallback choice', () => {
    const r = hostedRequest('explain', { text: 'ephemeral', context: 'An ephemeral joy.', bookTitle: 'Dune' }, true)
    expect(r).toMatchObject({ path: '/v1/ai/explain', method: 'POST' })
    expect(body(r)).toEqual({ text: 'ephemeral', context: 'An ephemeral joy.', bookTitle: 'Dune', allowFallback: true })
    expect(body(hostedRequest('summarise', { text: 'x' }, false))).toEqual({ text: 'x', allowFallback: false })
    expect(body(hostedRequest('chapter', { text: 'x', title: 'One' }, true))).toEqual({ text: 'x', title: 'One', allowFallback: true })
    expect(body(hostedRequest('ask', { question: 'Who?', passages: ['a', 'b'], position: 0.4, bookTitle: 'B' }, true)))
      .toEqual({ question: 'Who?', passages: ['a', 'b'], position: 0.4, bookTitle: 'B', allowFallback: true })
  })
  it('applies the server caps before sending (explain 4k incl. context, ask 16k, flashcards 8k)', () => {
    const e = body(hostedRequest('explain', { text: 'x'.repeat(3_000), context: 'y'.repeat(5_000) }, true))
    expect(e.text.length + e.context.length).toBe(4_000)
    const a = body(hostedRequest('ask', { question: 'q', passages: ['p'.repeat(10_000), 'p'.repeat(10_000), 'p'.repeat(10)] }, true))
    expect(a.passages.map((p: string) => p.length)).toEqual([10_000, 6_000])
    const f = body(hostedRequest('flashcards', { highlights: [{ text: 'h'.repeat(5_000), note: ' mine ' }, 'h'.repeat(5_000), ' '] }, true))
    expect(f.highlights).toEqual([{ text: 'h'.repeat(5_000), note: 'mine' }, { text: 'h'.repeat(3_000) }])
    expect(body(hostedRequest('summarise', { text: 's'.repeat(30_000) }, true)).text).toHaveLength(20_000)
  })
  it('footer shows credits left, cache and fallback use', () => {
    expect(hostedFooter({ provider: 'gemini', cached: false, creditsLeft: 1498 })).toBe('*Octavo AI · 1498 credits left this month*')
    expect(hostedFooter({ provider: 'deepseek', cached: true, creditsLeft: 1, truncated: true }))
      .toBe('*Octavo AI · 1 credit left this month · saved answer, no credits used · answered by the DeepSeek fallback · long text was shortened*')
  })
  it('own-key prompts keep the no-spoilers rule and the reader position', () => {
    expect(BYO_PROMPTS.ask({ question: 'Who dies?', passages: ['p'], position: 0.3, bookTitle: 'B' })).toMatch(/30% of the way through the book.*Never reveal or hint at events beyond/s)
    expect(BYO_PROMPTS.flashcards({ highlights: [{ text: 'H', note: 'n' }] })).toContain("1. H\n(Reader's note: n)")
  })
})

describe('flashcards', () => {
  it('parses and repairs model output', () => {
    expect(parseCards('```json\n{"cards":[{"q":"A?","a":"B"},]}\n```')).toEqual([{ q: 'A?', a: 'B' }])
    expect(parseCards('[{"q":"A?","a":"B"},{"q":"C?","a":"cut')).toEqual([{ q: 'A?', a: 'B' }])
    expect(parseCards('Q: One?\nA: Two')).toEqual([{ q: 'One?', a: 'Two' }])
    expect(parseCards('- X? :: Y')).toEqual([{ q: 'X?', a: 'Y' }])
  })
  it('writes Spaced Repetition lines into Books/<Title> cards.md, skipping questions already there', () => {
    expect(cardsPath('Books', 'Dune: Part 1?')).toBe('Books/Dune Part 1 cards.md')
    expect(cardsPath('', '')).toBe('Books/Book cards.md')
    expect(cardsFileHeader('Dune')).toBe('---\ntags:\n  - flashcards\n---\n# Dune cards\n\n')
    expect(cardLine({ q: 'What is\na::b?', a: 'It is  c' })).toBe('What is a:b?::It is c')
    const existing = `${cardsFileHeader('Dune')}Who is Paul?::A boy\n`
    expect(newCardLines([{ q: 'who is paul?', a: 'dup' }, { q: 'Where?', a: 'Arrakis' }, { q: 'Where?', a: 'again' }], existing)).toEqual(['Where?::Arrakis'])
  })
})

describe('AI credits meter', () => {
  it('shows AI credits only when the plan has them', () => {
    expect(usageMeters({ usage: { aiCredits: 300 }, quota: { ai: 1500 } }).map(m => [m.key, m.used, m.limit])).toEqual([['ai', '300', '1500']])
    expect(usageLine({ usage: { aiCredits: 3 }, quota: { ocr: 500, ai: 1500 } })).toBe('OCR 0/500 pages · AI 3/1500 credits')
    expect(usageMeters({ quota: { ai: 0 } })).toEqual([])
  })
})

describe('Think with (Ask me) and chapter questions', () => {
  it('requests: think carries the passage, the method, the exchanges so far and the session; questions the chapter', () => {
    expect(body(hostedRequest('think', { passage: 'P', method: 'Inversion', history: [{ q: 'Q1', a: 'A1' }], session: 's1', bookTitle: 'B' }, true)))
      .toEqual({ passage: 'P', method: 'Inversion', history: [{ q: 'Q1', a: 'A1' }], session: 's1', bookTitle: 'B', allowFallback: true })
    expect(body(hostedRequest('questions', { text: 'c'.repeat(40_000), title: 'Ch II', bookTitle: 'B' }, false)))
      .toEqual({ text: 'c'.repeat(32_000), title: 'Ch II', bookTitle: 'B', allowFallback: false })
    expect(body(hostedRequest('think', { passage: 'p'.repeat(5_000), history: [], session: 's' }, true)).passage).toHaveLength(3_000)
  })

  it('own-key prompts: one open question at a time, never answering it; questions answerable from the chapter, no spoilers', () => {
    const t = BYO_PROMPTS.think({ passage: 'P', method: 'Inversion', history: [{ q: 'Q1', a: 'A1' }], session: 's' })
    expect(t).toMatch(/one open question/i)
    expect(t).toMatch(/never answer your own question/i)
    expect(t).toContain('You asked: Q1\nThe reader answered: A1')
    // granite4.2 answered "The reader correctly notes…" and "Their answer…": the reply speaks to the reader
    expect(t).toMatch(/speaking to them as you/i)
    expect(t).not.toMatch(/what their (last )?answer gets right/i)
    expect(BYO_PROMPTS.questions({ text: 'T', title: 'Ch' })).toMatch(/3 to 8 questions.*under 25 words.*Never mention or hint at anything that happens after this chapter/s)
  })

  it('parses a think reply (JSON or plain text) and a questions list (JSON or lines)', () => {
    expect(parseThink('```json\n{"reply":"Good point. What else?","done":false}\n```')).toEqual({ reply: 'Good point. What else?', done: false })
    expect(parseThink('Just a question?')).toEqual({ reply: 'Just a question?', done: false })
    // a local model's JSON with unescaped quotes inside the reply (granite4.2): the reply is still taken, not the raw JSON
    expect(parseThink('{"reply":"That is right: it depends on a "good fortune," as the line says. What else?", "done":false}'))
      .toEqual({ reply: 'That is right: it depends on a "good fortune," as the line says. What else?', done: false })
    expect(parseThink('{"reply":"We have covered it: "truth" here is gossip.","done":true}')).toEqual({ reply: 'We have covered it: "truth" here is gossip.', done: true })
    // granite4.2 sometimes leaves out the comma between the two fields
    expect(parseThink('{"reply":"You are right. Who might be saying this?" "done":false}')).toEqual({ reply: 'You are right. Who might be saying this?', done: false })
    // gemma4 sometimes stops after opening the JSON (its tokens spent on blank space): no reply, not the raw JSON
    expect(parseThink('{"reply":"' + ' '.repeat(40) + '\n\n')).toEqual({ reply: '', done: false })
    expect(parseThink('```json\n{"reply":"')).toEqual({ reply: '', done: false })
    expect(parseQuestions('{"questions":["Why A?","Why B?"]}')).toEqual(['Why A?', 'Why B?'])
    expect(parseQuestions('1. Why A?\n2. Why B?\n- Why A?')).toEqual(['Why A?', 'Why B?'])
    expect(parseQuestions(`["${'word '.repeat(30)}?","Short?"]`)).toEqual(['Short?'])
  })
})

describe('Think with on your own AI: a turn that comes back empty', () => {
  it('is asked once more, and the second answer is used', async () => {
    const answers = ['{"reply":"', '{"reply":"What would make this fail?","done":false}']
    let calls = 0
    expect(await thinkTurnOwn(async () => answers[calls++]!)).toEqual({ reply: 'What would make this fail?', done: false })
    expect(calls).toBe(2)
  })
  it('a good first answer is not asked again', async () => {
    let calls = 0
    expect(await thinkTurnOwn(async () => { calls++; return '{"reply":"Why?","done":false}' })).toEqual({ reply: 'Why?', done: false })
    expect(calls).toBe(1)
  })
  it('empty twice: says the AI gave no answer, never shows raw JSON', async () => {
    await expect(thinkTurnOwn(async () => '{"reply":"')).rejects.toThrow(/gave no answer.*try again/i)
  })
})
