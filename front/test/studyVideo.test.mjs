import assert from 'node:assert/strict'
import test from 'node:test'
import { isStudyQuizRequest, isVideoFile, transcriptPreview, videoEvidenceProgress } from '../src/study/studyVideo.js'

test('a link defaults to watching, explicit quiz requests stay in practice', () => {
  for (const instruction of ['', '请总结视频', '不用出题，总结这段', '不要出题，先说视频讲了什么', '不需要出题', '讲解视频里这道题', '老师讲的那道选择题怎么解？']) {
    assert.equal(isStudyQuizRequest(instruction), false, instruction)
  }
  for (const instruction of ['根据这个出题', '出 2 道题', '生成一套练习', '/quiz 8', '/出题', '考考我', '生成三道简答题', '请出两道多选题', '根据这个出三道选择题']) {
    assert.equal(isStudyQuizRequest(instruction), true, instruction)
  }
  assert.equal(isVideoFile({ name: 'lecture.mkv', type: '' }), true)
  assert.equal(isVideoFile({ name: 'lecture.pdf', type: 'application/pdf' }), false)
})

test('video evidence reflects the snapshot and SSE, including missing frames and delayed speech', () => {
  const steps = new Map()
  const observations = new Map()
  const previews = []
  let excerpts = 0
  const progress = videoEvidenceProgress({
    running: true, job_id: 'job1', video: { title: '演示' },
    slots: [{ index: 0, status: 'pending', time: 3 }, { index: 1, status: 'pending', time: 7 }],
    transcript: { status: 'pending', count: 0 },
  }, 'video-1', (step) => steps.set(step.id, step), (observation) => {
    observations.set(observation.id, observation.text)
    if (observation.frame) previews.push(observation.frame)
  }, () => { excerpts += 1 })
  assert.equal(observations.size, 0)
  progress.receive({ type: 'frame', index: 0, time: 3 })
  progress.receive({ type: 'frame', index: 0, time: 3 })
  assert.deepEqual(previews.at(-1), { jobId: 'job1', index: 0, time: 3 })
  assert.match(observations.get('video-1-frames'), /已读取 1\/2 帧，画面时间 00:03/)
  progress.receive({ type: 'missing', index: 1, time: 7 })
  progress.receive({ type: 'done' })
  assert.match(steps.get('video-1-frames').detail, /1 帧缺失/)
  assert.equal(progress.incomplete(), true)
  progress.receive({ type: 'transcript', status: 'done', count: 2, message: '已转写 2 句' })
  assert.equal(progress.incomplete(), false)
  assert.match(steps.get('video-1-speech').detail, /已转写 2 句/)
  progress.receive({ type: 'transcript', status: 'done', count: 2 })
  assert.equal(excerpts, 1)
  progress.receive({ type: 'slots', slots: [{ index: 2, time: 10 }] })
  assert.equal(progress.incomplete(), true)
  progress.receive({ type: 'frame', index: 2, time: 10 })
  progress.receive({ type: 'done' })
  assert.match(steps.get('video-1-frames').detail, /已读取 2\/3 帧/)
  assert.equal(progress.incomplete(), false)
})

test('reopened completed and silent videos need no extra stream', () => {
  const steps = []
  const progress = videoEvidenceProgress({
    running: false, video: { title: '无声演示' }, slots: [{ index: 0, status: 'ok', time: 12 }],
    transcript: { status: 'none', message: '无音轨' },
  }, 'video-1', (step) => steps.push(step), () => {})
  assert.equal(progress.incomplete(), false)
  assert.equal(steps.every((step) => step.status === 'done'), true)
  assert.match(steps[0].detail, /1\/1 帧，画面时间 00:12/)
})

test('speech previews use the first nonempty timed segment and limit the quotation length', () => {
  const segments = [{ start: 0, text: '  ' }, { start: 8.5, text: '先对齐物体，再应用变换。' }]
  assert.equal(transcriptPreview({ segments }), '00:08 原声 · 先对齐物体，再应用变换。')
  assert.equal(transcriptPreview({ segments: [] }), '')
  assert.equal(transcriptPreview({ segments: [{ start: 62, text: '好'.repeat(123) }] }), '01:02 原声 · ' + '好'.repeat(119) + '…')
})
