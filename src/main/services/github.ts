import { existsSync, statSync } from 'node:fs'
import type { GithubStatus, Settings } from '@shared/types'
import type { SyncResult } from '@shared/api'
import { expandHome, getDevRoot, getGhPath, runCommand } from '../paths'

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*m/g

const FORBIDDEN_STAGED = [
  /(^|\/)(node_modules|\.venv|venv|release|out|dist)\//i,
  /(^|\/)\.env($|\.)/i,
  /\.(glb|gltf|fbx|vrm|zip|7z|rar|gguf|safetensors|ckpt|onnx|bin|pt|pth)$/i,
  /(^|\/)(settings|memory)\.json$/i,
  /(^|\/)secrets?\//i
]

export class GithubService {
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly getSettings: () => Settings,
    private readonly log: (line: string) => void = (line) => console.log('[github]', line),
    private readonly onAutoSync?: (result: SyncResult) => void
  ) {}

  repoDir(): string {
    const configured = this.getSettings().github.repoDir.trim()
    return configured ? expandHome(configured) : getDevRoot()
  }

  private async ghStatus(): Promise<{ available: boolean; version: string | null; authenticated: boolean; account: string | null }> {
    const gh = getGhPath() as string
    const ver = await runCommand(gh, ['--version'], { timeout: 10_000 })
    if (!ver.ok && !ver.stdout) return { available: false, version: null, authenticated: false, account: null }
    const version = (ver.stdout.split(/\r?\n/)[0] || '').trim() || null
    const auth = await runCommand(gh, ['auth', 'status'], { timeout: 15_000 })
    const text = (auth.stdout + '\n' + auth.stderr).replace(ANSI_RE, '')
    const m = text.match(/Logged in to github\.com account ([^\s]+)/i) || text.match(/account ([^\s]+)/i)
    return { available: Boolean(version), version, authenticated: auth.ok, account: m ? m[1] : null }
  }

  async status(): Promise<GithubStatus> {
    const settings = this.getSettings()
    const repoDir = this.repoDir()
    const base: GithubStatus = {
      ghAvailable: false,
      ghVersion: null,
      authenticated: false,
      account: null,
      repoDir,
      branch: null,
      remote: null,
      lastCommit: null,
      dirty: 0,
      ahead: 0,
      error: null
    }
    try {
      const gh = await this.ghStatus()
      base.ghAvailable = gh.available
      base.ghVersion = gh.version
      base.authenticated = gh.authenticated
      base.account = gh.account
      if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
        base.error = `Папка репозитория не найдена: ${repoDir}`
        return base
      }
      const inside = await runCommand('git', ['-C', repoDir, 'rev-parse', '--is-inside-work-tree'], { timeout: 10_000 })
      if (!inside.ok) {
        base.error = 'Папка не является git-репозиторием'
        return base
      }
      const [branch, remote, last, st, ahead] = await Promise.all([
        runCommand('git', ['-C', repoDir, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 10_000 }),
        runCommand('git', ['-C', repoDir, 'remote', 'get-url', settings.github.remote || 'origin'], { timeout: 10_000 }),
        runCommand('git', ['-C', repoDir, 'log', '-1', '--pretty=%h %s'], { timeout: 10_000 }),
        runCommand('git', ['-C', repoDir, 'status', '--porcelain'], { timeout: 10_000 }),
        runCommand('git', ['-C', repoDir, 'rev-list', '--count', '@{u}..HEAD'], { timeout: 10_000 })
      ])
      base.branch = branch.ok ? branch.stdout.trim() : null
      base.remote = remote.ok ? remote.stdout.trim() : null
      base.lastCommit = last.ok ? last.stdout.trim() : null
      base.dirty = st.ok ? st.stdout.split(/\r?\n/).filter((l) => l.trim()).length : 0
      base.ahead = ahead.ok ? Number(ahead.stdout.trim()) || 0 : 0
    } catch (error) {
      base.error = error instanceof Error ? error.message : String(error)
    }
    return base
  }

  async sync(message?: string): Promise<SyncResult> {
    const settings = this.getSettings()
    const repoDir = this.repoDir()
    try {
      if (!existsSync(repoDir)) return { ok: false, detail: `Папка репозитория не найдена: ${repoDir}` }
      const inside = await runCommand('git', ['-C', repoDir, 'rev-parse', '--is-inside-work-tree'], { timeout: 10_000 })
      if (!inside.ok) return { ok: false, detail: 'Папка не является git-репозиторием' }

      const add = await runCommand('git', ['-C', repoDir, 'add', '-A'], { timeout: 30_000 })
      if (!add.ok) return { ok: false, detail: `git add: ${(add.stderr || add.stdout).trim()}` }

      const staged = await runCommand('git', ['-C', repoDir, 'diff', '--cached', '--name-only'], { timeout: 15_000 })
      const files = staged.stdout.split(/\r?\n/).map((f) => f.trim()).filter(Boolean)
      if (!files.length) {
        this.log('nothing to commit')
        return { ok: true, committed: false, pushed: false, detail: 'Нет изменений для коммита — репозиторий уже актуален.' }
      }
      const bad = files.filter((f) => FORBIDDEN_STAGED.some((re) => re.test(f)))
      if (bad.length) {
        await runCommand('git', ['-C', repoDir, 'reset'], { timeout: 15_000 })
        return {
          ok: false,
          detail: `Защита от утечки: в индекс попали запрещённые файлы (${bad.slice(0, 5).join(', ')}). Коммит отменён.`
        }
      }

      const prefix = settings.github.commitPrefix.trim() || 'chore(autosync)'
      const commitMessage = message?.trim() || `${prefix}: ${new Date().toLocaleString('ru-RU')}`
      const commit = await runCommand('git', ['-C', repoDir, 'commit', '-m', commitMessage], { timeout: 30_000 })
      if (!commit.ok) {
        return { ok: false, detail: `git commit: ${(commit.stderr || commit.stdout).trim().slice(0, 800)}` }
      }
      const branch = settings.github.branch.trim() || 'main'
      const remote = settings.github.remote.trim() || 'origin'
      const push = await runCommand('git', ['-C', repoDir, 'push', '-u', remote, branch], { timeout: 120_000 })
      if (!push.ok) {
        return {
          ok: false,
          committed: true,
          pushed: false,
          detail: `Коммит создан, но push не удался: ${(push.stderr || push.stdout).trim().slice(0, 800)}`
        }
      }
      this.log(`pushed ${branch} -> ${remote}`)
      return { ok: true, committed: true, pushed: true, detail: `Закоммичено файлов: ${files.length} → ${remote}/${branch}` }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }

  refreshAutoSync(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    const settings = this.getSettings()
    if (!settings.github.autoSync) return
    const ms = Math.max(5, settings.github.intervalMinutes) * 60_000
    this.timer = setInterval(() => {
      void this.sync().then((result) => {
        this.log(`auto-sync: ${result.ok ? 'ok' : 'failed'} — ${result.detail}`)
        this.onAutoSync?.(result)
      })
    }, ms)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
