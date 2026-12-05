<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

/**
 * ASCII halftone backdrop: character density follows a slow drifting field that is
 * concentrated in the corners (like a halftone wash) and ripples around the pointer.
 */
const props = withDefaults(defineProps<{ intensity?: number }>(), { intensity: 1 })

const canvas = ref<HTMLCanvasElement | null>(null)
const RAMP = ' ·.:-=+*o#%@'
const CELL_W = 11
const CELL_H = 16
const FPS = 22

let raf = 0
let last = 0
let cols = 0
let rows = 0
let ctx: CanvasRenderingContext2D | null = null
let pointer = { x: -9999, y: -9999, energy: 0 }
let reduced = false

function resize() {
  const element = canvas.value
  if (!element) return
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const width = window.innerWidth
  const height = window.innerHeight
  element.width = width * dpr
  element.height = height * dpr
  element.style.width = `${width}px`
  element.style.height = `${height}px`
  ctx = element.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.font = `500 12px ${getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'monospace'}`
  ctx.textBaseline = 'top'
  cols = Math.ceil(width / CELL_W)
  rows = Math.ceil(height / CELL_H)
  if (reduced) draw(0)
}

function smooth(edge: number, value: number) {
  const t = Math.min(1, Math.max(0, value / edge))
  return t * t * (3 - 2 * t)
}

function draw(time: number) {
  if (!ctx) return
  const t = time / 1000
  const width = cols * CELL_W
  const height = rows * CELL_H
  ctx.clearRect(0, 0, width, height)
  const aspect = width / Math.max(1, height)
  // Narrow screens put text over the corners, so keep the field quieter there.
  const scale = props.intensity * (width < 720 ? 0.55 : 1)
  pointer.energy *= 0.96
  for (let row = 0; row < rows; row += 1) {
    const ny = row / rows
    for (let col = 0; col < cols; col += 1) {
      const nx = col / cols
      // Corner washes: strongest bottom-left and top-right, fading toward the reading area.
      const bottomLeft = 1 - smooth(0.62, Math.hypot(nx * aspect * 0.8, (1 - ny)))
      const topRight = 1 - smooth(0.5, Math.hypot((1 - nx) * aspect * 0.8, ny))
      const edge = Math.max(bottomLeft, topRight * 0.85, (1 - smooth(0.06, ny)) * 0.25)
      const field = 0.5 + 0.5 * Math.sin(nx * 9 + t * 0.45 + Math.sin(ny * 6 - t * 0.35) * 1.6) * Math.cos(ny * 7 - t * 0.3 + nx * 2)
      let value = edge * (0.35 + field * 0.75)
      if (pointer.energy > 0.02) {
        const dx = col * CELL_W - pointer.x
        const dy = row * CELL_H - pointer.y
        const distance = Math.hypot(dx, dy)
        if (distance < 220) value += (1 - distance / 220) * pointer.energy * (0.55 + 0.45 * Math.sin(distance / 14 - t * 5))
      }
      value *= scale
      if (value < 0.08) continue
      const index = Math.min(RAMP.length - 1, Math.floor(value * (RAMP.length - 1)))
      ctx.fillStyle = `rgb(30 43 224 / ${Math.min(0.85, 0.12 + value * 0.6)})`
      ctx.fillText(RAMP[index], col * CELL_W, row * CELL_H)
    }
  }
}

function loop(time: number) {
  raf = requestAnimationFrame(loop)
  if (document.hidden || time - last < 1000 / FPS) return
  last = time
  draw(time)
}

function onPointer(event: PointerEvent) {
  pointer = { x: event.clientX, y: event.clientY, energy: Math.min(1, pointer.energy + 0.25) }
}

onMounted(() => {
  reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  resize()
  window.addEventListener('resize', resize)
  if (reduced) return
  window.addEventListener('pointermove', onPointer, { passive: true })
  raf = requestAnimationFrame(loop)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', resize)
  window.removeEventListener('pointermove', onPointer)
})
</script>

<template>
  <canvas ref="canvas" class="ascii-field" aria-hidden="true" />
</template>
