import { expect, it } from 'vitest'
import { ollamaModelPage } from './localModels'

const catalogue = [{ model: 'qwen3.5:9b' }, { model: 'qwen2.5-coder:1.5b-base' }]

it('links known catalogue tags and uses the model page for unlisted variants', () => {
  expect(ollamaModelPage('qwen3.5:9b', catalogue)).toBe('https://ollama.com/library/qwen3.5:9b')
  expect(ollamaModelPage('qwen3.5:locally-edited', catalogue)).toBe('https://ollama.com/library/qwen3.5')
  expect(ollamaModelPage('registry.ollama.ai/library/qwen2.5-coder:1.5b-base', catalogue))
    .toBe('https://ollama.com/library/qwen2.5-coder:1.5b-base')
})

it('links namespaced Ollama models to their public model page', () => {
  expect(ollamaModelPage('alibayram/medgemma:4b', catalogue)).toBe('https://ollama.com/alibayram/medgemma')
  expect(ollamaModelPage('registry.ollama.ai/alibayram/medgemma:4b', catalogue)).toBe('https://ollama.com/alibayram/medgemma')
})

it.each([
  'private-local:test',
  'library/private-local:test',
  'hf.co/owner/model:gguf',
  'example.invalid/private-model:latest',
  '//example.invalid/payload',
  'https://example.invalid/payload',
  'owner/../outside',
  'owner/model%2fother',
  'owner/model?next=https://example.invalid',
])('leaves unrecognized or invalid model names out of direct links (%s)', (name) => {
  expect(ollamaModelPage(name, catalogue)).toBeNull()
})
