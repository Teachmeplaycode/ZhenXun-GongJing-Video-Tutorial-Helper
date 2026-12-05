import { readLocal, writeLocal } from './browserStorage'

const KEY = 'review.ui-prefs'

/** auto: numbered buttons for short rounds, a tick strip once numbers would not fit. */
export type QuizNavStyle = 'auto' | 'numbers' | 'strip'
export type UiPrefs = {
  quizNav: QuizNavStyle
  /** Jump to the next question right after picking a single-choice or true/false answer. */
  autoAdvance: boolean
}

export function readUiPrefs(): UiPrefs {
  try {
    const saved = JSON.parse(readLocal(KEY) ?? 'null') as Partial<UiPrefs> | null
    const quizNav = saved?.quizNav
    return { quizNav: quizNav === 'numbers' || quizNav === 'strip' ? quizNav : 'auto', autoAdvance: saved?.autoAdvance ?? true }
  } catch {
    return { quizNav: 'auto', autoAdvance: true }
  }
}

export function writeUiPrefs(prefs: UiPrefs) {
  writeLocal(KEY, JSON.stringify(prefs))
}
