import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useEscape } from '../lib/useEscape'
import { getSettings, probeModel, saveSettings } from '../api/client'
import { AccountsList } from './AccountsDrawer'
import { IconClose, IconSettings } from './Icons'
import { useStaggeredDrawer } from './SessionList'

const SOURCE_LABEL = { local: '设置面板', environment: '环境变量', env: 'backend/.env', accounts: '扫码登录', overlay: '本次请求' }
const CHECK_LABELS = { connection: '连接', stream: '流式回复', usage: '用量', vision: '看图', tools: '工具调用', reasoning: '推理字段' }
const SEARCH_LABELS = { deepseek: 'DeepSeek', searxng: 'SearXNG', tavily: 'Tavily', ddgs: 'ddgs' }
const BASIC_MODEL = ['PROVIDER', 'PRESET', 'BASE_URL', 'MODEL', 'API_KEY', 'REUSE_KEY']
const TABS = [
  { id: 'model', label: '模型与 API' },
  { id: 'accounts', label: '平台账号' },
  { id: 'runtime', label: '本地运行' },
]

function FieldRow({ field, value, formValue, secretInput, cleared, onField, onSecret, onClearSecret, disabled, placeholder, models }) {
  const isSecret = field.type === 'secret'
  const source = value?.source
  const overridden = value?.overridden_by_env
  const configured = isSecret ? (value?.configured && !cleared) : Boolean(formValue)
  return (
    <li className="settings-field">
      <div className="settings-field__head">
        <label className="settings-field__label" htmlFor={`set-${field.name}`}>{field.label}</label>
        <span className="settings-field__code">{field.name}</span>
      </div>
      {isSecret ? (
        <div className="settings-field__control">
          <input id={`set-${field.name}`} type="password" value={secretInput}
            onChange={(e) => onSecret(field.name, e.target.value)} disabled={disabled}
            placeholder={cleared ? '将清除' : configured ? '已配置（留空保留）' : '未配置'}
            autoComplete="off" spellCheck={false} />
          {!disabled && (value?.local_configured || source === 'local' || cleared) ? (
            <button type="button" className="account-card__link" onClick={() => onClearSecret(field.name)}>
              {cleared ? '撤销清除' : '清除本地值'}
            </button>
          ) : null}
        </div>
      ) : field.type === 'select' ? (
        <select id={`set-${field.name}`} value={formValue || field.default || field.options[0]?.value || ''} onChange={(e) => onField(field.name, e.target.value)} disabled={disabled}>
          {field.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : (
        <>
          <input id={`set-${field.name}`} type={field.type === 'number' ? 'number' : 'text'} min={field.min} max={field.max}
            step={field.step} value={formValue} list={models?.length ? `choices-${field.name}` : undefined}
            onChange={(e) => onField(field.name, e.target.value)} disabled={disabled}
            autoComplete="off" spellCheck={false} placeholder={placeholder} />
          {models?.length ? <datalist id={`choices-${field.name}`}>{models.map((item) => <option key={item} value={item} />)}</datalist> : null}
        </>
      )}
      {field.hint ? <p className="mono-sm muted settings-field__hint">{field.hint}</p> : null}
      <p className="mono-sm muted settings-field__source">
        {configured ? `来自 ${SOURCE_LABEL[source] || source || '默认值'}` : cleared ? '将清除' : '未配置'}
        {overridden ? ' · 被环境变量覆盖，改这里不生效' : ''}
      </p>
    </li>
  )
}

export default function SettingsPanel({ open, initialTab = 'model', accountFocus = null, onClose, publicDemo = false, onModelChange }) {
  useEscape(onClose, open)
  const rootRef = useRef(null)
  useStaggeredDrawer(rootRef, open)
  return (
    <div ref={rootRef} className="history" data-open={open || undefined} aria-hidden={!open} inert={open ? undefined : ''}>
      <div className="history__backdrop" onClick={onClose} />
      <span className="history__layer history__layer--accent" aria-hidden="true" />
      <span className="history__layer history__layer--ink" aria-hidden="true" />
      {open ? <SettingsContent key={`${initialTab}-${accountFocus}`} initialTab={initialTab} accountFocus={accountFocus} onClose={onClose} publicDemo={publicDemo} onModelChange={onModelChange} /> : null}
    </div>
  )
}

function SettingsContent({ initialTab, accountFocus, onClose, publicDemo, onModelChange }) {
  const [tab, setTab] = useState(initialTab)
  const [groups, setGroups] = useState([])
  const [values, setValues] = useState({})
  const [readonly, setReadonly] = useState(false)
  const [form, setForm] = useState({})
  const [secrets, setSecrets] = useState({})
  const [clearSecrets, setClearSecrets] = useState({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [diagnostics, setDiagnostics] = useState({})
  const [searchProviders, setSearchProviders] = useState([])
  const [probing, setProbing] = useState('')
  const probeRequest = useRef(null)

  const alive = useRef(true)
  const dialog = useRef(null)
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    alive.current = true
    const previous = document.activeElement
    let focusFrame
    const focusWhenVisible = () => {
      if (dialog.current?.contains(document.activeElement)) return
      const close = dialog.current?.querySelector('.history__close')
      // The animated header starts visibility:hidden; focus only once it can receive focus.
      if (close && getComputedStyle(close).visibility === 'visible') close.focus({ preventScroll: true })
      else focusFrame = requestAnimationFrame(focusWhenVisible)
    }
    focusWhenVisible()
    return () => { alive.current = false; probeRequest.current?.abort(); cancelAnimationFrame(focusFrame); previous?.focus?.({ preventScroll: true }) }
  }, [])
  const apply = useCallback((data) => {
    if (data.groups) setGroups(data.groups)
    setValues(data.values || {})
    setSearchProviders(data.search_providers || [])
    const initial = {}
    for (const [name, meta] of Object.entries(data.values || {})) if ('value' in meta) initial[name] = meta.value ?? ''
    setForm(initial)
    setSecrets({}); setClearSecrets({}); setDiagnostics({})
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    setLoading(true); setError('')
    getSettings(abort.signal).then((data) => {
      if (abort.signal.aborted) return
      apply(data); setReadonly(Boolean(data.readonly)); setLoading(false)
    }).catch((err) => {
      if (!abort.signal.aborted) { setError(err.message); setLoading(false) }
    })
    return () => abort.abort()
  }, [apply, retry])

  const clearProbe = () => { setDiagnostics({}); setSaved(false) }
  const onField = (name, value) => {
    const field = groups.flatMap((group) => group.fields).find((f) => f.name === name)
    const preset = field?.presets?.[value]
    const prefix = name.split('_')[0]
    setForm((old) => ({ ...old, [name]: value, ...(preset ? { [`${prefix}_BASE_URL`]: preset.url } : {}) }))
    clearProbe()
  }
  const onSecret = (name, value) => {
    setSecrets((old) => ({ ...old, [name]: value }))
    setClearSecrets((old) => ({ ...old, [name]: false }))
    clearProbe()
  }
  const onClearSecret = (name) => {
    setSecrets((old) => ({ ...old, [name]: '' }))
    setClearSecrets((old) => ({ ...old, [name]: !old[name] }))
    clearProbe()
  }

  const edits = () => {
    const result = { values: {}, clear: [] }
    for (const group of groups) for (const field of group.fields) {
      const name = field.name
      if (field.type === 'secret') {
        if (secrets[name]) result.values[name] = secrets[name]
        else if (clearSecrets[name]) result.clear.push(name)
      } else if (!field.internal && (form[name] ?? '') !== (values[name]?.value || '')) {
        result.values[name] = form[name] ?? ''
      }
    }
    return result
  }

  const runProbe = async (role, action) => {
    const controller = new AbortController()
    probeRequest.current = controller
    setProbing(role + action)
    setError('')
    try {
      const data = await probeModel(action, role, edits(), controller.signal)
      if (alive.current) setDiagnostics((old) => ({ ...old, [role]: { ...old[role], ...data } }))
    } catch (err) {
      if (alive.current && !controller.signal.aborted) setError(err.message)
    } finally {
      if (alive.current) setProbing('')
    }
  }

  const save = async () => {
    setBusy(true); setError(''); setSaved(false)
    try {
      const { values: changed, clear } = edits()
      for (const [role, prefix] of [['text', 'LLM'], ['vision', 'VISION']]) {
        if (diagnostics[role]?.capabilities) changed[`${prefix}_CAPABILITIES`] = diagnostics[role].capabilities
      }
      const data = await saveSettings(changed, clear)
      if (!alive.current) return
      apply(data)
      onModelChange?.(data.vision !== false)
      setSaved(true)
    } catch (err) {
      if (alive.current) setError(err.message)
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const disabled = readonly || busy || loading || Boolean(probing)
  const activeGroup = groups.find((g) => g.id === tab)

  const drawField = (field, profile) => (
    <FieldRow key={field.name} field={field} value={values[field.name]} formValue={form[field.name] ?? ''}
      secretInput={secrets[field.name] || ''} cleared={Boolean(clearSecrets[field.name])}
      placeholder={field.name.endsWith('_MODEL') ? profile?.model : field.name.endsWith('_BASE_URL') ? profile?.url : undefined}
      models={field.name.endsWith('_MODEL') ? profile?.models : undefined}
      onField={onField} onSecret={onSecret} onClearSecret={onClearSecret} disabled={disabled} />
  )
  const modelSection = (prefix, role, title) => {
    const fields = activeGroup.fields.filter((f) => f.name.startsWith(prefix + '_') && !f.internal && f.name !== 'VISION_MODE')
    if (!fields.length) return null
    const preset = fields.find((f) => f.name === `${prefix}_PRESET`)
    const service = preset?.presets?.[form[preset.name] || preset.default]
    const profile = { ...service, models: diagnostics[role]?.models }
    const basic = fields.filter((f) => BASIC_MODEL.includes(f.name.slice(prefix.length + 1)))
    const advanced = fields.filter((f) => !basic.includes(f))
    return (
      <section className="settings-model" aria-label={title}>
        <h3>{title}</h3>
        <ul className="settings-fields">{basic.map((f) => drawField(f, profile))}</ul>
        {advanced.length ? <details><summary>协议选项</summary><ul className="settings-fields">{advanced.map((f) => drawField(f))}</ul></details> : null}
        {preset ? (
          <div className="settings-model__controls">
            <button type="button" disabled={disabled} onClick={() => runProbe(role, 'models')}>读取模型列表</button>
            <button type="button" disabled={disabled} onClick={() => runProbe(role, 'test')}>测试连接</button>
          </div>
        ) : null}
        {probing.startsWith(role) ? <p role="status">正在请求模型服务…</p> : null}
        {diagnostics[role]?.message ? <p role="status">{diagnostics[role].message}</p> : null}
        {diagnostics[role]?.models?.length ? <p role="status">已读取 {diagnostics[role].models.length} 个模型，可在模型名中选择。</p> : null}
        {diagnostics[role]?.checks ? (
          <ul aria-label={title + '测试结果'}>
            {Object.entries(diagnostics[role].checks).map(([name, result]) => (
              <li key={name}>{CHECK_LABELS[name]} · {result.ok ? '通过' : '未通过'} {result.message}</li>
            ))}
          </ul>
        ) : null}
      </section>
    )
  }
  const visionMode = activeGroup?.fields.find((f) => f.name === 'VISION_MODE')

  return (
      <aside ref={dialog} className="history__panel settings-panel" role="dialog" aria-modal="true" aria-label="设置" onKeyDown={(e) => {
        if (e.key !== 'Tab') return
        const controls = [...dialog.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]')].filter((el) => el.tabIndex >= 0 && el.getClientRects().length)
        const first = controls[0], last = controls.at(-1)
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
      }}>
        <header className="history__head">
          <span className="eyebrow"><IconSettings size={14} /> 设置</span>
          <button type="button" className="icon-btn history__close" aria-label="关闭" onClick={onClose}><IconClose /></button>
        </header>
        <nav className="settings-tabs" role="tablist" aria-label="设置分类" onKeyDown={(e) => {
          const delta = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
          if (!delta && !['Home', 'End'].includes(e.key)) return
          e.preventDefault()
          const index = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (TABS.findIndex((t) => t.id === tab) + delta + TABS.length) % TABS.length
          setTab(TABS[index].id)
          e.currentTarget.children[index].focus()
        }}>
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" id={`settings-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="settings-content" tabIndex={tab === t.id ? 0 : -1} className={`settings-tab${tab === t.id ? ' is-active' : ''}`} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
        <div className="settings-body" role="tabpanel" id="settings-content" aria-labelledby={`settings-tab-${tab}`} aria-busy={loading}>
          {loading ? <p role="status">正在读取设置…</p> : null}
          {error && !groups.length ? <button type="button" onClick={() => setRetry((n) => n + 1)}>重试</button> : null}
          {error ? <p className="field-error" role="alert">{error}</p> : null}
          {saved ? <p className="settings-saved" role="status">已保存。模型配置的改动会在下一次提问时生效，不会中断正在回答的问题。</p> : null}
          {readonly ? <p className="mono-sm muted settings-readonly">模型由站点管理，本地启动后可以配置自己的 API</p> : null}
          {tab === 'accounts' ? (
            <>
              {publicDemo ? <p className="mono-sm muted">绑定你自己的平台账号后，登录凭证加密保存，只用于你自己导入的视频，随时可以解除绑定</p> : null}
              <AccountsList focus={accountFocus} mine={publicDemo} />
            </>
          ) : activeGroup && tab === 'model' ? (
            <>
              {modelSection('LLM', 'text', '文本模型')}
              {visionMode ? <ul className="settings-fields">{drawField(visionMode)}</ul> : null}
              {form.VISION_MODE === 'separate' ? modelSection('VISION', 'vision', '视觉模型') : null}
              {form.VISION_MODE === 'off' ? <p className="mono-sm muted">仅使用语音转写和画面文字。截图问答和浏览器查证不可用。</p> : null}
              {diagnostics.text?.checks?.vision?.ok === false && (!form.VISION_MODE || form.VISION_MODE === 'same')
                ? <p role="status">可配置独立视觉模型，或切换到仅文字模式。</p> : null}
              {diagnostics.text?.checks?.tools?.ok === false
                ? <p role="status">保存测试结果后，问答会关闭这个模型的工具调用。</p> : null}
              {searchProviders.length ? <p className="mono-sm muted">联网搜索顺序 {searchProviders.map((id) => SEARCH_LABELS[id]).join(' → ')}</p> : null}
              <ul className="settings-fields">{activeGroup.fields.filter((f) => !/^(LLM|VISION)_/.test(f.name)).map((f) => drawField(f))}</ul>
            </>
          ) : activeGroup ? <ul className="settings-fields">{activeGroup.fields.map((f) => drawField(f))}</ul> : null}
          {tab !== 'accounts' && activeGroup ? (
            <div className="settings-actions">
              <button type="button" className="btn btn--dark" onClick={save} disabled={disabled}>
                {busy ? '保存中…' : '保存'}
              </button>
            </div>
          ) : null}
        </div>
      </aside>
  )
}
