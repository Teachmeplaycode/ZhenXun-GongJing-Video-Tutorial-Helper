import type { ImportedText, StudyAsset, StudySet } from '../../types'
import { importedAssetsToStudyAssets } from './ocrVisuals'

async function assetKey(blob: Blob) {
  const bytes = await blob.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return new Uint8Array(digest).join(',')
}

export async function prepareQuestionFigureAssets(set: StudySet, result: ImportedText, previous: StudyAsset[]) {
  const known = new Map<string, string[]>()
  const byId = new Map<string, string>()
  const assets: StudyAsset[] = []
  if (!result.figureAssets?.length) return { assets, byId }
  for (const asset of previous) {
    if (asset.id === set.sourceAssetId) continue
    const key = await assetKey(asset.blob)
    const ids = known.get(key) ?? []
    ids.push(asset.id)
    known.set(key, ids)
  }
  for (const asset of importedAssetsToStudyAssets(result.figureAssets, set.id)) {
    const key = await assetKey(asset.blob)
    const existingId = known.get(key)?.shift()
    byId.set(asset.id, existingId ?? asset.id)
    if (!existingId) assets.push(asset)
  }
  return { assets, byId }
}
