#!/usr/bin/env node
/**
 * UI smoke test: launches the built Electron app with BIJOU_SMOKE=1 in an isolated user-data dir,
 * captures screenshots of the panel and overlay, exercises a demo chat turn + TTS + emotion switch,
 * writes smoke-out/result.json and exits with the app's code.
 *
 * Usage: npm run smoke
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronPath = require('electron')
const outDir = join(root, 'smoke-out')
const userData = join(root, '.tmp', 'smoke-userdata')

if (process.env.BIJOU_SMOKE_KEEP !== '1') {
  rmSync(outDir, { recursive: true, force: true })
  rmSync(userData, { recursive: true, force: true })
}
mkdirSync(outDir, { recursive: true })
mkdirSync(userData, { recursive: true })

const args = ['.']
if (process.env.BIJOU_SMOKE_ARGS) args.push(...process.env.BIJOU_SMOKE_ARGS.split(' ').filter(Boolean))

console.log('[smoke] launching electron:', electronPath)
const child = spawn(electronPath, args, {
  cwd: root,
  env: {
    ...process.env,
    BIJOU_SMOKE: '1',
    BIJOU_SMOKE_OUT: outDir,
    BIJOU_USER_DATA: userData,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
  },
  stdio: 'inherit',
  windowsHide: false
})

const timeout = setTimeout(() => {
  console.error('[smoke] timeout — killing Electron')
  try {
    child.kill()
  } catch {
    /* ignore */
  }
}, 150000)

child.on('exit', (code) => {
  clearTimeout(timeout)
  const resultFile = join(outDir, 'result.json')
  if (existsSync(resultFile)) {
    console.log('\n[smoke] result.json:\n' + readFileSync(resultFile, 'utf8'))
  } else {
    console.error('[smoke] no result.json produced')
  }
  process.exit(code ?? 1)
})
