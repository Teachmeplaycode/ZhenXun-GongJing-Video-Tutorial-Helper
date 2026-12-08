import { QUESTION_TYPES, type ImportMode, type KnowledgePoint, type ParsedQuestion, type QuestionOption, type QuestionType, type StudyAsset, type StudySet } from '../../types'
import { normalizeRichQuestionText } from '../questions/richTextBlocks'
import { restoreQuestionType } from '../questions/questionTypes'
import { createId } from '../../stores/reviewHelpers'

export const BANK_ARCHIVE_FORMAT = 'frameseek-study-bank'
export const BANK_ARCHIVE_VERSION = 1
const MAX_ARCHIVE_TEXT_LENGTH = 25 * 1024 * 1024
const VALID_TYPES = new Set<string>(QUESTION_TYPES)
const VALID_ORIGINS = new Set<string>(['questions', 'material', 'knowledge'])

export type SerializedBankAsset = {
  id: string
  mimeType: string
  width: number
  height: number
  dataUrl: string
}

export type StudyBankArchive = {
  format: typeof BANK_ARCHIVE_FORMAT
  version: typeof BANK_ARCHIVE_VERSION
  exportedAt: number
  studySet: Omit<StudySet, 'id' | 'sourceAssetId' | 'inspectedDocument' | 'aiOrganization' | 'docxFigureRecovery'>
  assets: SerializedBankAsset[]
}

export function isBankArchiveFileName(fileName: string): boolean {
  return /\.json$/i.test(String(fileName || '').trim())
}

export function sanitizeExportFileName(title: string): string {
  const cleaned = String(title || '题库')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return `${cleaned || '题库'}.frameseek.json`
}

async function blobToDataUrl(blob: Blob, fallbackMime: string): Promise<string> {
  const mime = (blob.type || fallbackMime || 'image/png').split(';')[0].trim()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

function dataUrlToBlob(dataUrl: string, expectedMime: string): Blob {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(dataUrl || ''))
  if (!match) throw new Error('题库图片数据格式无效')
  const mime = (match[1] || expectedMime || 'image/png').trim()
  if (!mime.startsWith('image/')) throw new Error(`不支持的题库附件类型：${mime}`)
  const payload = match[3] || ''
  if (match[2]) {
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return new Blob([bytes], { type: mime })
  }
  return new Blob([decodeURIComponent(payload)], { type: mime })
}

function collectReferencedAssetIds(set: StudySet): Set<string> {
  const ids = new Set<string>()
  for (const q of set.questions || []) {
    for (const fid of q.figureAssetIds || []) if (fid) ids.add(fid)
    for (const eid of q.explanationFigureAssetIds || []) if (eid) ids.add(eid)
    if (q.visual?.assetId) ids.add(q.visual.assetId)
  }
  for (const uid of set.unassignedFigureAssetIds || []) if (uid) ids.add(uid)
  if (set.sourceAssetId) ids.delete(set.sourceAssetId)
  return ids
}

export async function serializeStudyBankArchive(set: StudySet, allAssets: StudyAsset[] = []): Promise<string> {
  if (set.inspectedDocument && set.aiOrganization && set.aiOrganization.status !== 'complete') {
    throw new Error('题库仍在整理中，请等待整理完成后再导出')
  }
  const wantedIds = collectReferencedAssetIds(set)
  const serializedAssets: SerializedBankAsset[] = []
  for (const asset of allAssets) {
    if (!wantedIds.has(asset.id)) continue
    if (!(asset.mimeType || asset.blob?.type || '').startsWith('image/')) continue
    serializedAssets.push({
      id: asset.id,
      mimeType: asset.mimeType || asset.blob.type || 'image/png',
      width: Number.isFinite(asset.width) ? asset.width : 0,
      height: Number.isFinite(asset.height) ? asset.height : 0,
      dataUrl: await blobToDataUrl(asset.blob, asset.mimeType),
    })
  }

  const clone = JSON.parse(JSON.stringify(set)) as Record<string, unknown>
  delete clone.id
  delete clone.sourceAssetId
  delete clone.inspectedDocument
  delete clone.aiOrganization
  delete clone.docxFigureRecovery
  delete clone.ocr

  const archive: StudyBankArchive = {
    format: BANK_ARCHIVE_FORMAT,
    version: BANK_ARCHIVE_VERSION,
    exportedAt: Date.now(),
    studySet: clone as StudyBankArchive['studySet'],
    assets: serializedAssets,
  }
  return JSON.stringify(archive, null, 2)
}

