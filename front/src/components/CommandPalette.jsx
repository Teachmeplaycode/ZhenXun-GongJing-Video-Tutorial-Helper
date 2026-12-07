import React, { useEffect, useMemo, useRef, useState } from 'react'
import { IconClose, IconSearch } from './Icons'
import { buildCommandItems, filterCommandItems, groupCommandItems } from '../lib/commandPalette'
import { THEME_LABEL } from '../lib/theme'
import '../styles/command-palette.css'

export default function CommandPalette({
  open,
  onClose,
  sessions = [],
  folders = [],
  chapters = [],
  activeSessionId = null,
  themeChoice = 'system',
  publicDemo = false,
  hideHome = false,
  onSelect,
}) {
  const dialogRef = useRef(null)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const itemRefs = useRef(new Map())
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const allItems = useMemo(
    () => buildCommandItems({
      sessions,
      folders,
      chapters,
      activeSessionId,
      themeLabel: THEME_LABEL[themeChoice] || '跟随系统',
      publicDemo,
      hideHome,
    }),
    [sessions, folders, chapters, activeSessionId, themeChoice, publicDemo, hideHome],
  )

  const filtered = useMemo(() => filterCommandItems(allItems, query), [allItems, query])
  const groups = useMemo(() => groupCommandItems(filtered), [filtered])
  const indexById = useMemo(() => new Map(filtered.map((item, idx) => [item.id, idx])), [filtered])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return undefined
    if (open) {
      setQuery('')
      setActiveIndex(0)
      if (!dialog.open) dialog.showModal()
      requestAnimationFrame(() => inputRef.current?.focus())
    } else if (dialog.open) {
      dialog.close()
    }
    return undefined
  }, [open])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    if (!open || !filtered.length) return
    const clamped = Math.min(activeIndex, filtered.length - 1)
    if (clamped !== activeIndex) {
      setActiveIndex(clamped)
      return
    }
    if (clamped === 0 && listRef.current) {
      listRef.current.scrollTop = 0
      return
    }
    const activeItem = filtered[clamped]
    itemRefs.current.get(activeItem.id)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, filtered, open])

  const runItem = (item) => {
    if (!item) return
    onClose?.()
    onSelect?.(item.payload)
  }

  const handleKeyDown = (e) => {
    if (e.nativeEvent?.isComposing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (filtered.length) setActiveIndex((idx) => (idx + 1) % filtered.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (filtered.length) setActiveIndex((idx) => (idx - 1 + filtered.length) % filtered.length)
    } else if (e.key === 'Enter') {
      if (filtered[activeIndex]) {
        e.preventDefault()
        runItem(filtered[activeIndex])
      }
    }
  }

  const activeItemId = filtered[activeIndex]?.id

  return (
    <dialog
      ref={dialogRef}
      className="command-palette"
      aria-label="全局快捷搜索"
      onCancel={(e) => {
        e.preventDefault()
        onClose?.()
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose?.()
      }}
    >
      <div className="command-palette__header">
        <IconSearch className="command-palette__icon" size={16} />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls="command-palette-listbox"
          aria-activedescendant={activeItemId ? `cmd-opt-${activeItemId}` : undefined}
          aria-autocomplete="list"
          className="command-palette__input"
          placeholder="搜索历史会话、当前视频章节或工作区操作…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        {query ? (
          <button
            type="button"
            className="command-palette__clear"
            aria-label="清空搜索"
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
          >
            <IconClose size={14} />
          </button>
        ) : null}
        <kbd className="command-palette__kbd">Esc</kbd>
      </div>

      <div ref={listRef} id="command-palette-listbox" role="listbox" className="command-palette__list">
        {groups.length ? (
          groups.map((group) => (
            <div key={group.id} className="command-palette__group">
              <div className="command-palette__group-label">{group.label}</div>
              {group.items.map((item) => {
                const idx = indexById.get(item.id)
                const active = idx === activeIndex
                return (
                  <button
                    key={item.id}
                    id={`cmd-opt-${item.id}`}
                    ref={(el) => {
                      if (el) itemRefs.current.set(item.id, el)
                      else itemRefs.current.delete(item.id)
                    }}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-active={active || undefined}
                    className="command-palette__item"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => runItem(item)}
                  >
                    <span className="command-palette__item-main">
                      <span className="command-palette__item-title">{item.title}</span>
                      {item.subtitle ? <span className="command-palette__item-sub">{item.subtitle}</span> : null}
                    </span>
                    {item.meta ? <span className="command-palette__item-meta">{item.meta}</span> : null}
                  </button>
                )
              })}
            </div>
          ))
        ) : (
          <div className="command-palette__empty">没有找到与「{query}」匹配的会话、章节或操作</div>
        )}
      </div>

      <div className="command-palette__footer">
        <div className="command-palette__hints">
          <span className="command-palette__hint"><kbd className="command-palette__kbd">↑↓</kbd> 选择</span>
          <span className="command-palette__hint"><kbd className="command-palette__kbd">↵</kbd> 打开</span>
        </div>
        <span>共 {filtered.length} 项</span>
      </div>
    </dialog>
  )
}
