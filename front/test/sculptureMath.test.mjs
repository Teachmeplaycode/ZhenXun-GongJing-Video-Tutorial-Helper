import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import {
  BREATH,
  WAVE_SPEED,
  composeSheetMatrix,
  curveWave,
  fanAmount,
  frameHop,
  globalBreath,
  sampleSheets,
  twistAngle,
} from '../src/lib/sculptureMath.js'

test('globalBreath oscillates across a cycle with bounded amplitude', () => {
  const samples = [0, 0.25, 0.5, 0.75].map((fraction) => globalBreath(fraction * BREATH.period))
  const spread = Math.max(...samples) - Math.min(...samples)
  assert.ok(spread > 1.2, `expected noticeable breathing swing, got ${spread}`)
  for (const val of samples) {
    assert.ok(Number.isFinite(val) && Math.abs(val) <= 1.05, `unexpected globalBreath value: ${val}`)
  }
})

test('twistAngle does not spin slats chaotically over time', () => {
  for (const u of [0, 0.17, 0.43, 0.89]) {
    assert.equal(twistAngle(u, 0), twistAngle(u, 4.2))
  }
})

test('curveWave / frameHop is smooth and glides sequentially along the curve', () => {
  const sheets = sampleSheets(120)
  const waves = sheets.map((sheet) => frameHop(sheet, 1.4))
  for (let i = 0; i < waves.length; i += 1) {
    const val = waves[i]
    assert.ok(Number.isFinite(val) && val >= 0 && val <= 1, `wave out of bounds: ${val}`)
    const next = waves[(i + 1) % waves.length]
    assert.ok(Math.abs(val - next) < 0.15, `adjacent curve sheets jumped abruptly: ${val} -> ${next}`)
  }
  assert.ok(curveWave(0, 0) > 0.99, 'primary crest starts cleanly at u=0 for t=0')
  assert.ok(curveWave(0.25, 0.25 / WAVE_SPEED) > 0.99, 'crest advances strictly with u = t * WAVE_SPEED')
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
  assert.ok(maxDelta > 0.6, `expected distinct breathing/wave displacement, got ${maxDelta}`)
})
