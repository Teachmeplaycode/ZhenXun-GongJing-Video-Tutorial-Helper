import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_ROOT = path.resolve(__dirname, '..')
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..')
const BUILD_DIR = path.join(DESKTOP_ROOT, 'build')
const SVG_SOURCE = path.join(REPO_ROOT, 'front', 'public', 'brand', 'snake-mark.svg')
const ICON_PNG = path.join(BUILD_DIR, 'icon.png')
const ICON_ICNS = path.join(BUILD_DIR, 'icon.icns')
const ICON_ICO = path.join(BUILD_DIR, 'icon.ico')
const FORCE = process.argv.includes('--force')

function buildIcoFromPngs(entries) {
  // Standard ICO container with embedded PNG frames (supported by Windows Vista+ and electron-builder).
  const count = entries.length
  const headerSize = 6 + count * 16
  let offset = headerSize
  const header = Buffer.alloc(headerSize)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(count, 4)

  entries.forEach(({ size, data }, index) => {
    const pos = 6 + index * 16
    header.writeUInt8(size >= 256 ? 0 : size, pos)
    header.writeUInt8(size >= 256 ? 0 : size, pos + 1)
    header.writeUInt8(0, pos + 2)
    header.writeUInt8(0, pos + 3)
    header.writeUInt16LE(1, pos + 4)
    header.writeUInt16LE(32, pos + 6)
    header.writeUInt32LE(data.length, pos + 8)
    header.writeUInt32LE(offset, pos + 12)
    offset += data.length
  })

  return Buffer.concat([header, ...entries.map((e) => e.data)])
}

function resizePngMac(src, dest, size) {
  execFileSync('sips', ['-z', String(size), String(size), src, '--out', dest], { stdio: 'ignore' })
}

function renderSvgToPngMac(svgPath, outPng) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frameseek-icon-'))
  try {
    // Extract the Möbius ribbon paths only (drop any inner card border or gradient) and render a
    // crisp pure-black mark on a clean full-bleed white squircle with zero inner frame.
    const raw = fs.readFileSync(svgPath, 'utf8')
    const paths = [...raw.matchAll(/<path\b[^>]*\/>/g)].map((m) => m[0]).join('\n      ')
    if (!paths) {
      throw new Error(`No <path> elements found in ${svgPath}`)
    }
    const cleanSvg = path.join(tmpDir, 'frameseek-app-icon.svg')
    fs.writeFileSync(
      cleanSvg,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14.4" fill="#FFFFFF" />
  <g transform="translate(8.8 15.4) scale(0.725)" fill="#141413">
      ${paths}
  </g>
</svg>`,
      'utf8',
    )
    execFileSync('qlmanage', ['-t', '-s', '1024', '-o', tmpDir, cleanSvg], { stdio: 'ignore' })
    const rendered = path.join(tmpDir, `${path.basename(cleanSvg)}.png`)
    if (!fs.existsSync(rendered)) {
      throw new Error(`qlmanage did not produce ${rendered}`)
    }
    fs.copyFileSync(rendered, outPng)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

function generateIcons() {
  fs.mkdirSync(BUILD_DIR, { recursive: true })
  if (!FORCE && fs.existsSync(ICON_PNG) && fs.existsSync(ICON_ICNS) && fs.existsSync(ICON_ICO)) {
    console.log('Desktop icons already present; pass --force to regenerate.')
    return
  }

  if (process.platform !== 'darwin') {
    if (fs.existsSync(ICON_PNG) && fs.existsSync(ICON_ICO)) {
      console.log('Using pre-generated desktop icons on non-macOS host.')
      return
    }
    throw new Error('Regenerating .icns/.ico from SVG requires macOS (or commit desktop/build/icon.*).')
  }

  if (!fs.existsSync(SVG_SOURCE)) {
    throw new Error(`Missing icon SVG source: ${SVG_SOURCE}`)
  }

  renderSvgToPngMac(SVG_SOURCE, ICON_PNG)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frameseek-iconset-'))
  const iconsetDir = path.join(tmpDir, 'icon.iconset')
  fs.mkdirSync(iconsetDir, { recursive: true })

  try {
    const icnsSpecs = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024],
    ]
    for (const [name, size] of icnsSpecs) {
      resizePngMac(ICON_PNG, path.join(iconsetDir, name), size)
    }
    execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', ICON_ICNS], { stdio: 'inherit' })

    const icoSizes = [16, 32, 48, 64, 128, 256]
    const icoEntries = icoSizes.map((size) => {
      const target = path.join(tmpDir, `ico-${size}.png`)
      resizePngMac(ICON_PNG, target, size)
      return { size, data: fs.readFileSync(target) }
    })
    fs.writeFileSync(ICON_ICO, buildIcoFromPngs(icoEntries))
    console.log('Generated desktop icons:', ICON_PNG, ICON_ICNS, ICON_ICO)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

generateIcons()
