import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_STUDY_PREFS,
  loadStudyPrefs,
  normalizeStudyPrefs,
  QUESTION_TYPE_GROUPS,
  saveStudyPrefs,
} from '../src/lib/studyPrefs.js'

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  }
}

test('QUESTION_TYPE_GROUPS covers 5 domain groups with unique values', () => {
  assert.equal(QUESTION_TYPE_GROUPS.length, 5)
  const values = QUESTION_TYPE_GROUPS.flatMap((group) => group.options.map((option) => option.value))
  assert.equal(new Set(values).size, values.length)
  assert.equal(values.length, 29)
  for (const expected of ['code', 'code_debug', 'en_to_zh', 'zh_to_en', 'term_translation', 'case_analysis', 'formula_derivation', 'essay', 'passage_cloze']) {
    assert.ok(values.includes(expected), `missing ${expected}`)
  }
})

test('normalizeStudyPrefs clamps count, dedupes valid question types, migrates legacy cloze, and filters invalid values', () => {
  assert.deepEqual(
    normalizeStudyPrefs({
      types: ['single_choice', 'calculation', 'single_choice', 'code_debug', 'cloze', 'passage_cloze', 'bogus_type', 42],
      model: 'recall-ollama',
      count: '99',
      sourceMode: 'prefer_authoritative',
    }),
    { types: ['single_choice', 'calculation', 'code_debug', 'passage_cloze'], model: 'recall-ollama', count: '30', sourceMode: 'prefer_authoritative' },
  )
  assert.deepEqual(
    normalizeStudyPrefs({ types: null, model: 'unknown-model', count: '-4', sourceMode: 'bogus_mode' }),
    { types: [], model: 'frameseek', count: '1', sourceMode: 'material_only' },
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
  const saved = saveStudyPrefs({ types: ['proof', 'translation', 'invalid'], model: 'recall-api', count: 12, sourceMode: 'prefer_authoritative' }, storage)
  assert.deepEqual(saved, { types: ['proof', 'translation'], model: 'recall-api', count: '12', sourceMode: 'prefer_authoritative' })
  assert.deepEqual(loadStudyPrefs(storage), saved)

  const patched = saveStudyPrefs({ count: 5 }, storage)
  assert.deepEqual(patched, { types: ['proof', 'translation'], model: 'recall-api', count: '5', sourceMode: 'prefer_authoritative' })
})
