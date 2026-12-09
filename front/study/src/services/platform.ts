function readDesktopPlatform(): string | null {
  if (typeof document === 'undefined') return null
  const value = document.documentElement?.dataset?.desktop
  return value || null
}

function readNavigatorHint(): string {
  if (typeof navigator === 'undefined') return ''
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  return String(nav.userAgentData?.platform || navigator.platform || navigator.userAgent || '')
}

export function isMacPlatform(): boolean {
  const desktop = readDesktopPlatform()
  if (desktop) return desktop === 'darwin'
  return /mac|iphone|ipad|ipod/i.test(readNavigatorHint())
}

export function modKeyLabel(): string {
  return isMacPlatform() ? '⌘' : 'Ctrl'
}

export function formatShortcut(key: string): string {
  return isMacPlatform() ? `⌘${key}` : `Ctrl+${key}`
}
