import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_BUDGETS, evaluateBundleBudget } from '../scripts/check-bundle-budget.mjs'

function makeDist(tmpDir, { jsBytes = 10_000, cssBytes = 10_000, fontBytes = 40_000 } = {}) {
  const dist = path.join(tmpDir, 'dist')
  const assets = path.join(dist, 'assets')
  fs.mkdirSync(assets, { recursive: true })
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="/ZhenXun/assets/index-abc.css"></head>'
    + '<body><script type="module" src="/ZhenXun/assets/index-abc.js"></script></body></html>',
  )
  // High-entropy-ish deterministic bytes won't collapse to zero under gzip if needed, here we test both raw & gzip.
  fs.writeFileSync(path.join(assets, 'index-abc.js'), Buffer.alloc(jsBytes, 0x61))
  fs.writeFileSync(path.join(assets, 'index-abc.css'), Buffer.alloc(cssBytes, 0x62))
  fs.writeFileSync(path.join(assets, 'font-slice.woff2'), Buffer.alloc(fontBytes, 0x63))
  return dist
}

test('evaluateBundleBudget passes when entry JS, entry CSS, and WOFF2 slices stay within limits', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-ok-'))
  try {
    const dist = makeDist(tmp, { jsBytes: 120_000, cssBytes: 150_000, fontBytes: 60_000 })
    const result = evaluateBundleBudget(dist, DEFAULT_BUDGETS)
    assert.equal(result.ok, true)
    assert.equal(result.metrics.maxFontName, 'font-slice.woff2')
    assert.equal(result.metrics.maxFontWoff2, 60_000)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('evaluateBundleBudget fails when monolithic font or oversized CSS exceeds thresholds', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-fail-'))
  try {
    const dist = makeDist(tmp, { jsBytes: 100_000, cssBytes: 310_000, fontBytes: 615_000 })
    const result = evaluateBundleBudget(dist, DEFAULT_BUDGETS)
    assert.equal(result.ok, false)
    const failed = result.checks.filter((c) => !c.ok).map((c) => c.key)
    assert.ok(failed.includes('entryCssRaw'))
    assert.ok(failed.includes('maxFontWoff2'))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
