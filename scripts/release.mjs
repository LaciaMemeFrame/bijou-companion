#!/usr/bin/env node
/**
 * Build the installer and publish a GitHub Release for the version in package.json.
 *
 * Usage:
 *   npm run release                # build (npm run dist) + create/update GitHub Release
 *   npm run release -- --skip-build  # upload the existing installer from release/
 *
 * Release notes: docs/releases/v<version>.md (required).
 * Assets: "release/Bijou Companion Setup <version>.exe" and its .blockmap.
 * Requirements: clean committed working tree, git remote origin (GitHub), authenticated gh CLI.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = new Set(process.argv.slice(2))
const skipBuild = args.has('--skip-build')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const tag = `v${version}`
const title = `Bijou Companion ${tag}`
const notesFile = join(root, 'docs', 'releases', `${tag}.md`)
const installer = join(root, 'release', `Bijou Companion Setup ${version}.exe`)
const blockmap = `${installer}.blockmap`

function ghPath() {
  const candidates = [
    'C:\\Program Files\\GitHub CLI\\gh.exe',
    'C:\\Program Files (x86)\\GitHub CLI\\gh.exe',
    join(process.env.LOCALAPPDATA || '', 'Programs', 'GitHub CLI', 'gh.exe'),
    join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'gh.exe')
  ]
  for (const c of candidates) if (existsSync(c)) return c
  return 'gh'
}

function run(file, fileArgs, options = {}) {
  return spawnSync(file, fileArgs, { cwd: root, stdio: 'inherit', windowsHide: false, ...options })
}

function capture(file, fileArgs) {
  return execFileSync(file, fileArgs, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

const gh = ghPath()

if (!existsSync(notesFile)) {
  console.error(`[release] Не найден файл заметок: ${notesFile}`)
  process.exit(1)
}

const status = capture('git', ['status', '--porcelain'])
if (status) {
  console.error('[release] Рабочее дерево не чистое — закоммить и запушь изменения перед релизом:\n' + status)
  process.exit(1)
}

if (!skipBuild) {
  console.log('[release] Сборка установщика: npm run dist')
  const build = run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dist'], { shell: process.platform === 'win32' })
  if (build.status !== 0) {
    console.error('[release] Сборка не удалась')
    process.exit(build.status ?? 1)
  }
}

if (!existsSync(installer)) {
  console.error(`[release] Не найден установщик: ${installer}\nСначала выполни npm run dist.`)
  process.exit(1)
}

const assets = [installer, existsSync(blockmap) ? blockmap : null].filter(Boolean)
let exists = false
try {
  capture(gh, ['release', 'view', tag, '-R', 'LaciaMemeFrame/bijou-companion'])
  exists = true
} catch {
  exists = false
}

if (exists) {
  console.log(`[release] Релиз ${tag} уже существует — обновляю заметки и перезаливаю ассеты`)
  let r = run(gh, ['release', 'edit', tag, '-R', 'LaciaMemeFrame/bijou-companion', '--title', title, '--notes-file', notesFile])
  if (r.status !== 0) process.exit(r.status ?? 1)
  r = run(gh, ['release', 'upload', tag, ...assets, '-R', 'LaciaMemeFrame/bijou-companion', '--clobber'])
  if (r.status !== 0) process.exit(r.status ?? 1)
} else {
  console.log(`[release] Создаю релиз ${tag} с ассетами: ${assets.map((a) => a.split(/[\\/]/).pop()).join(', ')}`)
  const r = run(gh, ['release', 'create', tag, ...assets, '-R', 'LaciaMemeFrame/bijou-companion', '--title', title, '--notes-file', notesFile, '--target', 'main'])
  if (r.status !== 0) process.exit(r.status ?? 1)
}

try {
  console.log('[release] Готово:', capture(gh, ['release', 'view', tag, '-R', 'LaciaMemeFrame/bijou-companion', '--json', 'url', '--jq', '.url']))
} catch {
  console.log(`[release] Готово: ${tag}`)
}
