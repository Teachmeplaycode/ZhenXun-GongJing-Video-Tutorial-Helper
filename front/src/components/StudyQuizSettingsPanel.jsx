import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react'
import { apiUrl } from '../api/client'
import { IconCheck } from './Icons'
import {
  loadStudyPrefs,
  MAX_QUIZ_COUNT,
  MIN_QUIZ_COUNT,
  notifyStudyModelsUpdated,
  QUESTION_TYPE_GROUPS,
  saveStudyPrefs,
  STUDY_MODEL_CHOICES,
} from '../lib/studyPrefs'

const RECALL_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
  { id: 'openai', label: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1' },
  { id: 'siliconflow', label: '硅基流动', provider: 'openai', baseUrl: 'https://api.siliconflow.cn/v1' },
  { id: 'moonshot', label: 'Moonshot', provider: 'openai', baseUrl: 'https://api.moonshot.cn/v1' },
  { id: 'zhipu', label: '智谱', provider: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'dashscope', label: '通义千问', provider: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
]

const REASONING_EFFORTS = [
  { value: 'none', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'high', label: '高' },
  { value: 'max', label: '最高' },
]

const MODEL_ROLES = [
  { source: 'generator', label: '资料整理与出题', hint: '提炼知识点、整理题库和生成练习' },
  { source: 'codeReviewer', label: 'AI 判题', hint: '评判文本题、编程题与计算证明' },
  { source: 'visionReviewer', label: '视觉判题', hint: '评判题图、手写照片与画板作答' },
  { source: 'assistProvider', label: '作答提示与背诵比对', hint: '提示思路与检查背诵遗漏' },
  { source: 'completionProvider', label: '编程补全', hint: '代码编辑器自动补全建议' },
  { source: 'typeReviewProvider', label: '题型复核', hint: '导入题库时核对题目类型' },
]

async function fetchJson(path, options) {
  const response = await fetch(apiUrl(path), options)
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(typeof payload?.detail === 'string' ? payload.detail : `HTTP ${response.status}`)
  }
  return payload
}

