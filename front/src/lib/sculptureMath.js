import * as THREE from 'three'
import { SCULPTURE_SETTINGS } from '../config/workspace.js'
import { buildShapePoses, composeMobiusMatrix, composeRibbonMatrix } from './sculptureShapes.js'

// Parametric slat ribbon (design_2.md §7.1, art direction: Rhine Lab PV).
// Shared by the WebGL renderer, the SVG fallback and the DOM timeline.
export const TAU = Math.PI * 2
// width = slat depth, height = ribbon width (across the band), thickness = along the curve
export const SHEET = { width: 3.2, height: 6.8, thickness: 0.065 }
export const SCULPTURE_VIEW = { x: 0.14, y: -0.12, z: -0.06 }
const ROCK_SPEED = { x: 0.07, y: 0.09, z: 0.04 }
const ROCK_AMOUNT = { x: 0.12, y: 0.18, z: 0.045 }
export const TWIST_SPEED = 0 // rad/s (keep slats aligned to ribbon twist rather than spinning independently)
export const BREATH = { amplitude: 0.42, period: 5.2 }
export const WAVE_SPEED = 0.22 // cycles/s gliding strictly in order along curve parameter u

const CONTROL_POINTS = 24
const LOBE_X = 11.2
const LOBE_Y = 6.7
const CROSS_Z = 3.6

export function setSculptureRock(rotation, time, strength = 1) {
  rotation.set(
    SCULPTURE_VIEW.x + Math.sin(time * ROCK_SPEED.x) * ROCK_AMOUNT.x * strength,
    SCULPTURE_VIEW.y + Math.sin(time * ROCK_SPEED.y) * ROCK_AMOUNT.y * strength,
    SCULPTURE_VIEW.z + Math.sin(time * ROCK_SPEED.z) * ROCK_AMOUNT.z * strength,
  )
}

// 3D figure-eight: the two lobes pass in front of / behind each other at the crossing.
function loopPoint(u) {
  const t = u * TAU
  return new THREE.Vector3(LOBE_X * Math.sin(t), LOBE_Y * Math.sin(2 * t), CROSS_Z * Math.cos(t) + 0.8 * Math.sin(3 * t))
}

export function buildCurve() {
  const pts = []
  for (let i = 0; i < CONTROL_POINTS; i += 1) pts.push(loopPoint(i / CONTROL_POINTS))
  return new THREE.CatmullRomCurve3(pts, true, 'centripetal')
}

// Twist of a cross-section. Integer turn count keeps it continuous across the loop seam,
// so slat normals never flip abruptly.
export function twistAngle(u, _time = 0) {
  return TAU * u + 0.28 * Math.sin(TAU * 2 * u)
}

export function globalBreath(time) {
  const phase = (TAU * time) / BREATH.period
  return 0.8 * Math.sin(phase) + 0.2 * Math.sin(2 * phase - 0.45)
}

// Strictly curve-ordered travelling ripple wave (two symmetric smooth crests gliding along u).
export function curveWave(u, time) {
  const phase = TAU * (u - time * WAVE_SPEED)
  const primary = Math.pow(0.5 + 0.5 * Math.cos(phase), 6)
  const secondary = 0.58 * Math.pow(0.5 + 0.5 * Math.cos(phase + Math.PI), 8)
  return Math.min(1, primary + secondary)
}

// Keep a substantial cross-section while letting a smooth ordered breath wave glide along u.
export function bandScale(u, time) {
  return 0.95 + 0.08 * globalBreath(time) + 0.14 * curveWave(u, time)
}

export function breathOffset(u, time) {
  return BREATH.amplitude * Math.sin(TAU * (u - time * WAVE_SPEED))
}

// Smooth sequential swell along the curve.
export function fanAmount(u, time) {
  return Math.pow(0.5 + 0.5 * Math.cos(TAU * (u - time * WAVE_SPEED) - 0.35), 4)
}

export function frameHop(sheet, time) {
  return curveWave(sheet.u, time)
}

