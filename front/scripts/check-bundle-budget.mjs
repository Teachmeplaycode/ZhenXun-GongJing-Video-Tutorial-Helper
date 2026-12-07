#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const KB = 1024

export const DEFAULT_BUDGETS = {
  entryJsRaw: 250 * KB,
  entryJsGzip: 85 * KB,
  entryCssRaw: 265 * KB,
  entryCssGzip: 68 * KB,
  maxFontWoff2: 110 * KB,
}

function resolveAssetPath(distDir, ref) {
  const clean = ref.split('?')[0].split('#')[0]
  const idx = clean.indexOf('/assets/')
  const rel = idx >= 0 ? clean.slice(idx + 1) : clean.replace(/^\/+/, '')
  return path.join(distDir, rel)
}

function sumFiles(paths) {
  let raw = 0
  let gzip = 0
  for (const filePath of paths) {
    if (!fs.existsSync(filePath)) continue
    const buf = fs.readFileSync(filePath)
    raw += buf.length
    gzip += zlib.gzipSync(buf).length
  }
  return { raw, gzip }
}

export function measureDistBundle(distDir) {
  const indexPath = path.join(distDir, 'index.html')
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Missing built index.html at ${indexPath}`)
  }
  const html = fs.readFileSync(indexPath, 'utf8')

  const jsRefs = [...html.matchAll(/<script[^>]+type="module"[^>]+src="([^"]+\.js)"/gi)].map((m) => m[1])
  const cssRefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+\.css)"/gi)].map((m) => m[1])

  const jsFiles = jsRefs.map((ref) => resolveAssetPath(distDir, ref))
  const cssFiles = cssRefs.map((ref) => resolveAssetPath(distDir, ref))
  if (!jsFiles.length || !cssFiles.length) {
    throw new Error(`Could not detect entry JS/CSS assets in ${indexPath}`)
  }

  const js = sumFiles(jsFiles)
  const css = sumFiles(cssFiles)

  const assetsDir = path.join(distDir, 'assets')
  let maxFontWoff2 = 0
  let maxFontName = ''
  if (fs.existsSync(assetsDir)) {
    for (const name of fs.readdirSync(assetsDir)) {
      if (!name.endsWith('.woff2')) continue
      const size = fs.statSync(path.join(assetsDir, name)).size
      if (size > maxFontWoff2) {
        maxFontWoff2 = size
        maxFontName = name
      }
    }
  }

  return {
    entryJsRaw: js.raw,
    entryJsGzip: js.gzip,
    entryCssRaw: css.raw,
    entryCssGzip: css.gzip,
    maxFontWoff2,
    maxFontName,
    entryJsFiles: jsFiles.map((p) => path.basename(p)),
    entryCssFiles: cssFiles.map((p) => path.basename(p)),
  }
}

export function evaluateBundleBudget(distDir, budgets = DEFAULT_BUDGETS) {
  const metrics = measureDistBundle(distDir)
  const checks = [
    { key: 'entryJsRaw', label: 'Entry JS (raw)', actual: metrics.entryJsRaw, limit: budgets.entryJsRaw },
    { key: 'entryJsGzip', label: 'Entry JS (gzip)', actual: metrics.entryJsGzip, limit: budgets.entryJsGzip },
    { key: 'entryCssRaw', label: 'Entry CSS (raw)', actual: metrics.entryCssRaw, limit: budgets.entryCssRaw },
    { key: 'entryCssGzip', label: 'Entry CSS (gzip)', actual: metrics.entryCssGzip, limit: budgets.entryCssGzip },
    {
      key: 'maxFontWoff2',
      label: `Max .woff2 (${metrics.maxFontName || 'none'})`,
      actual: metrics.maxFontWoff2,
      limit: budgets.maxFontWoff2,
    },
  ].map((row) => ({ ...row, ok: row.actual <= row.limit }))

  return { ok: checks.every((c) => c.ok), metrics, checks }
}

const fmtKb = (bytes) => `${(bytes / KB).toFixed(2)} kB`

function main() {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const distDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(rootDir, 'dist')
  const result = evaluateBundleBudget(distDir)

  console.log(`Bundle budget report (${distDir}):`)
  for (const row of result.checks) {
    const status = row.ok ? 'PASS' : 'FAIL'
    console.log(`  [${status}] ${row.label}: ${fmtKb(row.actual)} / limit ${fmtKb(row.limit)}`)
  }
  if (!result.ok) {
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
