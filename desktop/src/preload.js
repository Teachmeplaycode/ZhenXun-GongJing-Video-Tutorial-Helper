'use strict'

const { contextBridge, ipcRenderer } = require('electron')

function markDesktopPlatform() {
  if (document.documentElement) {
    document.documentElement.dataset.desktop = process.platform
  }
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', markDesktopPlatform, { once: true })
} else {
  markDesktopPlatform()
}

contextBridge.exposeInMainWorld('frameSeekDesktop', {
  platform: process.platform,
  onStatus: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('desktop:status', listener)
    return () => ipcRenderer.removeListener('desktop:status', listener)
  },
  retryBoot: () => ipcRenderer.invoke('desktop:retry-boot'),
  autoSetupBackend: () => ipcRenderer.invoke('desktop:auto-setup-backend'),
  pickPython: () => ipcRenderer.invoke('desktop:pick-python'),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  openLogsDir: () => ipcRenderer.invoke('desktop:open-logs-dir'),
  setTheme: (choice) => ipcRenderer.invoke('desktop:set-theme', choice),
})
