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
