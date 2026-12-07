export const GUIDE_SEEN = 'zhenxun.guide.v1'
export const DOCKED_SIDEBAR = '(min-width: 1100px)'
export const DRAWER_WORKBENCH = '(max-width: 1179px)'
export const SIDEBAR_PREFERENCE = 'frameseek.desktop-sidebar'

export function readSettingsTab(hash = typeof window !== 'undefined' ? window.location.hash : '') {
  const match = /^#\/settings(?:\/(model|routing|quiz|env|accounts|runtime))?\/?$/.exec(hash || '')
  if (!match) return null
  return match[1] === 'quiz' ? 'routing' : (match[1] || 'model')
}

export function resolveWorkspaceView({ studyView, desktopApp, inConversation, chatLobby }) {
  return studyView || (desktopApp || inConversation || chatLobby ? 'chat' : 'home')
}

export function rememberConversation(conversation) {
  if (typeof window === 'undefined') return
  const state = { ...window.history.state }
  if (conversation) state.frameSeekConversation = conversation
  else delete state.frameSeekConversation
  window.history.replaceState(state, '')
}
