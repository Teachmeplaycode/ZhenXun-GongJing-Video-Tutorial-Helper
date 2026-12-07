import test from 'node:test'
import assert from 'node:assert/strict'
import { applyEvent, restoreMessagesWithUrl } from '../src/lib/agentEvents.js'

const baseAnswer = () => ({
  id: 'a1',
  role: 'assistant',
  status: 'running',
  text: '',
  parts: [],
  progress: null,
  browser: null,
  completed: null,
})

test('applyEvent records local-to-cloud fallback metadata on run.completed', () => {
  const afterDelta = applyEvent(baseAnswer(), {
    type: 'assistant.message.delta',
    delta: '这里是结论。',
    t: 0.4,
  })
  const completed = applyEvent(afterDelta, {
    type: 'run.completed',
    steps: 2,
    elapsed_ms: 1450,
    model: 'deepseek-chat',
    summary: '分析 4 帧 · 3 行语音 · qwen3.5:9b → deepseek-chat（本地回退云端） · 输入 200 · 输出 50 tokens',
    fallback: { from: 'qwen3.5:9b', to: 'deepseek-chat' },
    t: 1.45,
  })
  assert.equal(completed.status, 'done')
  assert.equal(completed.completed.model, 'deepseek-chat')
  assert.deepEqual(completed.completed.fallback, { from: 'qwen3.5:9b', to: 'deepseek-chat' })
})

test('applyEvent keeps fallback null when run.completed omits or leaves target empty', () => {
  const normal = applyEvent(baseAnswer(), {
    type: 'run.completed',
    steps: 1,
    elapsed_ms: 500,
    summary: '分析 2 帧 · deepseek-flash',
    t: 0.5,
  })
  assert.equal(normal.completed.fallback, null)

  const invalid = applyEvent(baseAnswer(), {
    type: 'run.completed',
    steps: 1,
    elapsed_ms: 500,
    fallback: { from: 'qwen3.5:9b', to: '' },
    t: 0.5,
  })
  assert.equal(invalid.completed.fallback, null)
})

test('restoreMessages preserves fallback metadata from persisted SSE events', () => {
  const restored = restoreMessagesWithUrl([
    { id: 1, role: 'user', content: '下一步怎么操作？' },
    {
      id: 2,
      role: 'assistant',
      status: 'done',
      content: '点击数据验证。',
      events: [
        { type: 'assistant.message.delta', delta: '点击数据验证。', t: 0.5 },
        {
          type: 'run.completed',
          steps: 1,
          elapsed_ms: 900,
          model: 'qwen-plus',
          summary: 'qwen3.5:9b → qwen-plus（本地回退云端）',
          fallback: { from: 'qwen3.5:9b', to: 'qwen-plus' },
          t: 0.9,
        },
      ],
    },
  ], [])
  assert.equal(restored.length, 2)
  assert.deepEqual(restored[1].completed.fallback, { from: 'qwen3.5:9b', to: 'qwen-plus' })
})
