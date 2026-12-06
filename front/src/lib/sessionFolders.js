const COLLAPSED_STORAGE_KEY = 'frameseek.folder-collapsed'

export function groupSessionsByFolder(sessions = [], folders = []) {
  const byFolder = new Map()
  const folderGroups = folders.map((folder) => {
    const bucket = []
    byFolder.set(folder.id, bucket)
    return { folder, sessions: bucket }
  })
  const uncategorized = []

  for (const session of sessions) {
    const bucket = session?.folder_id ? byFolder.get(session.folder_id) : null
    if (bucket) bucket.push(session)
    else uncategorized.push(session)
  }

  return { folderGroups, uncategorized }
}

function defaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function readCollapsedFolders(storage = defaultStorage()) {
  if (!storage) return new Set()
  try {
    const raw = storage.getItem(COLLAPSED_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((id) => typeof id === 'string' && id))
  } catch {
    return new Set()
  }
}

export function writeCollapsedFolders(ids, storage = defaultStorage()) {
  if (!storage) return
  try {
    storage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...ids]))
  } catch {
    // Ignore storage quota or restricted context errors.
  }
}
