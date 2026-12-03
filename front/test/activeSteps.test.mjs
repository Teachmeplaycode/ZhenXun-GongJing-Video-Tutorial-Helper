import test from 'node:test'
import assert from 'node:assert/strict'
import { describeStep, stepKind } from '../src/lib/steps.js'

test('active playback, scout, calibration and review tools map to clean icons and labels', () => {
  const scout = {
    tool: 'timeline.scout',
    status: 'done',
    resultCount: 2,
    input: { params: { query: '应用修改器' } },
    data: { candidates: [{ start: 6.5, end: 8.8, score: 6.8 }] },
  }
  assert.equal(stepKind(scout), 'speech')
  assert.deepEqual(describeStep(scout), {
    verb: '时间轴探路',
    target: '「应用修改器」',
    meta: '2 个候选窗 · 0 帧',
  })

  const pause = {
    tool: 'player.pause_at',
    status: 'done',
    resultCount: 1,
    input: { params: { timestamp: 2 } },
    data: { timestamp: 2, ocr_lines: ['「细分曲面 Levels: 3」'] },
  }
  assert.equal(stepKind(pause), 'look')
  assert.deepEqual(describeStep(pause), {
    verb: '暂停定格',
    target: '00:02',
    meta: '识别 1 处文字',
  })

  const ff = {
    tool: 'player.fast_forward',
    status: 'done',
    resultCount: 1,
    input: { params: { start_sec: 3, to_sec: 8.5 } },
    data: { start: 3, end: 8.5, reason: '跳过中间重复等待直达结尾' },
  }
  assert.equal(stepKind(ff), 'look')
  assert.deepEqual(describeStep(ff), {
    verb: '快进跳过',
    target: '00:03 → 00:09',
    meta: '跳过中间重复等待直达结尾',
  })

  const stage2b = {
    tool: 'review.stage2b_arbitrate',
    status: 'done',
    input: { params: { stage1_choice: 'A', stage2a_choice: 'C' } },
    data: { agree: false, conflict_window: [3.2, 5.6] },
  }
  assert.equal(stepKind(stage2b), 'think')
  assert.deepEqual(describeStep(stage2b), {
    verb: '双阶段复盘对照',
    target: 'A vs C',
    meta: '分歧区间 00:03–00:06',
  })
})
