import assert from 'node:assert/strict'
import test from 'node:test'
import { installableMissingItems, missingRequiredItems } from '../src/lib/envCheck.js'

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
})
