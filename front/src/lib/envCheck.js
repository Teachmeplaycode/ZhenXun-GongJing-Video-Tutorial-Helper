const PRIORITY = {
  alcedo: 0,
  study: 1,
  ffmpeg: 2,
  playwright: 3,
  asr_local: 4,
}

export function missingRequiredItems(items) {
  if (!Array.isArray(items)) return []
  return items
    .filter((item) => item && !item.optional && !item.installed)
    .sort((a, b) => (PRIORITY[a.id] ?? 99) - (PRIORITY[b.id] ?? 99))
}

export function installableMissingItems(items) {
  return missingRequiredItems(items).filter((item) => Boolean(item.installable))
}

export function hasConfiguredCloudKey(settingsValues) {
  if (!settingsValues || typeof settingsValues !== 'object') return false
  return Boolean(
    settingsValues.LLM_API_KEY?.configured
    || settingsValues.DEEPSEEK_API_KEY?.configured
    || settingsValues.VISION_API_KEY?.configured,
  )
}

export function pickRecommendedLocalModel(localStatus) {
  const candidates = Array.isArray(localStatus?.catalog)
    ? localStatus.catalog.filter((item) => item && item.recommended && item.fits !== false)
    : []
  if (candidates.length) return candidates[0]
  return { model: 'qwen3.5:9b', label: 'Qwen 3.5 9B（文本 + 视觉一体）', sizeBytes: 0 }
}

export function needsCloudApiSetup({ settingsValues, localStatus = null, installedModels = [] } = {}) {
  if (!settingsValues) return false
  if (hasConfiguredCloudKey(settingsValues)) return false
  const localRunning = Boolean(localStatus?.running)
  const hasModels = Array.isArray(installedModels) && installedModels.length > 0
  return !(localRunning && hasModels)
}

export function needsLocalAiSetup({ settingsValues, localStatus, installedModels = [] } = {}) {
  if (!settingsValues || !localStatus) return false
  return needsCloudApiSetup({ settingsValues, localStatus, installedModels })
}
