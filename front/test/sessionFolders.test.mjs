import test from 'node:test'
import assert from 'node:assert/strict'

import {
  groupSessionsByFolder,
  readCollapsedFolders,
  writeCollapsedFolders,
} from '../src/lib/sessionFolders.js'

test('groupSessionsByFolder preserves folder order, keeps empty folders, and puts orphans in uncategorized', () => {
  const folders = [
    { id: 'f1', name: '高数' },
    { id: 'f2', name: 'Blender' },
  ]
  const sessions = [
    { id: 's1', title: '一', folder_id: 'f2' },
    { id: 's2', title: '二', folder_id: null },
    { id: 's3', title: '三', folder_id: 'deleted-folder' },
    { id: 's4', title: '四', folder_id: 'f2' },
  ]

  const grouped = groupSessionsByFolder(sessions, folders)
  assert.equal(grouped.folderGroups.length, 2)
  assert.deepEqual(grouped.folderGroups[0], { folder: folders[0], sessions: [] })
  assert.deepEqual(grouped.folderGroups[1].sessions.map((s) => s.id), ['s1', 's4'])
  assert.deepEqual(grouped.uncategorized.map((s) => s.id), ['s2', 's3'])
})

test('readCollapsedFolders and writeCollapsedFolders persist safely and handle malformed JSON', () => {
  const backing = new Map()
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, v),
  }

  assert.deepEqual([...readCollapsedFolders(storage)], [])
  writeCollapsedFolders(new Set(['f1', 'f2']), storage)
  assert.deepEqual([...readCollapsedFolders(storage)], ['f1', 'f2'])

  backing.set('frameseek.folder-collapsed', '{not-json')
  assert.deepEqual([...readCollapsedFolders(storage)], [])
  assert.deepEqual([...readCollapsedFolders(null)], [])
})
