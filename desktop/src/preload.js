'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('frameSeekDesktop', {
  platform: process.platform,
  onStatus: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('desktop:status', listener)
    return () => ipcRenderer.removeListener('desktop:status', listener)
  },
  retryBoot: () => ipcRenderer.invoke('desktop:retry-boot'),
  pickPython: () => ipcRenderer.invoke('desktop:pick-python'),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  openLogsDir: () => ipcRenderer.invoke('desktop:open-logs-dir'),
})
