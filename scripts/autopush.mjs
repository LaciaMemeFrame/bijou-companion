#!/usr/bin/env node
/**
 * Commit and push the current development stage.
 * Usage: npm run autopush -- "feat: описание этапа"
 * If no message is given, a timestamped autosync message is used.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const message = process.argv.slice(2).join(' ').trim() || `chore(autosync): ${new Date().toLocaleString('ru-RU')}`

const FORBIDDEN = [
  /(^|\/)(node_modules|\.venv|venv|release|out|dist|smoke-out|\.tmp)\//i,
  /(^|\/)\.env($|\.)/i,
  /\.(glb|gltf|fbx|vrm|zip|7z|rar|gguf|safetensors|ckpt|onnx|bin|pt|pth|mp3|wav)$/i,
  /(^|\/)(settings|memory)\.json$/i
]

function git(args, options = {}) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      ...options
    }).trim()
  } catch (error) {
    const out = `${error.stdout || ''}\n${error.stderr || ''}`.trim()
    throw new Error(out || error.message)
  }
}

try {
  git(['rev-parse', '--is-inside-work-tree'])
  git(['add', '-A'])
  const staged = git(['diff', '--cached', '--name-only']).split(/\r?\n/).filter(Boolean)
  if (!staged.length) {
    console.log('[autopush] Нет изменений для коммита.')
    process.exit(0)
  }
  const bad = staged.filter((file) => FORBIDDEN.some((re) => re.test(file)))
  if (bad.length) {
    git(['reset'])
    console.error('[autopush] ЗАПРЕЩЁННЫЕ ФАЙЛЫ В ИНДЕКСЕ — коммит отменён:')
    for (const file of bad) console.error('  -', file)
    process.exit(1)
  }
  console.log(`[autopush] Файлов в коммите: ${staged.length}`)
  console.log(git(['commit', '-m', message]))
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  const remotes = git(['remote']).split(/\r?\n/).filter(Boolean)
  if (!existsSync(resolve(root, '.git')) || !remotes.includes('origin')) {
    console.error('[autopush] Remote origin не настроен — коммит создан локально, push пропущен.')
    process.exit(0)
  }
  console.log(git(['push', '-u', 'origin', branch]))
  console.log(`[autopush] Готово: ${branch} → origin (${message})`)
} catch (error) {
  console.error('[autopush] Ошибка:', error instanceof Error ? error.message : String(error))
  process.exit(1)
}