const StudyQuizSettingsPanel = forwardRef(function StudyQuizSettingsPanel({ publicDemo, disabled }, ref) {
  const initial = useMemo(() => loadStudyPrefs(), [])
  const [types, setTypes] = useState(initial.types)
  const [model, setModel] = useState(initial.model)
  const [count, setCount] = useState(initial.count)
  const [models, setModels] = useState([])
  const [recallSaved, setRecallSaved] = useState(null)
  const [recallDraft, setRecallDraft] = useState(null)
  const [recallUnavailable, setRecallUnavailable] = useState('')
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [testingApi, setTestingApi] = useState(false)
  const [apiTestResult, setApiTestResult] = useState(null)

  const refreshModels = useCallback(async (signal) => {
    try {
      const data = await fetchJson('/api/study/models', signal ? { signal } : undefined)
      if (Array.isArray(data?.models)) setModels(data.models)
    } catch {
      // Quiet fallback: preference cards still display clean labels without live model pills.
    }
  }, [])

  useEffect(() => {
    if (publicDemo) return undefined
    const controller = new AbortController()
    let active = true

    void refreshModels(controller.signal)

    fetchJson('/api/study/recall/api/ai/settings', { signal: controller.signal })
      .then((data) => {
        if (!active || !data || typeof data !== 'object') return
        setRecallSaved(data)
        setRecallDraft(data)
        setRecallUnavailable('')
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return
        setRecallUnavailable(err?.message || '当前环境未启用独立学习模型服务，基础出题偏好仍可正常保存。')
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [publicDemo, refreshModels])

  const numericCount = Number(count)
  const validCount = Number.isInteger(numericCount) && numericCount >= MIN_QUIZ_COUNT && numericCount <= MAX_QUIZ_COUNT

  const modelInfoMap = useMemo(() => new Map(models.map((item) => [item.id, item])), [models])

  const toggleType = (value) => {
    setTypes((prev) => (prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]))
  }

  const stepCount = (delta) => {
    const base = Number.isFinite(numericCount) ? numericCount : 8
    const next = Math.min(MAX_QUIZ_COUNT, Math.max(MIN_QUIZ_COUNT, Math.round(base + delta)))
    setCount(String(next))
  }

  const updateRecall = (patch) => {
    setRecallDraft((prev) => (prev ? { ...prev, ...patch } : prev))
    setApiTestResult(null)
  }

  const testRecallApi = async () => {
    if (!recallDraft || testingApi) return
    setTestingApi(true)
    setApiTestResult(null)
    try {
      const data = await fetchJson('/api/study/recall/api/ai/settings/test-api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: recallDraft.baseUrl || '',
          model: recallDraft.model || '',
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        }),
      })
      setApiTestResult(data)
    } catch (err) {
      setApiTestResult({ ok: false, error: err?.message || '连接测试失败' })
    } finally {
      setTestingApi(false)
    }
  }

  useImperativeHandle(ref, () => ({
    async save() {
      const parsed = Number(count)
      if (!Number.isInteger(parsed) || parsed < MIN_QUIZ_COUNT || parsed > MAX_QUIZ_COUNT) {
        throw new Error(`默认题目数量请填写 ${MIN_QUIZ_COUNT} 到 ${MAX_QUIZ_COUNT} 之间的整数。`)
      }
      saveStudyPrefs({ types, model, count: String(parsed) })

      const recallDirty = Boolean(
        !publicDemo
        && recallDraft
        && (apiKeyInput.trim() || JSON.stringify(recallDraft) !== JSON.stringify(recallSaved)),
      )
      if (recallDirty) {
        const updated = await fetchJson('/api/study/recall/api/ai/settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...recallDraft,
            ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          }),
        })
        setRecallSaved(updated)
        setRecallDraft(updated)
        setApiKeyInput('')
        notifyStudyModelsUpdated()
        await refreshModels()
      }
    },
  }), [apiKeyInput, count, model, publicDemo, recallDraft, recallSaved, refreshModels, types])

  const activePresetId = recallDraft
    ? (RECALL_PRESETS.find((preset) => preset.baseUrl === recallDraft.baseUrl)?.id || 'custom')
    : 'custom'

  return (
    <div className="study-settings">
      <section className="settings-model" aria-label="默认出题偏好">
        <h3 className="settings-model__title">默认出题偏好</h3>
        <div className="settings-model__card">
          <ul className="settings-fields settings-fields--rows">
            <li className="settings-field settings-field--compact">
              <div className="settings-field__head">
                <label className="settings-field__label" htmlFor="study-pref-count">默认题目数量</label>
              </div>
              <div className="settings-field__value">
                <div className="study-pref-row">
                  <div className="study-pref-stepper">
                    <button
                      type="button"
                      className="settings-control-button"
                      aria-label="减少默认题量"
                      disabled={disabled || numericCount <= MIN_QUIZ_COUNT}
                      onClick={() => stepCount(-1)}
                    >−</button>
                    <input
                      id="study-pref-count"
                      type="number"
                      min={MIN_QUIZ_COUNT}
                      max={MAX_QUIZ_COUNT}
                      step={1}
                      disabled={disabled}
                      value={count}
                      onChange={(e) => setCount(e.target.value)}
                    />
                    <button
                      type="button"
                      className="settings-control-button"
                      aria-label="增加默认题量"
                      disabled={disabled || numericCount >= MAX_QUIZ_COUNT}
                      onClick={() => stepCount(1)}
                    >+</button>
                  </div>
                  <span className="study-pref-note">每轮 {MIN_QUIZ_COUNT}–{MAX_QUIZ_COUNT} 题</span>
                </div>
                {!validCount ? <p className="field-error">请输入 {MIN_QUIZ_COUNT} 到 {MAX_QUIZ_COUNT} 之间的整数</p> : null}
              </div>
            </li>

            <li className="settings-field settings-field--compact">
              <div className="settings-field__head">
                <span className="settings-field__label">默认出题模型</span>
              </div>
              <div className="settings-field__value">
                <div className="study-pref-models" role="radiogroup" aria-label="默认出题模型">
                  {STUDY_MODEL_CHOICES.map((choice) => {
                    const info = modelInfoMap.get(choice.id)
                    const selected = model === choice.id
                    const statusText = info
                      ? (info.configured ? (info.model || '已配置') : '未配置')
                      : choice.hint
                    return (
                      <label key={choice.id} className={`study-pref-model${selected ? ' is-selected' : ''}`}>
                        <input
                          type="radio"
                          name="study-default-model"
                          value={choice.id}
                          checked={selected}
                          disabled={disabled}
                          onChange={() => setModel(choice.id)}
                        />
                        <span className="study-pref-model__title">
                          <strong>{choice.label}</strong>
                          {selected ? <IconCheck size={14} /> : null}
                        </span>
                        <small title={statusText}>{statusText}</small>
                      </label>
                    )
                  })}
                </div>
              </div>
            </li>

            <li className="settings-field settings-field--compact">
              <div className="settings-field__head">
                <span className="settings-field__label">默认题型偏好</span>
              </div>
              <div className="settings-field__value">
                <div className="study-pref-types-head">
                  <span>{types.length ? `已选 ${types.length} 种题型` : '按资料自动选择题型'}</span>
                  {types.length ? (
                    <button type="button" className="account-card__link" disabled={disabled} onClick={() => setTypes([])}>
                      自动选题型
                    </button>
                  ) : null}
                </div>
                <div className="study-pref-type-groups">
                  {QUESTION_TYPE_GROUPS.map((group) => (
                    <div key={group.label} className="study-pref-type-group">
                      <span className="study-pref-type-group__label">{group.label}</span>
                      <div className="study-pref-types">
                        {group.options.map((option) => {
                          const checked = types.includes(option.value)
                          return (
                            <label key={option.value} className={`study-pref-type${checked ? ' is-selected' : ''}`}>
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                onChange={() => toggleType(option.value)}
                              />
                              <span>{option.label}</span>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </li>
          </ul>
        </div>
        {publicDemo ? (
          <p className="settings-model__note">独立学习模型与用途分配仅在本地运行时开放。</p>
        ) : recallUnavailable ? (
          <p className="settings-model__note">{recallUnavailable}</p>
        ) : null}
      </section>

      {!publicDemo && recallDraft ? (
        <>
          <details className="settings-advanced">
            <summary>
              <span>学习专用云端 API</span>
              <small className="study-summary-tag">
                {recallDraft.hasApiKey ? `已配置 · ${recallDraft.model || '未填模型'}` : '未配置'}
              </small>
            </summary>
            <div className="study-drawer-body">
              <div className="study-presets" role="group" aria-label="常用云端服务预设">
                {RECALL_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={activePresetId === preset.id}
                    onClick={() => updateRecall({
                      provider: preset.provider,
                      baseUrl: preset.baseUrl,
                      ...(preset.model ? { model: preset.model } : {}),
                    })}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <ul className="settings-fields settings-fields--rows">
                <li className="settings-field settings-field--compact">
                  <div className="settings-field__head">
                    <label className="settings-field__label" htmlFor="recall-base-url">API 地址</label>
                  </div>
                  <div className="settings-field__value">
                    <input
                      id="recall-base-url"
                      type="text"
                      disabled={disabled}
                      value={recallDraft.baseUrl || ''}
                      placeholder="https://api.deepseek.com"
                      onChange={(e) => updateRecall({ baseUrl: e.target.value })}
                    />
                  </div>
                </li>
                <li className="settings-field settings-field--compact">
                  <div className="settings-field__head">
                    <label className="settings-field__label" htmlFor="recall-api-key">API Key</label>
                  </div>
                  <div className="settings-field__value">
                    <input
                      id="recall-api-key"
                      type="password"
                      disabled={disabled}
                      value={apiKeyInput}
                      placeholder={recallDraft.hasApiKey ? `已配置 ${recallDraft.apiKeyPreview || ''}（留空保留）` : '未配置'}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) => { setApiKeyInput(e.target.value); setApiTestResult(null) }}
                    />
                  </div>
                </li>
                <li className="settings-field settings-field--compact">
                  <div className="settings-field__head">
                    <label className="settings-field__label" htmlFor="recall-api-model">默认模型名</label>
                  </div>
                  <div className="settings-field__value">
                    <div className="settings-field__control settings-field__control--action">
                      <input
                        id="recall-api-model"
                        type="text"
                        disabled={disabled}
                        value={recallDraft.model || ''}
                        placeholder="deepseek-flash"
                        onChange={(e) => updateRecall({ model: e.target.value })}
                      />
                      <button
                        type="button"
                        className="settings-control-button"
                        disabled={disabled || testingApi}
                        onClick={testRecallApi}
                      >
                        {testingApi ? '测试中…' : '测试连接'}
                      </button>
                    </div>
                    {apiTestResult ? (
                      <p className="settings-field__hint" role="status">
                        {apiTestResult.ok
                          ? `连接正常${apiTestResult.latencyMs != null ? ` · ${apiTestResult.latencyMs} ms` : ''}`
                          : (apiTestResult.error || '连接失败')}
                      </p>
                    ) : null}
                  </div>
                </li>
                <li className="settings-field settings-field--compact">
                  <div className="settings-field__head">
                    <label className="settings-field__label" htmlFor="recall-reasoning-effort">推理强度</label>
                  </div>
                  <div className="settings-field__value">
                    <select
                      id="recall-reasoning-effort"
                      disabled={disabled}
                      value={recallDraft.reasoningEffort || 'none'}
                      onChange={(e) => updateRecall({ reasoningEffort: e.target.value })}
                    >
                      {REASONING_EFFORTS.map((item) => (
                        <option key={item.value} value={item.value}>{item.label}</option>
                      ))}
                    </select>
                  </div>
                </li>
                {recallDraft.provider === 'deepseek' ? (
                  <li className="settings-field settings-field--compact">
                    <div className="settings-field__head">
                      <label className="settings-field__label" htmlFor="recall-web-search">联网查证</label>
                    </div>
                    <div className="settings-field__value">
                      <label className="study-pref-check" htmlFor="recall-web-search">
                        <input
                          id="recall-web-search"
                          type="checkbox"
                          disabled={disabled}
                          checked={Boolean(recallDraft.webSearch)}
                          onChange={(e) => updateRecall({ webSearch: e.target.checked })}
                        />
                        <span>开启 DeepSeek 联网查证</span>
                      </label>
                    </div>
                  </li>
                ) : null}
              </ul>
            </div>
          </details>

          <details className="settings-advanced">
            <summary>
              <span>学习专用本地 Ollama</span>
              <small className="study-summary-tag">{recallDraft.ollamaModel || 'qwen3.5:9b'}</small>
            </summary>
            <div className="study-drawer-body">
              <ul className="settings-fields settings-fields--rows">
                <li className="settings-field settings-field--compact">
                  <div className="settings-field__head">
                    <label className="settings-field__label" htmlFor="recall-ollama-url">Ollama 地址</label>
                  </div>
                  <div className="settings-field__value">
                    <input
                      id="recall-ollama-url"
                      type="text"
                      disabled={disabled}
                      value={recallDraft.ollamaUrl || ''}
                      placeholder="http://127.0.0.1:11434"
                      onChange={(e) => updateRecall({ ollamaUrl: e.target.value })}
                    />
                  </div>
                </li>
                <li className="settings-field settings-field--compact">
                  <div className="settings-field__head">
                    <label className="settings-field__label" htmlFor="recall-ollama-model">默认本地模型</label>
                  </div>
                  <div className="settings-field__value">
                    <input
                      id="recall-ollama-model"
                      type="text"
                      disabled={disabled}
                      value={recallDraft.ollamaModel || ''}
                      placeholder="qwen3.5:9b"
                      onChange={(e) => updateRecall({ ollamaModel: e.target.value })}
                    />
                  </div>
                </li>
              </ul>
            </div>
          </details>

          <details className="settings-advanced">
            <summary>
              <span>学习用途分配</span>
              <small className="study-summary-tag">出题、判题、视觉与背诵模型来源</small>
            </summary>
            <div className="study-drawer-body">
              <ul className="study-roles">
                {MODEL_ROLES.map((role) => {
                  const current = recallDraft[role.source] === 'ollama' ? 'ollama' : 'api'
                  return (
                    <li key={role.source} className="study-role">
                      <div className="study-role__info">
                        <strong>{role.label}</strong>
                        <span>{role.hint}</span>
                      </div>
                      <div className="study-role-toggle" role="group" aria-label={`${role.label}模型来源`}>
                        <button
                          type="button"
                          disabled={disabled}
                          aria-pressed={current === 'api'}
                          onClick={() => updateRecall({ [role.source]: 'api' })}
                        >云端 API</button>
                        <button
                          type="button"
                          disabled={disabled}
                          aria-pressed={current === 'ollama'}
                          onClick={() => updateRecall({ [role.source]: 'ollama' })}
                        >本地 Ollama</button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          </details>
        </>
      ) : null}
    </div>
  )
})

export default StudyQuizSettingsPanel
