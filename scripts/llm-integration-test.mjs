#!/usr/bin/env node
/**
 * End-to-end LLM integration test using the local mock OpenAI-compatible server.
 * Verifies: SSE streaming, [emotion]/[remember] parsing, memory persistence, safe tool call without modal,
 * dangerous run_shell approval modal + execution, and denial flow.
 *
 * Usage: npm run build && node scripts/llm-integration-test.mjs
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { startMockLlm } from './llm-mock-server.mjs'

const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronPath = require('electron')
const outDir = join(root, 'smoke-out-llm')
const userData = join(root, '.tmp', 'llm-userdata')

rmSync(outDir, { recursive: true, force: true })
rmSync(userData, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
mkdirSync(userData, { recursive: true })

const mock = await startMockLlm(0)
console.log('[llm-test] mock server:', mock.baseUrl)

const settings = {
  brain: {
    provider: 'openai',
    baseUrl: mock.baseUrl,
    apiKey: 'mock-key',
    model: 'mock-bijou',
    temperature: 0.3,
    maxTokens: 420,
    historyTurns: 8,
    toolsEnabled: true,
    pcEngine: 'builtin',
    autoApproveSafe: true
  },
  voice: { ttsEnabled: false, sttEngine: 'local' },
  twitch: { enabled: false },
  avatar: { modelPath: '', chromaMode: false, scale: 1 }
}
writeFileSync(join(userData, 'settings.json'), JSON.stringify(settings, null, 2), 'utf8')

const child = spawn(electronPath, ['.'], {
  cwd: root,
  env: {
    ...process.env,
    BIJOU_SMOKE: '1',
    BIJOU_SMOKE_MODE: 'llm',
    BIJOU_SMOKE_OUT: outDir,
    BIJOU_USER_DATA: userData,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
  },
  stdio: 'inherit',
  windowsHide: false
})

const timeout = setTimeout(() => {
  console.error('[llm-test] timeout — killing Electron')
  try {
    child.kill()
  } catch {
    /* ignore */
  }
}, 150000)

child.on('exit', async (code) => {
  clearTimeout(timeout)
  let result = null
  try {
    result = JSON.parse(readFileSync(join(outDir, 'result.json'), 'utf8'))
  } catch {
    console.error('[llm-test] result.json not found')
  }
  await mock.close()
  console.log('\n[llm-test] mock server state:', JSON.stringify(mock.state, null, 2))
  if (result) console.log('\n[llm-test] result.json:\n' + JSON.stringify(result, null, 2))
  const ok =
    code === 0 &&
    Boolean(result?.ok) &&
    mock.state.scenarios.includes('sse_stream') &&
    mock.state.scenarios.includes('list_directory') &&
    mock.state.scenarios.includes('run_shell_approve') &&
    mock.state.scenarios.includes('run_shell_deny') &&
    mock.state.approvedResultSeen &&
    mock.state.deniedSeen
  console.log(`\n[llm-test] ${ok ? 'PASS' : 'FAIL'} (electron exit=${code})`)
  process.exit(ok ? 0 : 1)
})
