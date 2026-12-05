import React, { useLayoutEffect, useRef, useState } from 'react'
import { animateWindowFrom } from '../lib/window-motion'

export default function StudySettingsDialog({ sources, source, count, origin, onApply, onClose }) {
  const dialog = useRef(null)
  const [selected, setSelected] = useState(source)
  const [quantity, setQuantity] = useState(count)

  useLayoutEffect(() => {
    const panel = dialog.current
    if (!panel.open) panel.showModal()
    return animateWindowFrom(panel, origin)
  }, [origin])

  const close = () => {
    dialog.current.close()
    onClose()
  }

  return (
    <dialog ref={dialog} className="study-settings" aria-labelledby="study-settings-title"
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}>
      <form className="study-settings__form" onSubmit={(event) => {
        event.preventDefault()
        onApply(selected, quantity)
        close()
      }}>
        <h2 id="study-settings-title">出题设置</h2>
        <fieldset className="study-settings__source">
          <legend>历史对话</legend>
          <div className="study-settings__choices">
            {sources.map(({ id, title }) => (
              <label key={id} className="study-settings__choice">
                <input type="radio" name="study-source" value={id}
                  checked={selected === id} onChange={() => setSelected(id)} />
                <span title={title}>{title}</span>
              </label>
            ))}
          </div>
          {sources.length === 1 ? <p className="study-settings__empty">还没有可用的历史对话。</p> : null}
        </fieldset>
        <label className="study-settings__quantity">
          <span>题目数量</span>
          <input type="number" inputMode="numeric" min="1" max="30" step="1" required
            value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </label>
        <div className="study-settings__actions">
          <button type="button" className="btn btn--ghost" onClick={close}>取消</button>
          <button type="submit" className="btn btn--dark">确认</button>
        </div>
      </form>
    </dialog>
  )
}
