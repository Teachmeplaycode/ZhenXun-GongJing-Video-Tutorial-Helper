import assert from 'node:assert/strict'
import test from 'node:test'
import { formatShortcut, isMacPlatform, isWindowsPlatform, modKeyLabel } from '../src/lib/platform.js'

test('platform helpers prefer html[data-desktop] when running in Electron', () => {
  const winDoc = { documentElement: { dataset: { desktop: 'win32' } } }
  const macDoc = { documentElement: { dataset: { desktop: 'darwin' } } }

  assert.equal(isWindowsPlatform({ document: winDoc, navigator: { platform: 'MacIntel' } }), true)
  assert.equal(isMacPlatform({ document: winDoc, navigator: { platform: 'MacIntel' } }), false)
  assert.equal(modKeyLabel({ document: winDoc }), 'Ctrl')
  assert.equal(formatShortcut('K', { document: winDoc }), 'Ctrl+K')

  assert.equal(isMacPlatform({ document: macDoc, navigator: { platform: 'Win32' } }), true)
  assert.equal(isWindowsPlatform({ document: macDoc, navigator: { platform: 'Win32' } }), false)
  assert.equal(modKeyLabel({ document: macDoc }), '⌘')
  assert.equal(formatShortcut('K', { document: macDoc }), '⌘K')
})

test('platform helpers fall back to navigator in web browsers', () => {
  const winNav = { userAgentData: { platform: 'Windows' }, platform: 'Win32' }
  const macNav = { platform: 'MacIntel' }
  const linuxNav = { platform: 'Linux x86_64' }

  assert.equal(isWindowsPlatform({ document: null, navigator: winNav }), true)
  assert.equal(formatShortcut('K', { document: null, navigator: winNav }), 'Ctrl+K')
  assert.equal(formatShortcut('Enter', { document: null, navigator: winNav }), 'Ctrl+Enter')

  assert.equal(isMacPlatform({ document: null, navigator: macNav }), true)
  assert.equal(formatShortcut('K', { document: null, navigator: macNav }), '⌘K')

  assert.equal(isMacPlatform({ document: null, navigator: linuxNav }), false)
  assert.equal(isWindowsPlatform({ document: null, navigator: linuxNav }), false)
  assert.equal(modKeyLabel({ document: null, navigator: linuxNav }), 'Ctrl')
})
