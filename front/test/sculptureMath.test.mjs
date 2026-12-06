import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { BREATH, composeSheetMatrix, fanAmount, frameHop, globalBreath, sampleSheets } from '../src/lib/sculptureMath.js'

test('globalBreath oscillates across a cycle with bounded amplitude', () => {
  const samples = [0, 0.25, 0.5, 0.75].map((fraction) => globalBreath(fraction * BREATH.period))
  const spread = Math.max(...samples) - Math.min(...samples)
  assert.ok(spread > 1.2, `expected noticeable breathing swing, got ${spread}`)
  for (const val of samples) {
    assert.ok(Number.isFinite(val) && Math.abs(val) <= 1.05, `unexpected globalBreath value: ${val}`)
  }
})

test('frameHop stays in [0, 1] and gives adjacent sheets distinct hopping impulses', () => {
  const sheets = sampleSheets(48)
  const hops = sheets.map((sheet) => frameHop(sheet, 2.7))
  for (const hop of hops) {
    assert.ok(Number.isFinite(hop) && hop >= 0 && hop <= 1, `hop out of bounds: ${hop}`)
  }
  assert.ok(Math.max(...hops) > 0.2, 'expected active hop impulse on some sheets')
  assert.ok(Math.min(...hops) < 0.05, 'expected non-uniform resting sheets')
  assert.ok(fanAmount(0.125, 0) >= 0)
})

test('composeSheetMatrix produces finite matrices and visible animated displacement vs static', () => {
  const sheets = sampleSheets(24)
  const staticMat = new THREE.Matrix4()
  const animMat = new THREE.Matrix4()
  const staticPos = new THREE.Vector3()
  const animPos = new THREE.Vector3()
  let maxDelta = 0

  for (const sheet of sheets) {
    composeSheetMatrix(sheet, 2.3, false, staticMat)
    composeSheetMatrix(sheet, 2.3, true, animMat)
    assert.ok(staticMat.elements.every(Number.isFinite))
    assert.ok(animMat.elements.every(Number.isFinite))
    staticPos.setFromMatrixPosition(staticMat)
    animPos.setFromMatrixPosition(animMat)
    maxDelta = Math.max(maxDelta, staticPos.distanceTo(animPos))
  }
  assert.ok(maxDelta > 0.6, `expected distinct breathing/hop displacement, got ${maxDelta}`)
})
