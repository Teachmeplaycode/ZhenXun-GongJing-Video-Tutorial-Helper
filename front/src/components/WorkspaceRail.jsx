import React from 'react'
import Glyph from './Glyph'
import '../styles/workspace-rail.css'

const DESTINATIONS = [
  { id: 'home', label: '首页', glyph: 'compass' },
  { id: 'chat', label: '对话', glyph: 'twirl' },
  { id: 'knowledge', label: '个人知识库', shortLabel: '知识库', glyph: 'clover' },
  { id: 'practice', label: '学习练习', shortLabel: '练习', glyph: 'burst' },
  { id: 'mistakes', label: '错题本', glyph: 'swirl' },
]

export default function WorkspaceRail({ active, onNavigate }) {
  return (
    <nav className="workspace-rail" aria-label="工作区导航">
      {DESTINATIONS.map(({ id, label, shortLabel, glyph }) => (
        <button key={id} type="button" className="workspace-rail__button" title={label}
          aria-label={label} aria-current={active === id ? 'page' : undefined} onClick={() => onNavigate(id)}>
          <Glyph className="workspace-rail__glyph" name={glyph} />
          <span className="workspace-rail__label">{shortLabel || label}</span>
        </button>
      ))}
    </nav>
  )
}
