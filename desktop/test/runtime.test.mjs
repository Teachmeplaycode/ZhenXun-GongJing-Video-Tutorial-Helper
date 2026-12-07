import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import runtime from '../src/runtime.js'

const {
  buildBackendEnv,
  buildRuntimePath,
  findExecutable,
  findFreePort,
  resolvePaths,
  resolvePythonCandidate,
  waitForBackendHealth,
} = runtime

test('resolvePaths separates packaged userData paths from development repo paths', () => {
  const devPaths = resolvePaths({
    isPackaged: false,
    repoRoot: '/repo',
    userDataDir: '/user-data',
    env: {},
  })
  assert.equal(devPaths.frontDistDir, path.join('/repo', 'front', 'dist'))
  assert.equal(devPaths.backendDir, path.join('/repo', 'backend'))
  assert.equal(devPaths.dataDir, path.join('/repo', 'backend', 'data'))
  assert.equal(devPaths.configDir, path.join('/repo', 'backend'))

  const packagedPaths = resolvePaths({
    isPackaged: true,
    resourcesPath: '/Applications/FrameSeek.app/Contents/Resources',
    userDataDir: '/Users/alice/Library/Application Support/FrameSeek',
    env: {},
  })
  assert.equal(packagedPaths.frontDistDir, path.join('/Applications/FrameSeek.app/Contents/Resources', 'front-dist'))
  assert.equal(packagedPaths.backendDir, path.join('/Applications/FrameSeek.app/Contents/Resources', 'backend'))
  assert.equal(packagedPaths.dataDir, path.join('/Users/alice/Library/Application Support/FrameSeek', 'data'))
  assert.equal(packagedPaths.configDir, path.join('/Users/alice/Library/Application Support/FrameSeek', 'config'))
})

test('resolvePythonCandidate checks explicit override, saved config, repo venv, and managed venv in order', () => {
  const paths = {
    backendDir: '/app/backend',
    managedVenvDir: '/user/backend-venv',
  }
  const existing = new Set([path.posix.join('/app/backend', '.venv', 'bin', 'python')])
  const found = resolvePythonCandidate({
    paths,
    savedConfig: {},
    env: {},
    platform: 'darwin',
    existsSync: (p) => existing.has(p),
  })
  assert.equal(found.needsBootstrap, false)
  assert.equal(found.python, path.posix.join('/app/backend', '.venv', 'bin', 'python'))

  const missing = resolvePythonCandidate({
    paths,
    savedConfig: {},
    env: {},
    platform: 'win32',
    existsSync: () => false,
  })
  assert.equal(missing.needsBootstrap, true)
  assert.match(missing.python, /Scripts[\\/]python\.exe$/)
})

test('buildRuntimePath prepends Homebrew and user bins without duplicates and buildBackendEnv sets overrides', () => {
  const macPath = buildRuntimePath('/usr/bin:/opt/homebrew/bin', 'darwin', '/Users/alice')
  const parts = macPath.split(':')
  assert.equal(parts[0], '/opt/homebrew/bin')
  assert.equal(parts.filter((p) => p === '/opt/homebrew/bin').length, 1)

  const foundUv = findExecutable('uv', macPath, 'darwin', (p) => p === '/opt/homebrew/bin/uv')
  assert.equal(foundUv, '/opt/homebrew/bin/uv')

  const env = buildBackendEnv({
    paths: { dataDir: '/d', configDir: '/c', frontDistDir: '/f', alcedoBin: '/app/bin/alcedo' },
    port: 18123,
    baseEnv: { PATH: '/usr/bin' },
    platform: 'darwin',
    homeDir: '/Users/alice',
    existsSync: (p) => p === '/app/bin/alcedo',
  })
  assert.equal(env.GONGJING_DATA_DIR, '/d')
  assert.equal(env.GONGJING_CONFIG_DIR, '/c')
  assert.equal(env.FRAMESEEK_FRONT_DIST, '/f')
  assert.equal(env.ALCEDO_BIN, '/app/bin/alcedo')
  assert.equal(env.FRAMESEEK_DESKTOP, '1')
  assert.equal(env.FRAMESEEK_PORT, '18123')
})

test('findFreePort and waitForBackendHealth succeed against a local HTTP server', async () => {
  const port = await findFreePort('127.0.0.1')
  assert.ok(port > 0)

  let ready = false
  const server = http.createServer((req, res) => {
    if (req.url === '/api/health' && ready) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, version: 'test' }))
      return
    }
    res.writeHead(503)
    res.end('starting')
  })

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  setTimeout(() => { ready = true }, 120)
  try {
    const data = await waitForBackendHealth(`http://127.0.0.1:${port}/api/health`, {
      timeoutMs: 3000,
      intervalMs: 40,
    })
    assert.equal(data.ok, true)
    assert.equal(data.version, 'test')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
