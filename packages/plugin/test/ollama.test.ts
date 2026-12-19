import { afterEach, describe, expect, it } from 'vitest'
import { askAI, listOllamaModels } from '../src/ai/ask'
import type { OctavoSettings } from '../src/settings'

const g = globalThis as unknown as { __requestUrl?: (p: { url: string; body?: string }) => Promise<unknown> }
afterEach(() => { delete g.__requestUrl })
const settings = (model = '') => ({ ai: { provider: 'ollama', apiKey: '', model, baseUrl: '', allowFallback: true } }) as unknown as OctavoSettings
const TAGS = { models: [
  { name: 'qwen3-embedding:0.6b', details: { family: 'qwen3' } },
  { name: 'bge-m3:latest', details: { family: 'bert', families: ['bert'] } },
  { name: 'nomic-embed-text:latest', details: { family: 'nomic-bert' } },
  { name: 'granite4.2:8b', details: { family: 'granite' } },
  { name: 'gemma4:12b', details: { family: 'gemma4' } },
] }

describe('QA fix: Ollama embedding models are not offered as AI models (found in the real vault: Octavo was set to qwen3-embedding)', () => {
  it('the model list leaves out embedding models', async () => {
    const asked: string[] = []
    g.__requestUrl = async p => { asked.push(p.url); return { status: 200, json: TAGS } }
    expect(await listOllamaModels(settings())).toEqual(['granite4.2:8b', 'gemma4:12b'])
    expect(asked).toEqual(['http://localhost:11434/api/tags'])
  })
  it('with no model chosen, the first chat model answers, never an embedding model', async () => {
    const asked: Array<{ url: string; body?: string }> = []
    g.__requestUrl = async p => { asked.push(p as never); return p.url.endsWith('/api/tags') ? { status: 200, json: TAGS } : { status: 200, json: { message: { content: 'An answer.' } } } }
    expect(await askAI(settings(), 'Q?')).toBe('An answer.')
    expect(JSON.parse(asked.at(-1)!.body!).model).toBe('granite4.2:8b')
  })
  it('an embedding model already chosen says what to do, without asking Ollama to chat', async () => {
    const asked: string[] = []
    g.__requestUrl = async p => { asked.push(p.url); return { status: 200, json: TAGS } }
    await expect(askAI(settings('qwen3-embedding:0.6b'), 'Q?')).rejects.toThrow(/qwen3-embedding:0\.6b is an embedding model.*Settings → Octavo Reader → AI/)
    expect(asked.some(u => u.endsWith('/api/chat'))).toBe(false)
  })
})

describe('QA fix: thinking models answer instead of spending the whole answer thinking (granite4.2, gemma4 and qwen3 returned empty answers)', () => {
  it('asks Ollama not to think first', async () => {
    const bodies: Array<Record<string, unknown>> = []
    g.__requestUrl = async p => { if (p.body) bodies.push(JSON.parse(p.body!)); return { status: 200, json: { message: { content: 'Answer.' } } } }
    expect(await askAI(settings('granite4.2:8b'), 'Q?')).toBe('Answer.')
    expect(bodies[0]!.think).toBe(false)
  })
  it('a model that refuses the setting is asked again without it', async () => {
    const bodies: Array<Record<string, unknown>> = []
    g.__requestUrl = async p => {
      const b = JSON.parse(p.body!); bodies.push(b)
      return 'think' in b ? { status: 400, json: { error: '"llama3:8b" does not support thinking' } } : { status: 200, json: { message: { content: 'Plain answer.' } } }
    }
    expect(await askAI(settings('llama3:8b'), 'Q?')).toBe('Plain answer.')
    expect(bodies.map(b => 'think' in b)).toEqual([true, false])
  })
})
