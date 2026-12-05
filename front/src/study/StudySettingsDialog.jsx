import React, { useLayoutEffect, useRef, useState } from 'react'
import { IconCheck, IconClose, IconFilm, IconHistory } from '../components/Icons'
import { animateWindowFrom } from '../lib/window-motion'

export default function StudySettingsDialog({ sources, source, count, origin, onApply, onClose }) {
  const dialog = useRef(null)
  const countInput = useRef(null)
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
  const step = (direction) => {
    const input = countInput.current
    if (direction > 0) input.stepUp()
    else input.stepDown()
    setQuantity(input.value)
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
        <header className="study-settings__header">
          <h2 id="study-settings-title">出题设置</h2>
          <button type="button" className="study-settings__close" aria-label="关闭出题设置" onClick={close}>
            <IconClose size={17} />
          </button>
        </header>
        <fieldset className="study-settings__source">
          <legend>历史对话</legend>
          <div className="study-settings__choices">
            {sources.map(({ id, title }) => (
              <label key={id} className="study-settings__choice">
                {id ? <IconFilm size={15} /> : <IconHistory size={15} />}
                <input type="radio" name="study-source" value={id}
                  checked={selected === id} onChange={() => setSelected(id)} />
                <span title={title}>{title}</span>
                <IconCheck className="study-settings__check" size={15} />
              </label>
            ))}
          </div>
          {sources.length === 1 ? <p className="study-settings__empty">还没有可用的历史对话。</p> : null}
        </fieldset>
        <footer className="study-settings__footer">
          <div className="study-settings__quantity">
            <label htmlFor="study-settings-count">题目数量</label>
            <div className="study-settings__stepper">
              <button type="button" aria-label="减少题目" disabled={Number(quantity) <= 1} onClick={() => step(-1)}>−</button>
              <input ref={countInput} id="study-settings-count" type="number" inputMode="numeric" min="1" max="30" step="1" required
                value={quantity} onChange={(event) => setQuantity(event.target.value)} />
              <button type="button" aria-label="增加题目" disabled={Number(quantity) >= 30} onClick={() => step(1)}>+</button>
            </div>
          </div>
          <div className="study-settings__actions">
            <button type="button" className="btn btn--ghost" onClick={close}>取消</button>
            <button type="submit" className="btn btn--dark">确认</button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