// Precompute positions + rotation-minimizing frames (three's computeFrenetFrames does
// parallel transport and spreads the closing correction along a closed curve).
export function sampleSheets(count, wordPoses = []) {
  const curve = buildCurve()
  const frames = curve.computeFrenetFrames(count, true)
  const sheets = []
  const shapePoses = buildShapePoses(count)
  for (let i = 0; i < count; i += 1) {
    const u = i / count
    sheets.push({
      u,
      // per-slat jitter so the scattered part reads as individual pieces
      jitter: Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1,
      position: curve.getPointAt(u),
      tangent: frames.tangents[i].clone(),
      normal: frames.normals[i].clone(),
      binormal: frames.binormals[i].clone(),
      scatterPosition: new THREE.Vector3(
        (((i * 0.61803398875) % 1) * 2 - 1) * SCULPTURE_SETTINGS.scatter.width,
        (((i * 0.754877666) % 1) * 2 - 1) * SCULPTURE_SETTINGS.scatter.height,
        (((i * 0.569840291) % 1) * 2 - 1) * SCULPTURE_SETTINGS.scatter.depth,
      ),
      scatterRotation: new THREE.Quaternion().setFromEuler(new THREE.Euler(
        Math.sin(i * 2.4) * 0.7, Math.cos(i * 1.7) * 0.9, Math.sin(i * 0.8) * Math.PI,
      )),
      shapes: shapePoses[i],
      words: wordPoses.map((poses) => poses[i]),
    })
  }
  return sheets
}

const _a = new THREE.Vector3()
const _e = new THREE.Vector3()
const _t = new THREE.Vector3()
const _tmp = new THREE.Vector3()
const _p = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _scale = new THREE.Vector3()
const _scatterScale = new THREE.Vector3().setScalar(SCULPTURE_SETTINGS.scatter.scale)

// Write the instance matrix for one slat at a given time.
export function composeSheetMatrix(sheet, time, animated, out, spread = 0, shape = 'infinity', wordIndex) {
  if (shape !== 'infinity' && sheet.shapes[shape]) {
    const pose = sheet.shapes[shape]
    if (shape === 'mobius' && animated) composeMobiusMatrix(sheet.u, time, out)
    else if (pose.normal) composeRibbonMatrix(pose, sheet.u, time, animated, out)
    else out.compose(pose.position, pose.quaternion, pose.scale)
    return scatterMatrix(sheet, time, animated, out, spread, wordIndex)
  }
  const { u } = sheet
  const theta = twistAngle(u, time)
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  // a: across-band axis; e: slat depth axis; e × a = tangent (right-handed basis)
  _a.copy(sheet.normal).multiplyScalar(c).addScaledVector(sheet.binormal, s)
  _e.copy(sheet.normal).multiplyScalar(s).addScaledVector(sheet.binormal, -c)
  _t.copy(sheet.tangent)
  _p.copy(sheet.position)

  if (animated) {
    const breath = globalBreath(time)
    _p.multiplyScalar(1 + 0.036 * breath)
    _p.addScaledVector(sheet.normal, breathOffset(u, time))
    const wave = curveWave(u, time)
    if (wave > 0.001) {
      // Uniform sequential domino nod gliding forward along the curve.
      const phi = 0.2 * wave
      const cp = Math.cos(phi)
      const sp = Math.sin(phi)
      _tmp.copy(_t)
      _t.multiplyScalar(cp).addScaledVector(_e, sp)
      _e.multiplyScalar(cp).addScaledVector(_tmp, -sp)
      _p.addScaledVector(_e, 0.95 * wave)
      _p.addScaledVector(sheet.normal, 0.45 * wave)
    }
    _a.multiplyScalar(bandScale(u, time))
    _e.multiplyScalar(1 + 0.22 * wave)
  } else {
    _a.multiplyScalar(1)
  }
  out.makeBasis(_e, _a, _t)
  out.setPosition(_p)
  return scatterMatrix(sheet, time, animated, out, spread, wordIndex)
}

function scatterMatrix(sheet, time, animated, out, spread, wordIndex) {
  if (spread > 0) {
    out.decompose(_p, _q, _scale)
    const word = sheet.words[wordIndex]
    _p.lerp(word ? word.position : sheet.scatterPosition, spread)
    if (animated) {
      const drift = word ? SCULPTURE_SETTINGS.scatterText.drift : 0.35
      _p.x += Math.sin(time * 0.3 + sheet.u * TAU) * drift * spread
      _p.y += Math.cos(time * 0.25 + sheet.u * TAU) * drift * spread
    }
    _q.slerp(word ? word.rotation : sheet.scatterRotation, spread)
    _scale.lerp(word ? word.scale : _scatterScale, spread)
    out.compose(_p, _q, _scale)
  }
  return out
}