export async function downloadStudyBankArchive(set: StudySet, allAssets: StudyAsset[] = []): Promise<string> {
  const jsonText = await serializeStudyBankArchive(set, allAssets)
  const fileName = sanitizeExportFileName(set.title || set.sourceFile)
  if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return fileName
}

function sanitizeOptions(raw: unknown): QuestionOption[] {
  if (!Array.isArray(raw)) return []
  const out: QuestionOption[] = []
  for (const opt of raw) {
    if (!opt || typeof opt !== 'object') continue
    const rec = opt as Record<string, unknown>
    const label = typeof rec.label === 'string' ? rec.label.trim() : ''
    const text = typeof rec.text === 'string' ? rec.text : ''
    if (label && text.trim()) out.push({ label, text })
  }
  return out
}

function sanitizeKnowledge(raw: unknown): KnowledgePoint[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const out: KnowledgePoint[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : createId('kp')
    const title = typeof rec.title === 'string' ? rec.title.trim() : ''
    if (!title || seen.has(id)) continue
    seen.add(id)
    const imp = rec.importance === 1 || rec.importance === 2 || rec.importance === 3 ? rec.importance : 2
    out.push({
      id,
      title,
      chapter: typeof rec.chapter === 'string' ? rec.chapter : '',
      summary: typeof rec.summary === 'string' ? rec.summary : '',
      keyPoints: Array.isArray(rec.keyPoints) ? rec.keyPoints.filter((v): v is string => typeof v === 'string') : [],
      terms: Array.isArray(rec.terms) ? rec.terms.filter((v): v is string => typeof v === 'string') : [],
      importance: imp,
      prerequisites: Array.isArray(rec.prerequisites) ? rec.prerequisites.filter((v): v is string => typeof v === 'string') : [],
      related: Array.isArray(rec.related) ? rec.related.filter((v): v is string => typeof v === 'string') : [],
    })
  }
  return out.length ? out : undefined
}

function remapIds(ids: unknown, assetIdMap: Map<string, string>): string[] | undefined {
  if (!Array.isArray(ids)) return undefined
  const mapped = ids
    .filter((id): id is string => typeof id === 'string')
    .map((id) => assetIdMap.get(id))
    .filter((id): id is string => Boolean(id))
  return mapped.length ? mapped : undefined
}

function sanitizeQuestions(raw: unknown, assetIdMap: Map<string, string>): ParsedQuestion[] {
  if (!Array.isArray(raw)) return []
  const out: ParsedQuestion[] = []
  const seenIds = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = { ...(item as Record<string, unknown>) }
    const rawType = typeof rec.type === 'string' && VALID_TYPES.has(rec.type) ? (rec.type as QuestionType) : 'short'
    const stem = typeof rec.stem === 'string' ? rec.stem : ''
    const figureAssetIds = remapIds(rec.figureAssetIds, assetIdMap)
    const explanationFigureAssetIds = remapIds(rec.explanationFigureAssetIds, assetIdMap)
    let visual = rec.visual && typeof rec.visual === 'object' ? { ...(rec.visual as Record<string, unknown>) } : undefined
    if (visual) {
      const mappedVisualId = typeof visual.assetId === 'string' ? assetIdMap.get(visual.assetId) : undefined
      if (mappedVisualId) visual.assetId = mappedVisualId
      else visual = undefined
    }
    if (!stem.trim() && !figureAssetIds?.length && !visual) continue
    let id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : createId('q')
    if (seenIds.has(id)) id = createId('q')
    seenIds.add(id)

    const base: ParsedQuestion = {
      ...(rec as unknown as ParsedQuestion),
      id,
      type: rawType,
      stem,
      options: sanitizeOptions(rec.options),
      answer: typeof rec.answer === 'string' ? rec.answer : '',
      explanation: typeof rec.explanation === 'string' ? rec.explanation : undefined,
      raw: typeof rec.raw === 'string' ? rec.raw : stem,
      confidence: typeof rec.confidence === 'number' && Number.isFinite(rec.confidence) ? rec.confidence : 1,
      warnings: Array.isArray(rec.warnings) ? rec.warnings.filter((w): w is string => typeof w === 'string') : [],
      enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
      figureAssetIds,
      explanationFigureAssetIds,
      visual: visual as ParsedQuestion['visual'],
    }
    if (!figureAssetIds) delete base.figureAssetIds
    if (!explanationFigureAssetIds) delete base.explanationFigureAssetIds
    if (!visual) delete base.visual
    base.stem = normalizeRichQuestionText(base.stem)
    if (base.answer && base.type !== 'code') base.answer = normalizeRichQuestionText(base.answer)
    if (base.explanation) base.explanation = normalizeRichQuestionText(base.explanation)
    out.push(restoreQuestionType(base))
  }
  return out
}

