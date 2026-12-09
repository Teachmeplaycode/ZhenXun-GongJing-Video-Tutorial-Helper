import assert from 'node:assert/strict'
import test from 'node:test'
import { correctionSummary, transcriptLines } from '../src/lib/transcriptView.js'

test('transcriptLines keeps timed lines and marks glossary corrections', () => {
  const lines = transcriptLines({
    segments: [
      { start: 0, end: 2, text: '先添加一个 BooleanModifier', original_text: '先添加一个 boolean modifier',
        corrections: [{ from: 'boolean modifier', to: 'BooleanModifier', source: 'screentext' }] },
      { start: 3.4, end: 5, text: '再执行 Extrude' },
      { start: -1, end: 1, text: '负时间应丢弃' },
      { start: 6, end: 7, text: '   ' },
      { start: 8, end: 9, text: '坏的校正记录', corrections: [{ from: 'x' }, null] },
      null,
    ],
  })
  assert.deepEqual(lines.map((line) => line.text), ['先添加一个 BooleanModifier', '再执行 Extrude', '坏的校正记录'])
  assert.equal(lines[0].clock, '00:00')
  assert.equal(lines[0].original, '先添加一个 boolean modifier')
  assert.equal(lines[0].corrections.length, 1)
  assert.equal(lines[1].clock, '00:03')
  assert.equal(lines[1].corrections.length, 0)
  assert.equal(lines[2].corrections.length, 0)
  assert.equal(correctionSummary(lines[0]), 'boolean modifier → BooleanModifier')
  assert.equal(correctionSummary(lines[1]), '')
})

test('transcriptLines tolerates a missing transcript', () => {
  assert.deepEqual(transcriptLines(null), [])
  assert.deepEqual(transcriptLines({}), [])
  assert.deepEqual(correctionSummary(null), '')
})
