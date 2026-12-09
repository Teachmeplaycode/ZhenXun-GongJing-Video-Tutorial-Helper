/**
 * Lightweight OS / shortcut-label helpers that work in both Electron desktop
 * (via html[data-desktop]) and regular web browsers (Edge/Chrome/Firefox/Safari).
 */

function readDesktopPlatform(doc) {
  const target = doc === undefined
    ? (typeof document !== 'undefined' ? document : null)
    : doc
  const value = target?.documentElement?.dataset?.desktop
  return typeof value === 'string' && value ? value : null
}

function readNavigatorHint(nav) {
  const target = nav === undefined
    ? (typeof navigator !== 'undefined' ? navigator : null)
    : nav
  if (!target) return ''
  return String(
    target.userAgentData?.platform
    || target.platform
    || target.userAgent
    || '',
  )
}

export function isMacPlatform(env = {}) {
  const desktop = readDesktopPlatform(env.document)
  if (desktop) return desktop === 'darwin'
  return /mac|iphone|ipad|ipod/i.test(readNavigatorHint(env.navigator))
}

export function isWindowsPlatform(env = {}) {
  const desktop = readDesktopPlatform(env.document)
  if (desktop) return desktop === 'win32'
  return /win/i.test(readNavigatorHint(env.navigator))
}

export function modKeyLabel(env = {}) {
  return isMacPlatform(env) ? '⌘' : 'Ctrl'
}

export function formatShortcut(key, env = {}) {
  return isMacPlatform(env) ? `⌘${key}` : `Ctrl+${key}`
}
