import React, { useEffect, useRef, useState } from 'react'
import { IconClose, IconPlus, IconSettings } from './Icons'
import { SessionItem } from './SessionList'
import SnakeMark from './SnakeMark'
import Wordmark from './Wordmark'
import { useEscape } from '../lib/useEscape'
import '../styles/desktop-sidebar.css'

const DOCKED_QUERY = '(min-width: 1100px)'

export default function ConversationSidebar({
  open, onClose, sessions = [], error, currentId, currentTitle, onNew, onOpen, onDelete, onSettings,
}) {
  const [overlay, setOverlay] = useState(false)
  const closeRef = useRef(null)

  useEffect(() => {
    const docked = window.matchMedia(DOCKED_QUERY)
    const update = () => setOverlay(!docked.matches)
    update()
    docked.addEventListener('change', update)
    return () => docked.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    if (open && overlay) closeRef.current?.focus({ preventScroll: true })
  }, [open, overlay])

  useEscape(onClose, open && overlay)

  const pendingTitle = sessions.some((session) => session.id === currentId)
    ? ''
    : currentTitle?.trim() || (currentId ? '当前会话' : '')

  return (
    <>
      {open ? <div className="desktop-sidebar-backdrop" onClick={onClose} aria-hidden="true" /> : null}
      <aside id="desktop-conversations" className="desktop-sidebar" aria-label="会话侧栏" hidden={!open}>
        <header className="desktop-sidebar__header">
          <SnakeMark state="static" className="desktop-sidebar__mark" />
          <Wordmark className="desktop-sidebar__wordmark" />
          <button type="button" className="desktop-sidebar__close" ref={closeRef} onClick={onClose} aria-label="收起会话侧栏">
            <IconClose />
          </button>
        </header>

        <button type="button" className="desktop-sidebar__action desktop-sidebar__new" onClick={onNew}>
          <IconPlus />
          新会话
        </button>

        <section className="desktop-sidebar__recent" aria-labelledby="desktop-recent-conversations">
          <h2 id="desktop-recent-conversations" className="desktop-sidebar__title">
            最近会话
            {sessions.length ? <span className="desktop-sidebar__count" aria-hidden="true">{String(sessions.length).padStart(2, '0')}</span> : null}
          </h2>
          {error ? <p className="desktop-sidebar__status" role="status">{error}</p> : null}
          {!error && !pendingTitle && !sessions.length ? <p className="desktop-sidebar__status">还没有会话</p> : null}
          <ul className="desktop-sidebar__list">
            {pendingTitle ? (
              <li className="session-item desktop-sidebar__pending" data-current aria-current="true" title={pendingTitle}>
                <span className="session-item__title">{pendingTitle}</span>
              </li>
            ) : null}
            {sessions.map((session) => (
              <SessionItem key={session.id} session={session} compact current={session.id === currentId}
                onOpen={onOpen} onDelete={onDelete} />
            ))}
          </ul>
        </section>

        <footer className="desktop-sidebar__footer">
          <button type="button" className="desktop-sidebar__action" onClick={onSettings}>
            <IconSettings />
            设置
          </button>
        </footer>
      </aside>
    </>
  )
}
