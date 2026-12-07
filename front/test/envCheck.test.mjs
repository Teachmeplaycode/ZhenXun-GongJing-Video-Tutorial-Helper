import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hasConfiguredCloudKey,
  installableMissingItems,
  missingRequiredItems,
  needsCloudApiSetup,
  needsLocalAiSetup,
  pickRecommendedLocalModel,
} from '../src/lib/envCheck.js'

test('missingRequiredItems prioritizes required missing components and excludes optional or installed items', () => {
  const items = [
    { id: 'qwen_asr', optional: true, installed: false, installable: true },
    { id: 'ffmpeg', optional: false, installed: true, installable: false },
    { id: 'playwright', optional: false, installed: false, installable: true },
    { id: 'study', optional: false, installed: false, installable: true },
    { id: 'alcedo', optional: false, installed: false, installable: true },
    { id: 'asr_local', optional: false, installed: false, installable: false },
  ]

  const missing = missingRequiredItems(items)
  assert.deepEqual(missing.map((item) => item.id), ['alcedo', 'study', 'playwright', 'asr_local'])

  const auto = installableMissingItems(items)
  assert.deepEqual(auto.map((item) => item.id), ['alcedo', 'study', 'playwright'])

  const allOptional = items.map((item) => ({ ...item, optional: true }))
  assert.deepEqual(missingRequiredItems(allOptional), [])
})

test('needsCloudApiSetup prompts only when no cloud key is set and no local Ollama model is ready', () => {
  assert.equal(hasConfiguredCloudKey({ LLM_API_KEY: { configured: true } }), true)
  assert.equal(hasConfiguredCloudKey({ LLM_API_KEY: { configured: false } }), false)

  assert.equal(
    needsCloudApiSetup({
      settingsValues: { LLM_API_KEY: { configured: false } },
      localStatus: null,
      installedModels: [],
    }),
    true,
  )

  assert.equal(
    needsCloudApiSetup({
      settingsValues: { LLM_API_KEY: { configured: false } },
      localStatus: { running: true },
      installedModels: [{ name: 'qwen3.5:9b' }],
    }),
    false,
  )

  assert.equal(
    needsCloudApiSetup({
      settingsValues: { LLM_API_KEY: { configured: true } },
      localStatus: null,
      installedModels: [],
    }),
    false,
  )

  assert.equal(
    needsLocalAiSetup({
      settingsValues: { LLM_API_KEY: { configured: false } },
      localStatus: { running: false, installed: false },
      installedModels: [],
    }),
    true,
  )

  const picked = pickRecommendedLocalModel({
    catalog: [
      { model: 'qwen3.5:9b', label: 'Qwen 3.5 9B', recommended: true, fits: true },
      { model: 'llama3:8b', label: 'Llama 3', recommended: false, fits: true },
    ],
  })
  assert.equal(picked.model, 'qwen3.5:9b')
})
