import type { ThinkBlock } from '@octavo/shared'

/**
 * Think with: seven thinking methods (design v7, screen 2). Names, hints and links as the design has them; the
 * questions are our own words and fit any passage, so they work without AI. "Ask me (AI)" asks them one at a time.
 */
export interface ThinkMethod { id: string; name: string; hint: string; url: string; questions: [string, string, string] }

export const METHODS: readonly ThinkMethod[] = [
  { id: 'second', name: 'Second-order thinking', hint: 'And then what?', url: 'https://untools.co/second-order-thinking',
    questions: ['If this is true, what happens next?', 'And after that, in a year or a generation?', 'Who pays a cost the author does not mention?'] },
  { id: 'inversion', name: 'Inversion', hint: 'What would make this fail?', url: 'https://untools.co/inversion',
    questions: ['When would this not hold?', 'Where is the opposite true?', 'What would have to go wrong for this to stop working?'] },
  { id: 'first', name: 'First principles', hint: 'What is it built on?', url: 'https://untools.co/first-principles',
    questions: ['What does the author take as given here?', 'Which of those would you check first?', 'Rebuild the claim using only what you know is true.'] },
  { id: 'ladder', name: 'Ladder of inference', hint: 'From what is said to what is concluded', url: 'https://untools.co/ladder-of-inference',
    questions: ['What does the passage actually say?', 'What meaning are you adding to it?', 'What conclusion are you drawing, and what else could explain it?'] },
  { id: 'iceberg', name: 'Iceberg model', hint: 'Event, pattern, structure, belief', url: 'https://untools.co/iceberg-model',
    questions: ['What event is described?', 'What pattern does it belong to, and what structure produces it?', 'What belief keeps that structure in place?'] },
  { id: 'abstraction', name: 'Abstraction laddering', hint: 'Ask why to go up, how to go down', url: 'https://untools.co/abstraction-laddering',
    questions: ['Why does this matter? Ask it twice.', 'How would you see it in daily life? Name one case.', 'Restate the claim one level up and one level down.'] },
  { id: 'adler', name: 'Adler\'s four questions', hint: 'What is it about? Is it true? What of it?', url: 'https://en.wikipedia.org/wiki/How_to_Read_a_Book',
    questions: ['What is this passage about, in one sentence?', 'Is it true, in whole or in part?', 'What of it? What follows for you?'] },
]

export const methodById = (id: string): ThinkMethod | undefined => METHODS.find(m => m.id === id)

/** "Inversion: what would make this fail?" */
export const thinkTitle = (m: ThinkMethod): string => `${m.name}: ${m.hint.charAt(0).toLowerCase()}${m.hint.slice(1)}`

/** The block written under a highlight: the method's questions, with the reader's answers when there are any. */
export function thinkBlock(m: ThinkMethod, highlightId: string, answers: string[] = [], questions: string[] = m.questions): Omit<ThinkBlock, 'lines'> {
  return { for: highlightId, method: m.id, title: thinkTitle(m), about: m.url, questions: questions.map((q, i) => ({ q, a: answers[i] ?? '' })) }
}

/** What a highlight takes with it when removed, as the question Octavo asks first; null when nothing would be lost. */
export function removeHighlightWarning(a: { answered: boolean; permanent: boolean }): string | null {
  const what = [a.answered ? 'your Think with answers' : '', a.permanent ? 'the link to its permanent note' : ''].filter(Boolean).join(' and ')
  if (!what) return null
  return `${what.charAt(0).toUpperCase()}${what.slice(1)} will be removed from the book note too.${a.permanent ? ' The permanent note itself stays.' : ''}`
}
