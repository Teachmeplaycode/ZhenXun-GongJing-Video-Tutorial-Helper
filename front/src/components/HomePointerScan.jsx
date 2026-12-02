import React, { useLayoutEffect, useRef } from 'react'
import gsap from 'gsap'

const SCAN_MEDIA = '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)'
const POOL = 9
const GRID = 4
const LOCK_MS = 260
const OUT_MS = 200
const TAGS = ['按钮', '菜单', '面板', '图层', '工具栏', '步骤', '字幕', '时间轴', '光标']
const HEX = '0123456789ABCDEF'
const LINK_GAP = 8

const { random } = gsap.utils
const snap = (value) => Math.round(value / GRID) * GRID
const pick = (list) => list[Math.floor(Math.random() * list.length)]
const hex = () => pick(HEX) + pick(HEX)
const score = () => (0.5 + Math.random() * 0.49).toFixed(2)

// Detection boxes pop up at random spots around the pointer, lock on, read out a label and vanish.
// Each box stays tethered to the pointer by a leader line while it is on screen.
export default function HomePointerScan({ active }) {
  const layerRef = useRef(null)

  useLayoutEffect(() => {
    if (!active) return undefined
    const layer = layerRef.current
    const viewport = document.documentElement
    const media = gsap.matchMedia(layer)

    media.add(SCAN_MEDIA, () => {
      const timers = new Set()
      const later = (fn, ms) => {
        const id = window.setTimeout(() => { timers.delete(id); fn() }, ms)
        timers.add(id)
        return id
      }
      const links = layer.querySelectorAll('.home-scan__link')
      const boxes = Array.from(layer.querySelectorAll('.home-scan__box'), (node, index) => ({
        node,
        link: links[index],
        rect: { left: 0, top: 0, width: 0, height: 0 },
        id: node.querySelector('.home-scan__id'),
        tag: node.querySelector('.home-scan__tag'),
        busy: false,
      }))
      const pointer = { x: 0, y: 0, movedAt: 0 }
      let present = false
      let spawnTimer = 0
      let frame = 0

      // Run from the pointer to the nearest point on each box's edge.
      const draw = () => {
        frame = 0
        let any = false
        for (const box of boxes) {
          if (!box.busy) continue
          any = true
          const { left, top, width, height } = box.rect
          const tx = gsap.utils.clamp(left, left + width, pointer.x)
          const ty = gsap.utils.clamp(top, top + height, pointer.y)
          const dx = tx - pointer.x
          const dy = ty - pointer.y
          const length = Math.hypot(dx, dy)
          if (length < LINK_GAP * 2) {
            box.link.style.visibility = 'hidden'
            continue
          }
          box.link.style.visibility = ''
          box.link.setAttribute('x1', pointer.x + dx / length * LINK_GAP)
          box.link.setAttribute('y1', pointer.y + dy / length * LINK_GAP)
          box.link.setAttribute('x2', tx)
          box.link.setAttribute('y2', ty)
        }
        if (any || present) frame = window.requestAnimationFrame(draw)
      }
      const wake = () => {
        if (!frame) frame = window.requestAnimationFrame(draw)
      }

      const setPhase = (box, phase) => {
        // Restart the CSS animation for the new phase.
        for (const node of [box.node, box.link]) {
          node.dataset.phase = ''
          void node.getBoundingClientRect()
          node.dataset.phase = phase
        }
      }

      const scramble = (box, final, ticks) => {
        if (!ticks) {
          box.id.textContent = final
          return
        }
        box.id.textContent = final.startsWith('#')
          ? `#${hex()}`
          : `0.${pick(HEX.slice(0, 10))}${pick(HEX.slice(0, 10))}`
        later(() => box.busy && scramble(box, final, ticks - 1), 42)
      }

      const spawn = () => {
        const box = boxes.find((item) => !item.busy)
        if (!box) return
        const bounds = layer.getBoundingClientRect()
        // At most one box locks onto the pointer at a time.
        const lockOn = Math.random() < 0.22 && !boxes.some((item) => item.busy && item.node.dataset.variant === 'lock')
        let width
        let height
        let cx
        let cy
        if (lockOn) {
          // Frame whatever sits under the pointer.
          width = random(44, 84)
          height = width * random(0.62, 1)
          cx = pointer.x + random(-6, 6)
          cy = pointer.y + random(-6, 6)
        } else {
          width = random([18, 28, 40, 56, 72, 96, 120, 148])
          height = width * random([0.36, 0.56, 0.75, 1, 1.25])
          const angle = random(0, Math.PI * 2)
          const reach = 36 + Math.pow(Math.random(), 0.7) * 210
          cx = pointer.x + Math.cos(angle) * reach
          cy = pointer.y + Math.sin(angle) * reach * 0.72
        }
        width = Math.max(16, snap(width))
        height = Math.max(12, snap(height))
        const left = snap(gsap.utils.clamp(8, bounds.width - width - 8, cx - width / 2))
        const top = snap(gsap.utils.clamp(22, bounds.height - height - 8, cy - height / 2))
        Object.assign(box.node.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })
        box.rect = { left, top, width, height }

        const variant = lockOn ? 'lock' : random(['plain', 'plain', 'outline', 'outline', 'hatch'])
        box.node.dataset.variant = variant
        box.link.dataset.variant = variant
        box.node.classList.toggle('home-scan__box--tiny', width < 40)
        const words = lockOn || Math.random() < 0.4
        box.tag.textContent = words ? pick(TAGS) : ''
        box.busy = true
        wake()

        setPhase(box, 'lock')
        scramble(box, lockOn ? score() : Math.random() < 0.5 ? `#${hex()}` : score(), 6 + Math.floor(Math.random() * 4))
        const hold = lockOn ? random(900, 1500) : random(380, 1200)
        later(() => {
          if (!box.busy) return
          setPhase(box, Math.random() < 0.3 ? 'glitch' : 'hold')
        }, LOCK_MS)
        later(() => release(box), LOCK_MS + hold)
      }

      const release = (box) => {
        if (!box.busy || box.node.dataset.phase === 'out') return
        setPhase(box, 'out')
        later(() => {
          box.node.dataset.phase = ''
          box.link.dataset.phase = ''
          box.busy = false
        }, OUT_MS)
      }

      const loop = () => {
        if (!present) return
        spawn()
        const moving = performance.now() - pointer.movedAt < 400
        spawnTimer = later(loop, moving ? random(70, 220) : random(220, 560))
      }

      const stop = () => {
        if (!present) return
        present = false
        window.clearTimeout(spawnTimer)
        boxes.forEach(release)
      }

      const moveTo = (clientX, clientY) => {
        const bounds = layer.getBoundingClientRect()
        if (!bounds.width || !bounds.height) return
        pointer.x = clientX - bounds.left
        pointer.y = clientY - bounds.top
        pointer.movedAt = performance.now()
        wake()
        if (present) return
        present = true
        loop()
      }

      const follow = (event) => {
        if (event.pointerType === 'mouse' && !document.hidden) moveTo(event.clientX, event.clientY)
      }
      const resume = () => {
        if (present || document.hidden || !document.hasFocus()) return
        const hovered = Array.from(document.querySelectorAll(':hover')).at(-1)
        if (!hovered) return
        const bounds = hovered.getBoundingClientRect()
        moveTo(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
      }
      const updateVisibility = () => {
        if (document.hidden) stop()
        else resume()
      }

      viewport.addEventListener('pointerenter', follow, { passive: true })
      viewport.addEventListener('pointerleave', stop, { passive: true })
      window.addEventListener('pointermove', follow, { capture: true, passive: true })
      window.addEventListener('blur', stop)
      window.addEventListener('focus', resume)
      document.addEventListener('visibilitychange', updateVisibility)
      resume()
      return () => {
        present = false
        timers.forEach((id) => window.clearTimeout(id))
        window.cancelAnimationFrame(frame)
        boxes.forEach((box) => { box.busy = false; box.node.dataset.phase = ''; box.link.dataset.phase = '' })
        viewport.removeEventListener('pointerenter', follow)
        viewport.removeEventListener('pointerleave', stop)
        window.removeEventListener('pointermove', follow, true)
        window.removeEventListener('blur', stop)
        window.removeEventListener('focus', resume)
        document.removeEventListener('visibilitychange', updateVisibility)
      }
    })
    return () => media.revert()
  }, [active])

  return (
    <div className="home-scan-layer" aria-hidden="true" data-exit ref={layerRef}>
      <svg className="home-scan__links">
        {Array.from({ length: POOL }, (_, index) => <line className="home-scan__link" key={index} />)}
      </svg>
      {Array.from({ length: POOL }, (_, index) => (
        <div className="home-scan__box" key={index}>
          <span className="home-scan__label"><span className="home-scan__tag" /><span className="home-scan__id" /></span>
        </div>
      ))}
    </div>
  )
}
