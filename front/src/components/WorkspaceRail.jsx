import React from 'react'
import Glyph from './Glyph'
import { IconBook, IconSettings, IconTheme } from './Icons'
import { THEME_LABEL } from '../lib/theme'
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
  settingsOpen = false,
  onOpenSettings,
  themeChoice = 'system',
  onCycleTheme,
  onOpenDocs,
}) {
  const themeLabel = `主题：${THEME_LABEL[themeChoice] || '跟随系统'}`
  return (
    <nav className="workspace-rail" aria-label="工作区导航">
      <div className="workspace-rail__nav">
        {DESTINATIONS.map(({ id, label, shortLabel, glyph }) => (
          <button key={id} type="button" className="workspace-rail__button" title={label}
            aria-label={label} aria-current={active === id ? 'page' : undefined} onClick={() => onNavigate(id)}>
            <Glyph className="workspace-rail__glyph" name={glyph} />
            <span className="workspace-rail__label">{shortLabel || label}</span>
          </button>
        ))}
      </div>
      <div className="workspace-rail__footer">
        <div className="workspace-rail__utils">
          <button
            type="button"
            className="workspace-rail__util btn--theme"
            title={`${themeLabel}（点击切换）`}
            aria-label={themeLabel}
            onClick={(e) => onCycleTheme?.(e.currentTarget)}
          >
            <IconTheme size={15} />
          </button>
          <button
            type="button"
            className="workspace-rail__util"
            title="使用文档"
            aria-label="文档"
            aria-haspopup="dialog"
            onClick={(e) => onOpenDocs?.(e.currentTarget)}
          >
            <IconBook size={15} />
          </button>
        </div>
        <button
          type="button"
          className="workspace-rail__button workspace-rail__settings"
          title="设置"
          aria-label="设置"
          aria-current={settingsOpen ? 'page' : undefined}
          onClick={(e) => onOpenSettings?.(e.currentTarget)}
        >
          <IconSettings size={20} className="workspace-rail__icon" />
          <span className="workspace-rail__label">设置</span>
        </button>
      </div>
    </nav>
  )
}
