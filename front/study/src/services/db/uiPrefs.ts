import { readLocal, writeLocal } from './browserStorage'

const KEY = 'review.ui-prefs'

/** auto: numbered buttons for short rounds, a tick strip once numbers would not fit. */
export type QuizNavStyle = 'auto' | 'numbers' | 'strip'
/** instant: grade each question right away; submit: grade at submit with silent background pre-grading. */
export type QuizGradingMode = 'instant' | 'submit'
export type UiPrefs = {
  quizNav: QuizNavStyle
  /** Jump to the next question right after picking a single-choice or true/false answer. */
  autoAdvance: boolean
  /** Instant per-question grading vs batch submit with background pre-grading. */
  gradingMode: QuizGradingMode
}

export function readUiPrefs(): UiPrefs {
  try {
    const saved = JSON.parse(readLocal(KEY) ?? 'null') as Partial<UiPrefs> | null
    const quizNav = saved?.quizNav
    const gradingMode = saved?.gradingMode === 'instant' || saved?.gradingMode === 'submit' ? saved.gradingMode : 'submit'
    return {
      quizNav: quizNav === 'numbers' || quizNav === 'strip' ? quizNav : 'auto',
      autoAdvance: saved?.autoAdvance ?? true,
      gradingMode,
    }
  } catch {
    return { quizNav: 'auto', autoAdvance: true, gradingMode: 'submit' }
  }
}

export function writeUiPrefs(prefs: UiPrefs) {
  writeLocal(KEY, JSON.stringify(prefs))
}
