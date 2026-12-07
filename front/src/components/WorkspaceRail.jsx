import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Glyph from './Glyph'
import { IconBook, IconSearch, IconSettings, IconSparkle, IconTheme, IconUser } from './Icons'
import { THEME_LABEL } from '../lib/theme'
import { animateWindowFrom, captureWindowOrigin } from '../lib/window-motion'
import '../styles/workspace-rail.css'

const DESTINATIONS = [
  { id: 'home', label: '首页', glyph: 'compass' },
  { id: 'chat', label: '对话', glyph: 'twirl' },
  { id: 'knowledge', label: '个人知识库', shortLabel: '知识库', glyph: 'clover' },
  { id: 'practice', label: '学习练习', shortLabel: '练习', glyph: 'burst' },
  { id: 'mistakes', label: '错题本', glyph: 'swirl' },
]

export default function WorkspaceRail({
  active,
  onNavigate,
  hideHome = false,
  settingsOpen = false,
  onOpenSettings,
  themeChoice = 'system',
  onCycleTheme,
  onOpenDocs,
  onOpenSearch,
  publicDemo = false,
}) {
  const destinations = hideHome ? DESTINATIONS.filter((item) => item.id !== 'home') : DESTINATIONS
  const [menuOpen, setMenuOpen] = useState(false)
  const [indicator, setIndicator] = useState({ top: 0, height: 50 })
  const [ready, setReady] = useState(false)
  const triggerRef = useRef(null)
  const panelRef = useRef(null)
  const originRef = useRef(null)
  const navRef = useRef(null)
  const itemRefs = useRef({})
  const hasMountedRef = useRef(false)

  useLayoutEffect(() => {
    const navEl = navRef.current
    const activeEl = itemRefs.current[active]
    if (!navEl || !activeEl) return undefined

    const measure = () => {
      const top = activeEl.offsetTop
      const height = activeEl.offsetHeight || 50
      setIndicator((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
      if (!hasMountedRef.current) {
        hasMountedRef.current = true
        requestAnimationFrame(() => setReady(true))
      }
    }

    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(navEl)
    observer?.observe(activeEl)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [active])

  useLayoutEffect(() => {
    if (menuOpen && panelRef.current) {
      return animateWindowFrom(panelRef.current, originRef.current, 160)
    }
    return undefined
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return undefined
    const away = (e) => {
      if (!triggerRef.current?.contains(e.target) && !panelRef.current?.contains(e.target)) {
        setMenuOpen(false)
      }
    }
    const key = (e) => {
      if (e.key === 'Escape') {
        setMenuOpen(false)
        triggerRef.current?.focus()
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(panelRef.current?.querySelectorAll('[role^="menuitem"]') || [])]
        if (!items.length) return
        const at = items.indexOf(document.activeElement)
        const next = items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]
        next?.focus()
        e.preventDefault()
      }
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    panelRef.current?.querySelector('[role^="menuitem"]')?.focus()
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key)
    }
  }, [menuOpen])

  const themeLabel = `主题：${THEME_LABEL[themeChoice] || '跟随系统'}`
  const activeKnown = destinations.some((item) => item.id === active)
  return (
    <nav className="workspace-rail" aria-label="工作区导航">
      <svg className="workspace-rail__goo-defs" aria-hidden="true" focusable="false">
        <defs>
          <filter id="workspace-rail-goo">
            <feGaussianBlur in="SourceGraphic" stdDeviation="5.5" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"
              result="goo"
            />
          </filter>
        </defs>
      </svg>
      <div className="workspace-rail__nav" ref={navRef}>
        {activeKnown ? (
          <div
            className="workspace-rail__liquid"
            aria-hidden="true"
            data-ready={ready || undefined}
            style={{ '--pill-y': `${indicator.top}px`, '--pill-h': `${indicator.height}px` }}
          >
            <span className="workspace-rail__blob workspace-rail__blob--trail" />
            <span className="workspace-rail__blob workspace-rail__blob--mid" />
            <span className="workspace-rail__blob workspace-rail__blob--lead" />
          </div>
        ) : null}
        {destinations.map(({ id, label, shortLabel, glyph }) => (
          <button
            key={id}
            ref={(el) => {
              if (el) itemRefs.current[id] = el
              else delete itemRefs.current[id]
            }}
            type="button"
            className="workspace-rail__button"
            title={label}
            aria-label={label}
            aria-current={active === id ? 'page' : undefined}
            onClick={() => onNavigate(id)}
          >
            <Glyph className="workspace-rail__glyph" name={glyph} />
            <span className="workspace-rail__label">{shortLabel || label}</span>
          </button>
        ))}
      </div>
      <div className="workspace-rail__footer">
        {onOpenSearch ? (
          <button
            type="button"
            className="workspace-rail__button workspace-rail__search"
            title="快捷搜索 (⌘K)"
            aria-label="快捷搜索"
            onClick={onOpenSearch}
          >
            <IconSearch size={19} className="workspace-rail__icon" />
            <span className="workspace-rail__label">搜索</span>
          </button>
        ) : null}
        <button
          ref={triggerRef}
          type="button"
          className="workspace-rail__button workspace-rail__settings"
          title="设置"
          aria-label="设置"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-current={settingsOpen || menuOpen ? 'page' : undefined}
          onClick={(e) => {
            if (!menuOpen) originRef.current = captureWindowOrigin(e.currentTarget)
            setMenuOpen((v) => !v)
          }}
        >
          <IconSettings size={20} className="workspace-rail__icon" />
          <span className="workspace-rail__label">设置</span>
        </button>
      </div>
      {menuOpen ? createPortal(
        <div
          ref={panelRef}
          className="more-menu__panel workspace-rail__menu"
          role="menu"
          aria-label="设置菜单"
          onClick={(e) => {
            const item = e.target.closest('[role^="menuitem"]')
            if (item && !item.hasAttribute('data-keep-open')) {
              setMenuOpen(false)
            }
          }}
        >
          <button
            type="button"
            role="menuitem"
            className="more-menu__item"
            aria-haspopup="dialog"
            onClick={() => onOpenDocs?.(triggerRef.current)}
          >
            <IconBook size={14} /> 文档
          </button>
          <button
            type="button"
            role="menuitem"
            className="more-menu__item"
            aria-haspopup="dialog"
            onClick={() => onOpenSettings?.('model', triggerRef.current)}
          >
            <IconSettings size={14} /> 设置
          </button>
          <button
            type="button"
            role="menuitem"
            className="more-menu__item"
            aria-haspopup="dialog"
            onClick={() => onOpenSettings?.('quiz', triggerRef.current)}
          >
            <IconSparkle size={14} /> 出题设置
          </button>
          {publicDemo ? null : (
            <button
              type="button"
              role="menuitem"
              className="more-menu__item"
              aria-haspopup="dialog"
              onClick={() => onOpenSettings?.('accounts', triggerRef.current)}
            >
              <IconUser size={14} /> 账号
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="more-menu__item btn--theme"
            data-keep-open
            title={`${themeLabel}（点击切换）`}
            aria-label={themeLabel}
            onClick={(e) => onCycleTheme?.(e.currentTarget)}
          >
            <IconTheme size={14} />
            <span className="btn--theme__label">{themeLabel}</span>
          </button>
        </div>,
        document.body,
      ) : null}
    </nav>
  )
}
