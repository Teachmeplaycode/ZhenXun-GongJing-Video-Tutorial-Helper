import { useLayoutEffect, useRef } from 'react'
import { prefersReducedMotion } from './motion'

// Some controls disappear when they open a window, so keep the geometry, not the node.
export function captureWindowOrigin(control) {
  const bounds = control?.getBoundingClientRect?.()
  if (!bounds?.width || !bounds.height) return null
  const { left, top, width, height } = bounds
  return { x: left + width / 2, y: top + height / 2, width, height }
}

export function animateWindowFrom(panel, origin, duration = 340) {
  if (!panel || !origin || prefersReducedMotion() || typeof panel.animate !== 'function') return undefined

  // Measure the final position without the centered fallback animation.
  panel.setAttribute('data-window-origin', '')
  const { left, top, width, height } = panel.getBoundingClientRect()
  if (!width || !height) {
    panel.removeAttribute('data-window-origin')
    return undefined
  }

  const travelX = origin.x - (left + width / 2)
  const travelY = origin.y - (top + height / 2)
  const originScale = Math.max(origin.width / width, origin.height / height)
  const startScale = Math.min(0.34, Math.max(0.16, originScale))
  const animation = panel.animate([
    { translate: `${travelX}px ${travelY}px`, scale: startScale, opacity: 0.36, transformOrigin: 'center' },
    { translate: '0px 0px', scale: 1, opacity: 1, transformOrigin: 'center' },
  ], { duration, easing: 'cubic-bezier(0.215, 0.61, 0.355, 1)', fill: 'backwards' })

  return () => animation.cancel()
}

export function useWindowMotion(origin) {
  const panel = useRef(null)
  useLayoutEffect(() => animateWindowFrom(panel.current, origin), [origin])
  return panel
}
