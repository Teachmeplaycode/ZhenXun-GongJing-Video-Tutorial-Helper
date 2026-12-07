'use strict'

const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

function isWindows(platform = process.platform) {
  return platform === 'win32'
}

function pathForPlatform(platform = process.platform) {
  return isWindows(platform) ? path.win32 : path.posix
}

function venvPythonPath(venvDir, platform = process.platform) {
  const pathMod = pathForPlatform(platform)
  return isWindows(platform)
    ? pathMod.join(venvDir, 'Scripts', 'python.exe')
    : pathMod.join(venvDir, 'bin', 'python')
}

function buildRuntimePath(basePath = process.env.PATH || '', platform = process.platform, homeDir = os.homedir()) {
  const pathMod = pathForPlatform(platform)
  const sep = isWindows(platform) ? ';' : ':'
  const extras = isWindows(platform)
    ? [
        pathMod.join(homeDir, '.local', 'bin'),
        pathMod.join(homeDir, '.cargo', 'bin'),
      ]
    : [
        '/opt/homebrew/bin',
        '/opt/homebrew/sbin',
        '/usr/local/bin',
        pathMod.join(homeDir, '.local', 'bin'),
        pathMod.join(homeDir, '.cargo', 'bin'),
        '/usr/bin',
        '/bin',
      ]
  const seen = new Set()
  const merged = []
  for (const entry of [...extras, ...String(basePath).split(sep)]) {
    const clean = entry.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    merged.push(clean)
  }
  return merged.join(sep)
}

function findExecutable(name, pathValue, platform = process.platform, existsSync = fs.existsSync) {
  const pathMod = pathForPlatform(platform)
  const sep = isWindows(platform) ? ';' : ':'
  const exts = isWindows(platform) ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of String(pathValue || '').split(sep)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = pathMod.join(dir, name.endsWith(ext) ? name : `${name}${ext}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function resolvePaths({
  isPackaged = false,
  resourcesPath = '',
  repoRoot = '',
  userDataDir = '',
  env = process.env,
}) {
  const frontDistDir = env.FRAMESEEK_FRONT_DIST
    || (isPackaged ? path.join(resourcesPath, 'front-dist') : path.join(repoRoot, 'front', 'dist'))

  const backendDir = env.FRAMESEEK_BACKEND_DIR
    || (isPackaged ? path.join(resourcesPath, 'backend') : path.join(repoRoot, 'backend'))

  const dataDir = env.GONGJING_DATA_DIR
    || (isPackaged ? path.join(userDataDir, 'data') : path.join(backendDir, 'data'))

  const configDir = env.GONGJING_CONFIG_DIR
    || (isPackaged ? path.join(userDataDir, 'config') : backendDir)

  const managedVenvDir = path.join(userDataDir || path.join(os.homedir(), '.frameseek'), 'backend-venv')
  const logsDir = path.join(userDataDir || path.join(os.homedir(), '.frameseek'), 'logs')
  const alcedoName = isWindows() ? 'alcedo.exe' : 'alcedo'
  const alcedoBin = env.ALCEDO_BIN
    || (isPackaged
      ? path.join(resourcesPath, 'bin', alcedoName)
      : path.join(repoRoot, 'desktop', 'build', 'bin', alcedoName))

  return {
    frontDistDir,
    backendDir,
    dataDir,
    configDir,
    managedVenvDir,
    logsDir,
    alcedoBin,
  }
}

function resolvePythonCandidate({
  paths,
  savedConfig = {},
  env = process.env,
  platform = process.platform,
  existsSync = fs.existsSync,
}) {
  const pathMod = pathForPlatform(platform)
  const candidates = [
    env.FRAMESEEK_PYTHON,
    savedConfig.pythonPath,
    venvPythonPath(pathMod.join(paths.backendDir, '.venv'), platform),
    venvPythonPath(paths.managedVenvDir, platform),
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { python: candidate, needsBootstrap: false }
    }
  }

  return {
    python: venvPythonPath(paths.managedVenvDir, platform),
    needsBootstrap: true,
  }
}

function buildBackendEnv({
  paths,
  port,
  baseEnv = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  existsSync = fs.existsSync,
}) {
  const env = {
    ...baseEnv,
    PATH: buildRuntimePath(baseEnv.PATH || '', platform, homeDir),
    PYTHONUNBUFFERED: '1',
    GONGJING_DATA_DIR: paths.dataDir,
    GONGJING_CONFIG_DIR: paths.configDir,
    FRAMESEEK_FRONT_DIST: paths.frontDistDir,
    FRAMESEEK_DESKTOP: '1',
    FRAMESEEK_PORT: String(port),
  }
  if (!env.ALCEDO_BIN && paths.alcedoBin && existsSync(paths.alcedoBin)) {
    env.ALCEDO_BIN = paths.alcedoBin
  }
  return env
}

function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, host, () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

function probeHealth(url, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => {
        if (res.statusCode !== 200) {
          resolve({ ok: false, status: res.statusCode })
          return
        }
        try {
          const data = JSON.parse(body)
          resolve({ ok: Boolean(data && data.ok), data })
        } catch {
          resolve({ ok: false, status: res.statusCode })
        }
      })
    })
    req.on('error', () => resolve({ ok: false }))
    req.on('timeout', () => {
      req.destroy()
      resolve({ ok: false })
    })
  })
}

async function waitForBackendHealth(url, { timeoutMs = 45000, intervalMs = 250, isExited = () => false } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (isExited()) {
      throw new Error('后端进程在就绪前意外退出，请查看日志排查依赖或环境问题。')
    }
    const result = await probeHealth(url, Math.min(2000, Math.max(500, deadline - Date.now())))
    if (result.ok) return result.data
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`等待本地后端就绪超时（${Math.round(timeoutMs / 1000)}s）。`)
}

module.exports = {
  buildBackendEnv,
  buildRuntimePath,
  findExecutable,
  findFreePort,
  probeHealth,
  resolvePaths,
  resolvePythonCandidate,
  venvPythonPath,
  waitForBackendHealth,
}
