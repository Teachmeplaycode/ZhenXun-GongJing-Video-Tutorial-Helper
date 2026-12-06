import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_STUDY_PREFS, loadStudyPrefs, normalizeStudyPrefs, saveStudyPrefs } from '../src/lib/studyPrefs.js'

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  }
}

test('normalizeStudyPrefs clamps count, dedupes valid question types, and filters invalid values', () => {
  assert.deepEqual(
    normalizeStudyPrefs({
      types: ['single_choice', 'calculation', 'single_choice', 'bogus_type', 42],
      model: 'recall-ollama',
      count: '99',
    }),
    { types: ['single_choice', 'calculation'], model: 'recall-ollama', count: '30' },
  )
  assert.deepEqual(
    normalizeStudyPrefs({ types: null, model: 'unknown-model', count: '-4' }),
    { types: [], model: 'frameseek', count: '1' },
  )
  assert.deepEqual(
    normalizeStudyPrefs({ count: 'not-a-number' }),
    { ...DEFAULT_STUDY_PREFS, types: [] },
  )
})

test('loadStudyPrefs and saveStudyPrefs persist normalized preferences and survive corrupt JSON', () => {
  const corrupt = memoryStorage({ 'frameseek.study.quiz-prefs.v1': '{broken json' })
  assert.deepEqual(loadStudyPrefs(corrupt), { ...DEFAULT_STUDY_PREFS, types: [] })

  const storage = memoryStorage()
  const saved = saveStudyPrefs({ types: ['proof', 'translation', 'invalid'], model: 'recall-api', count: 12 }, storage)
  assert.deepEqual(saved, { types: ['proof', 'translation'], model: 'recall-api', count: '12' })
  assert.deepEqual(loadStudyPrefs(storage), saved)

  const patched = saveStudyPrefs({ count: 5 }, storage)
  assert.deepEqual(patched, { types: ['proof', 'translation'], model: 'recall-api', count: '5' })
})
