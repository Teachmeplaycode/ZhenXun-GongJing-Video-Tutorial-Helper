// Lightweight read-only full-text search over Study's IndexedDB ('review-slide-tool') mistakes.
// Never creates or upgrades the Study database if it has not been initialized yet.

const STUDY_DB_NAME = 'review-slide-tool'

function normalize(value) {
  return String(value || '').trim().toLowerCase()
}

function tokenize(query) {
  return normalize(query).split(/\s+/).filter(Boolean).slice(0, 6)
}

function buildExcerpt(text, tokens, maxLen = 110) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const lower = clean.toLowerCase()
  let hit = -1
  let hitLen = 0
  for (const tok of tokens) {
    const idx = lower.indexOf(tok)
    if (idx >= 0 && (hit < 0 || idx < hit)) {
      hit = idx
      hitLen = tok.length
    }
  }
  if (hit < 0) return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
  const radius = Math.max(24, Math.floor((maxLen - hitLen) / 2))
  const start = Math.max(0, hit - radius)
  const end = Math.min(clean.length, hit + hitLen + radius)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`
}

/**
 * Pure matching helper over Study mistakes + studySets arrays (safe for Node unit tests).
 */
export function matchMistakeRecords(mistakes = [], studySets = [], query = '', { limit = 6 } = {}) {
  const tokens = tokenize(query)
  if (!tokens.length || !mistakes.length) return []

  const setMap = new Map()
  for (const set of studySets) {
    if (!set?.id) continue
    const questions = new Map()
    for (const q of set.questions || []) {
      if (q?.id) questions.set(q.id, q)
    }
    setMap.set(set.id, { title: set.title || set.sourceFile || '未命名题库', questions })
  }

  const hits = []
  for (const entry of mistakes) {
    if (!entry?.studySetId || !entry?.questionId) continue
    const setInfo = setMap.get(entry.studySetId)
    const question = setInfo?.questions.get(entry.questionId)
    const setTitle = setInfo?.title || '错题本'
    const stem = String(question?.stem || '').replace(/\s+/g, ' ').trim()
    const explanation = String(question?.explanation || '').replace(/\s+/g, ' ').trim()
    const note = String(entry.note || '').replace(/\s+/g, ' ').trim()
    const haystack = `${stem} ${note} ${explanation} ${setTitle}`.toLowerCase()
    if (!tokens.every((tok) => haystack.includes(tok))) continue

    const stemHit = tokens.every((tok) => stem.toLowerCase().includes(tok))
    const noteHit = note && tokens.every((tok) => note.toLowerCase().includes(tok))
    const excerptSource = noteHit ? note : (stemHit ? stem : (explanation || note || stem))
    const score = (entry.resolved ? 0 : 40) + (stemHit ? 30 : 0) + (noteHit ? 20 : 0) + Math.min(10, Number(entry.wrongCount || 0))
    hits.push({
      score,
      lastWrongAt: Number(entry.lastWrongAt || 0),
      item: {
        id: entry.id || `${entry.studySetId}::${entry.questionId}`,
        studySetId: entry.studySetId,
        questionId: entry.questionId,
        setTitle,
        stem: stem || note || '错题记录',
        snippet: buildExcerpt(excerptSource, tokens),
        wrongCount: Number(entry.wrongCount || 0),
        resolved: Boolean(entry.resolved),
      },
    })
  }

  hits.sort((a, b) => b.score - a.score || b.lastWrongAt - a.lastWrongAt)
  return hits.slice(0, Math.max(1, limit)).map((h) => h.item)
}

function readAllFromStore(db, storeName) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly')
      const req = tx.objectStore(storeName).getAll()
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : [])
      req.onerror = () => resolve([])
    } catch {
      resolve([])
    }
  })
}

async function openExistingStudyDb() {
  if (typeof indexedDB === 'undefined') return null
  if (typeof indexedDB.databases === 'function') {
    try {
      const dbs = await indexedDB.databases()
      if (!dbs.some((info) => info?.name === STUDY_DB_NAME)) return null
    } catch {
      // Fall through to guarded open with onupgradeneeded abort
    }
  }
  return new Promise((resolve) => {
    let aborted = false
    let req
    try {
      req = indexedDB.open(STUDY_DB_NAME)
    } catch {
      resolve(null)
      return
    }
    req.onupgradeneeded = () => {
      // Database did not exist yet; abort immediately so we never create an empty v1 DB.
      aborted = true
      try { req.transaction?.abort() } catch { /* ignore */ }
    }
    req.onsuccess = () => {
      const db = req.result
      if (aborted || !db.objectStoreNames.contains('mistakes')) {
        try { db.close() } catch { /* ignore */ }
        resolve(null)
        return
      }
      resolve(db)
    }
    req.onerror = () => resolve(null)
    req.onblocked = () => resolve(null)
  })
}

/**
 * Search local Study IndexedDB mistakes safely; resolves [] when Study DB is absent or unavailable.
 */
export async function searchStudyMistakes(query, { limit = 6 } = {}) {
  if (!tokenize(query).length) return []
  const db = await openExistingStudyDb()
  if (!db) return []
  try {
    const [mistakes, studySets] = await Promise.all([
      readAllFromStore(db, 'mistakes'),
      db.objectStoreNames.contains('studySets') ? readAllFromStore(db, 'studySets') : Promise.resolve([]),
    ])
    return matchMistakeRecords(mistakes, studySets, query, { limit })
  } finally {
    try { db.close() } catch { /* ignore */ }
  }
}