export function parseStudyBankArchive(rawText: string, fileName = 'imported.frameseek.json'): { studySet: StudySet; assets: StudyAsset[] } {
  if (!rawText || rawText.length > MAX_ARCHIVE_TEXT_LENGTH) {
    throw new Error('题库文件为空或体积超出 25MB 限制')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error('题库 JSON 格式无效，请确认文件为导出的 .frameseek.json 题库包')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('题库文件内容无效')
  }
  const root = parsed as Record<string, unknown>
  if (root.format !== BANK_ARCHIVE_FORMAT || !root.studySet || typeof root.studySet !== 'object') {
    throw new Error('不是有效的帧寻题库包（缺少 frameseek-study-bank 标识）')
  }

  const now = Date.now()
  const newSetId = createId('set')
  const assetIdMap = new Map<string, string>()
  const assets: StudyAsset[] = []

  if (Array.isArray(root.assets)) {
    for (const item of root.assets) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const oldId = typeof rec.id === 'string' ? rec.id.trim() : ''
      const dataUrl = typeof rec.dataUrl === 'string' ? rec.dataUrl : ''
      if (!oldId || !dataUrl || assetIdMap.has(oldId)) continue
      const mimeType = typeof rec.mimeType === 'string' && rec.mimeType.startsWith('image/') ? rec.mimeType : 'image/png'
      const blob = dataUrlToBlob(dataUrl, mimeType)
      const newAssetId = createId('asset')
      assetIdMap.set(oldId, newAssetId)
      assets.push({
        id: newAssetId,
        studySetId: newSetId,
        mimeType: blob.type || mimeType,
        width: typeof rec.width === 'number' && Number.isFinite(rec.width) ? rec.width : 0,
        height: typeof rec.height === 'number' && Number.isFinite(rec.height) ? rec.height : 0,
        blob,
        createdAt: now,
      })
    }
  }

  const rawSet = root.studySet as Record<string, unknown>
  const questions = sanitizeQuestions(rawSet.questions, assetIdMap)
  const knowledge = sanitizeKnowledge(rawSet.knowledge)
  if (!questions.length && !knowledge?.length) {
    throw new Error('题库包中没有可导入的题目或知识点')
  }

  const fallbackTitle = fileName.replace(/\.(?:frameseek\.)?json$/i, '').trim() || '导入题库'
  const title = (typeof rawSet.title === 'string' && rawSet.title.trim() ? rawSet.title.trim() : fallbackTitle).slice(0, 120)
  const sourceFile = (typeof rawSet.sourceFile === 'string' && rawSet.sourceFile.trim() ? rawSet.sourceFile.trim() : fileName).slice(0, 160)
  const origin = typeof rawSet.origin === 'string' && VALID_ORIGINS.has(rawSet.origin) ? (rawSet.origin as ImportMode) : undefined
  const unassignedFigureAssetIds = remapIds(rawSet.unassignedFigureAssetIds, assetIdMap)

  const studySet: StudySet = {
    id: newSetId,
    title,
    sourceFile,
    questions,
    ...(knowledge ? { knowledge } : {}),
    ...(origin ? { origin } : {}),
    ...(unassignedFigureAssetIds ? { unassignedFigureAssetIds } : {}),
    aiSupplemented: true,
    createdAt: now,
    updatedAt: now,
  }
  return { studySet, assets }
}
