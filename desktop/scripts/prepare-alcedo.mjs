import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_ROOT = path.resolve(__dirname, '..')
const BIN_DIR = path.join(DESKTOP_ROOT, 'build', 'bin')
const VERSION = process.env.ALCEDO_VERSION || '0.2.0'
const FORCE = process.argv.includes('--force')

function targetSpec() {
  const plat = process.env.ALCEDO_PLATFORM || process.platform
  const arch = process.env.ALCEDO_ARCH || process.arch
  if (plat === 'darwin' && arch === 'arm64') return { tag: 'darwin-arm64', exe: 'alcedo' }
  if (plat === 'darwin' && arch === 'x64') return { tag: 'darwin-x64', exe: 'alcedo' }
  if (plat === 'win32' && arch === 'x64') return { tag: 'win32-x64', exe: 'alcedo.exe' }
  if (plat === 'linux' && arch === 'x64') return { tag: 'linux-x64', exe: 'alcedo' }
  if (plat === 'linux' && arch === 'arm64') return { tag: 'linux-arm64', exe: 'alcedo' }
  throw new Error(`Unsupported platform for bundled alcedo: ${plat}-${arch}`)
}

async function prepareAlcedo() {
  const { tag, exe } = targetSpec()
  const destBin = path.join(BIN_DIR, exe)
  const stampFile = path.join(BIN_DIR, '.alcedo-stamp')
  const stampValue = `${tag}@${VERSION}`

  fs.mkdirSync(BIN_DIR, { recursive: true })
  if (!FORCE && fs.existsSync(destBin) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8').trim() === stampValue) {
    console.log(`Bundled alcedo ready: ${destBin} (${stampValue})`)
    return
  }

  const pkg = `alcedo-cli-${tag}`
  const url = `https://registry.npmjs.org/${pkg}/-/${pkg}-${VERSION}.tgz`
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frameseek-alcedo-'))
  try {
    console.log(`Downloading ${pkg}@${VERSION} from npm registry...`)
    const resp = await fetch(url)
    if (!resp.ok) {
      throw new Error(`Failed to fetch ${url}: HTTP ${resp.status}`)
    }
    const archive = path.join(tmpDir, `${pkg}-${VERSION}.tgz`)
    const bytes = Buffer.from(await resp.arrayBuffer())
    fs.writeFileSync(archive, bytes)

    const extractDir = path.join(tmpDir, 'out')
    fs.mkdirSync(extractDir, { recursive: true })
    execFileSync('tar', ['-xzf', archive, '-C', extractDir], { stdio: 'inherit' })

    const extractedBin = path.join(extractDir, 'package', 'bin', exe)
    if (!fs.existsSync(extractedBin)) {
      throw new Error(`Extracted archive did not contain ${extractedBin}`)
    }

    // Clear stale binaries from other architectures before copying.
    for (const existing of fs.readdirSync(BIN_DIR)) {
      if (existing === 'alcedo' || existing === 'alcedo.exe') {
        fs.rmSync(path.join(BIN_DIR, existing), { force: true })
      }
    }
    fs.copyFileSync(extractedBin, destBin)
    if (process.platform !== 'win32') {
      fs.chmodSync(destBin, 0o755)
    }
    fs.writeFileSync(stampFile, `${stampValue}\n`, 'utf8')
    console.log(`Prepared bundled alcedo: ${destBin} (${stampValue})`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

prepareAlcedo().catch((err) => {
  console.error(err)
  process.exit(1)
})
