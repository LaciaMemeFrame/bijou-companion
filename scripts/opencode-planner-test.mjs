#!/usr/bin/env node
/**
 * Real OpenCode CLI integration test: provider=opencode, PC planner enabled.
 * Sends "посмотри файлы в assets" and "сделай скриншот" through the app; expects the planner to call
 * Bijou tools (list_directory, take_screenshot) and OpenCode to comment on the results.
 *
 * Usage: npm run build && node scripts/opencode-planner-test.mjs
 * Requires a working/authenticated OpenCode CLI (uses the user's configured default model).
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronPath = require('electron')
const outDir = join(root, 'smoke-out-opencode')
const userData = join(root, '.tmp', 'opencode-userdata')

rmSync(outDir, { recursive: true, force: true })
rmSync(userData, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
mkdirSync(userData, { recursive: true })

const settings = {
  brain: {
    provider: 'opencode',
    toolsEnabled: true,
    pcEngine: 'builtin',
    autoApproveSafe: true,
    opencodePath: '',
    opencodeModel: ''
  },
  voice: { ttsEnabled: false, sttEngine: 'local' },
  twitch: { enabled: false },
  avatar: { modelPath: '', chromaMode: false, scale: 1 }
}
writeFileSync(join(userData, 'settings.json'), JSON.stringify(settings, null, 2), 'utf8')
const startedAt = Date.now()

const child = spawn(electronPath, ['.'], {
  cwd: root,
  env: {
    ...process.env,
    BIJOU_SMOKE: '1',
    BIJOU_SMOKE_MODE: 'opencode',
    BIJOU_SMOKE_OUT: outDir,
    BIJOU_USER_DATA: userData,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
  },
  stdio: 'inherit',
  windowsHide: false
})

const timeout = setTimeout(() => {
  console.error('[opencode-test] timeout — killing Electron')
  try {
    child.kill()
  } catch {
    /* ignore */
  }
}, 180000)

child.on('exit', (code) => {
  clearTimeout(timeout)
  let result = null
  try {
    result = JSON.parse(readFileSync(join(outDir, 'result.json'), 'utf8'))
  } catch {
    console.error('[opencode-test] result.json not found')
  }
  // The screenshots folder is the user's real Pictures folder; report the newest file written by this run.
  const shotsDir = join(process.env.USERPROFILE || '', 'Pictures', 'Bijou Screenshots')
  let newShot = null
  if (existsSync(shotsDir)) {
    const files = require('node:fs').readdirSync(shotsDir).map((f) => ({ f, t: require('node:fs').statSync(join(shotsDir, f)).mtimeMs })).filter((x) => x.f.endsWith('.png') && x.t >= startedAt - 2000).sort((a, b) => b.t - a.t)
    newShot = files[0]?.f || null
  }
  console.log('\n[opencode-test] new screenshot:', newShot)
  if (result) {
    console.log('\n[opencode-test] planner:', JSON.stringify(result.opencodePlanner, null, 2))
    console.log('[opencode-test] result.ok:', result.ok, 'error:', result.error || null)
  }
  const ok = code === 0 && Boolean(result?.ok) && Boolean(newShot || result?.opencodePlanner?.screenshotToolSeen)
  console.log(`\n[opencode-test] ${ok ? 'PASS' : 'FAIL'} (electron exit=${code})`)
  process.exit(ok ? 0 : 1)
})
