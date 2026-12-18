import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'

export const MODEL_EXTENSIONS = ['.glb', '.gltf', '.fbx', '.vrm'] as const
export type ModelExtension = (typeof MODEL_EXTENSIONS)[number]

export interface RunResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  error?: string
}

/** Root that contains assets/ and voice/ (dev: repo root, packaged: resources dir). */
export function getAppRoot(): string {
  return app.isPackaged ? process.resourcesPath : app.getAppPath()
}

/** Root of the source/dev repo. Used for GitHub sync and OpenCode workspace. */
export function getDevRoot(): string {
  return app.isPackaged ? join(homedir(), 'Documents', 'BijouCompanion') : app.getAppPath()
}

export function getModelSearchDirs(): string[] {
  const dirs = [join(getAppRoot(), 'assets', 'model'), join(app.getPath('userData'), 'assets', 'model')]
  if (app.isPackaged) dirs.push(join(getDevRoot(), 'assets', 'model'))
  return [...new Set(dirs)]
}

function isModelFile(file: string): boolean {
  const ext = extname(file).toLowerCase()
  return (MODEL_EXTENSIONS as readonly string[]).includes(ext)
}

function walkModels(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > 6) return out
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.startsWith('.') || entry === 'node_modules' || entry === 'textures') continue
    const full = join(dir, entry)
    let st
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) walkModels(full, depth + 1, out)
    else if (st.isFile() && st.size > 1024 && isModelFile(full)) out.push(full)
  }
  return out
}

function modelPriority(file: string): number {
  const name = basename(file).toLowerCase()
  const ext = extname(file).toLowerCase()
  let score = 0
  if (name.includes('koseki') || name.includes('bijou') || name.includes('sleepsuit')) score += 100
  if (ext === '.glb') score += 30
  else if (ext === '.gltf') score += 20
  else if (ext === '.vrm') score += 15
  else if (ext === '.fbx') score += 5
  if (name.includes('source')) score += 2
  return score
}

/** Returns the absolute path of the model to use, or null when nothing was found. */
export function resolveModelPath(configuredPath: string): string | null {
  const trimmed = (configuredPath || '').trim().replace(/^"|"$/g, '')
  if (trimmed) {
    const candidates = isAbsolute(trimmed)
      ? [trimmed]
      : [resolve(getAppRoot(), trimmed), resolve(getDevRoot(), trimmed), resolve(app.getPath('userData'), trimmed)]
    for (const c of candidates) {
      try {
        if (existsSync(c) && statSync(c).isFile()) return c
      } catch {
        /* ignore */
      }
    }
    return null
  }
  const found: string[] = []
  for (const dir of getModelSearchDirs()) walkModels(dir, 0, found)
  if (!found.length) return null
  found.sort((a, b) => modelPriority(b) - modelPriority(a) || a.localeCompare(b))
  return found[0]
}

export function resolvePythonPath(configured: string): string {
  const trimmed = (configured || '').trim().replace(/^"|"$/g, '')
  if (trimmed) {
    if (isAbsolute(trimmed) ? existsSync(trimmed) : true) return trimmed
  }
  const venv = join(getAppRoot(), '.venv', 'Scripts', 'python.exe')
  if (existsSync(venv)) return venv
  const devVenv = join(getDevRoot(), '.venv', 'Scripts', 'python.exe')
  if (existsSync(devVenv)) return devVenv
  return 'python'
}

export function getVoiceScriptPath(): string {
  return join(getAppRoot(), 'voice', 'server.py')
}

export function getGhPath(): string | null {
  const candidates = [
    'C:\\Program Files\\GitHub CLI\\gh.exe',
    'C:\\Program Files (x86)\\GitHub CLI\\gh.exe',
    join(process.env.LOCALAPPDATA || '', 'Programs', 'GitHub CLI', 'gh.exe'),
    join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'gh.exe')
  ]
  for (const c of candidates) {
    try {
      if (c && existsSync(c)) return c
    } catch {
      /* ignore */
    }
  }
  return 'gh'
}

export function getOpencodeDefaultPath(): string | null {
  const envPath = process.env.BIJOU_OPENCODE_PATH
  if (envPath && existsSync(envPath)) return envPath
  const candidates = [
    join(process.env.LOCALAPPDATA || '', 'Programs', 'ai.opencode.desktop', 'opencode-cli.exe'),
    join(process.env.LOCALAPPDATA || '', 'Programs', 'opencode', 'opencode.exe'),
    join(homedir(), '.opencode', 'bin', 'opencode.exe')
  ]
  for (const c of candidates) {
    try {
      if (c && existsSync(c)) return c
    } catch {
      /* ignore */
    }
  }
  return null
}

export function runCommand(
  file: string,
  args: string[],
  options: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv; input?: string } = {}
): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    const child = execFile(
      file,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeout ?? 20000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, ...options.env },
        encoding: 'utf8'
      },
      (error, stdout, stderr) => {
        const numericCode = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : null
        resolvePromise({
          ok: !error,
          code: error ? numericCode ?? 1 : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          error: error ? error.message : undefined
        })
      }
    )
    if (options.input != null) {
      child.stdin?.end(options.input)
    }
  })
}

export function expandHome(input: string): string {
  if (!input) return input
  if (input === '~') return homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return join(homedir(), input.slice(2))
  return input
}
