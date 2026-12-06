import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCommandItems, filterCommandItems, groupCommandItems } from '../src/lib/commandPalette.js'

test('builds grouped items across chapters, sessions, destinations, and actions', () => {
  const items = buildCommandItems({
    folders: [{ id: 'f1', name: '高数专题' }],
    sessions: [
      { id: 's1', title: '多元函数微积分', folder_id: 'f1', author: '张老师', last_question: '链式法则怎么推', questions: 3 },
      { id: 's2', title: 'Blender 节点入门', folder_id: null, author: '小王', last_question: '', questions: 0 },
    ],
    chapters: [
      { title: '偏导数定义', start: 75, summary: '从极限引入偏导数' },
    ],
    activeSessionId: 's1',
    themeLabel: '浅色',
  })

  const groups = groupCommandItems(items)
  assert.deepEqual(groups.map((g) => g.id), ['chapter', 'session', 'destination', 'action'])
  assert.equal(groups[0].items[0].meta, '01:15')
  assert.match(groups[1].items[0].subtitle, /高数专题/)
  assert.match(groups[1].items[0].meta, /当前/)
})

test('matches multi-token queries across title, folder name, and timestamps with prefix boost', () => {
  const items = buildCommandItems({
    folders: [{ id: 'f1', name: '高数专题' }],
    sessions: [
      { id: 's1', title: '多元函数微积分', folder_id: 'f1', author: '张老师', last_question: '偏导数', questions: 2 },
      { id: 's2', title: '微积分应用案例', folder_id: null, author: '李老师', last_question: '', questions: 1 },
    ],
    chapters: [
      { title: '几何直观', start: 130, summary: '曲面切平面' },
    ],
  })

  const byFolder = filterCommandItems(items, '高数 偏导')
  assert.equal(byFolder.length, 1)
  assert.equal(byFolder[0].id, 'session:s1')

  const byPrefix = filterCommandItems(items, '微积分')
  assert.equal(byPrefix[0].id, 'session:s2')
  assert.equal(byPrefix[1].id, 'session:s1')

  const byTime = filterCommandItems(items, '02:10')
  assert.equal(byTime.length, 1)
  assert.equal(byTime[0].payload.type, 'chapter')
  assert.equal(byTime[0].payload.time, 130)

  const byAction = filterCommandItems(items, '出题')
  assert.ok(byAction.some((item) => item.id === 'action:quiz-settings'))

  assert.deepEqual(filterCommandItems(items, '不存在的关键词xyz'), [])
})
