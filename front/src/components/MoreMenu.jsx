import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconChevronDown, IconMore } from './Icons'
import { animateWindowFrom, captureWindowOrigin } from '../lib/window-motion'

// The top bar's 「更多」: the things used now and then (docs, settings, theme, one's accounts, the home
// visual, the run id) in one menu, so the bar itself keeps only what is used all the time. Items are
// ordinary buttons passed in as children; a click closes the menu unless the item says data-keep-open
// (the theme cycles in place). Escape or a click outside closes it and gives focus back to the button.
export default function MoreMenu({ children, footer = null, label = '更多', className = '' }) {
  const [open, setOpen] = useState(false)
  const root = useRef(null)
  const button = useRef(null)
  const panel = useRef(null)
  const origin = useRef(null)

  useLayoutEffect(() => {
    if (open) return animateWindowFrom(panel.current, origin.current, 160)
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const away = (e) => { if (!root.current?.contains(e.target)) setOpen(false) }
    const key = (e) => {
      if (e.key === 'Escape') { setOpen(false); button.current?.focus() }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...root.current.querySelectorAll('[role^="menuitem"]')]
        const at = items.indexOf(document.activeElement)
        const next = items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]
        next?.focus()
        e.preventDefault()
      }
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    root.current?.querySelector('[role^="menuitem"]')?.focus()
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key) }
  }, [open])

  return (
    <div className={`more-menu ${className}`} ref={root}>
      <button ref={button} type="button" className="btn btn--ghost btn--more" aria-haspopup="menu" aria-expanded={open}
        aria-label={label} onClick={(event) => {
          if (!open) origin.current = captureWindowOrigin(event.currentTarget)
          setOpen((v) => !v)
        }}>
        {label === '更多' ? <>更多 <IconChevronDown size={13} /></> : <IconMore size={15} />}
      </button>
      {open ? (
        <div ref={panel} className="more-menu__panel" role="menu" aria-label={label}
          onClick={(e) => { // a dialog opened from an item returns focus to 「更多」 when it closes
            const item = e.target.closest('[role^="menuitem"]')
            if (item && !item.hasAttribute('data-keep-open')) { setOpen(false); button.current?.focus() }
          }}>
          {children}
          {footer ? <div className="more-menu__footer mono-sm muted">{footer}</div> : null}
        </div>
      ) : null}
    </div>
  )
}
