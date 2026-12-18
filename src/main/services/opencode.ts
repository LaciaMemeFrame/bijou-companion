import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { OpencodeStatus, Settings } from '@shared/types'
import { getDevRoot, getOpencodeDefaultPath, runCommand } from '../paths'

export interface OpencodeRunOptions {
  cwd?: string
  title?: string
  model?: string
  autoApprove?: boolean
  timeoutMs?: number
  onText?: (text: string) => void
}

export interface OpencodeRunResult {
  ok: boolean
  text: string
  sessionId: string | null
  error: string | null
  durationMs: number
  cost: number | null
}

/**
 * Thin bridge to the locally installed OpenCode CLI (`opencode-cli.exe run --format json`).
 * Used both as a "brain" provider and as the `opencode_task` computer-control tool.
 */
export class OpencodeService {
  statusCache: OpencodeStatus | null = null

  constructor(
    private readonly getSettings: () => Settings,
    private readonly log: (line: string) => void = (line) => console.log('[opencode]', line)
  ) {}

  resolvePath(): string | null {
    const configured = this.getSettings().brain.opencodePath.trim().replace(/^"|"$/g, '')
    if (configured) return existsSync(configured) ? configured : null
    return getOpencodeDefaultPath()
  }

  async status(): Promise<OpencodeStatus> {
    const path = this.resolvePath()
    if (!path) {
      return { available: false, path: null, version: null, error: 'OpenCode CLI не найден. Укажите путь к opencode-cli.exe в настройках.' }
    }
    const res = await runCommand(path, ['--version'], { timeout: 15_000 })
    const out = (res.stdout || res.stderr).trim().split(/\r?\n/)[0] || null
    if (!res.ok) {
      return { available: false, path, version: out, error: res.error || `Код выхода ${res.code}` }
    }
    return { available: true, path, version: out, error: null }
  }

  run(prompt: string, opts: OpencodeRunOptions = {}): Promise<OpencodeRunResult> {
    const path = this.resolvePath()
    const started = Date.now()
    if (!path) {
      return Promise.resolve({
        ok: false,
        text: '',
        sessionId: null,
        error: 'OpenCode CLI не найден',
        durationMs: 0,
        cost: null
      })
    }
    const args = ['run', '--format', 'json']
    if (opts.title) args.push('--title', opts.title)
    if (opts.model && opts.model.trim()) args.push('--model', opts.model.trim())
    if (opts.autoApprove) args.push('--auto')
    args.push(prompt.startsWith('-') ? ' ' + prompt : prompt)
    const timeoutMs = opts.timeoutMs ?? 5 * 60 * 1000

    return new Promise<OpencodeRunResult>((resolve) => {
      this.log(`run: ${prompt.slice(0, 120).replace(/\s+/g, ' ')} (auto=${Boolean(opts.autoApprove)})`)
      let child
      try {
        child = spawn(path, args, {
          cwd: opts.cwd || getDevRoot(),
          env: { ...process.env, NO_COLOR: '1' },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        })
      } catch (error) {
        resolve({ ok: false, text: '', sessionId: null, error: error instanceof Error ? error.message : String(error), durationMs: Date.now() - started, cost: null })
        return
      }
      let text = ''
      let sessionId: string | null = null
      let cost: number | null = null
      let stderr = ''
      let stdoutRaw = ''
      let buffer = ''
      let timedOut = false
      let finished = false

      const timer = setTimeout(() => {
        timedOut = true
        try {
          child.kill()
        } catch {
          /* ignore */
        }
      }, timeoutMs)

      const handleLine = (line: string): void => {
        const trimmed = line.trim()
        if (!trimmed) return
        if (!trimmed.startsWith('{')) {
          stdoutRaw += trimmed + '\n'
          return
        }
        try {
          const event = JSON.parse(trimmed) as {
            type?: string
            sessionID?: string
            part?: { type?: string; text?: string; cost?: number }
          }
          if (event.sessionID) sessionId = event.sessionID
          if (event.type === 'text' && event.part?.type === 'text' && typeof event.part.text === 'string') {
            text += event.part.text
            opts.onText?.(event.part.text)
          }
          if (event.type === 'step_finish' && typeof event.part?.cost === 'number') cost = event.part.cost
        } catch {
          stdoutRaw += trimmed + '\n'
        }
      }

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        buffer += chunk
        let idx: number
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 1)
          handleLine(line)
        }
      })
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => {
        stderr += chunk
        if (stderr.length > 12_000) stderr = stderr.slice(-12_000)
      })
      child.on('error', (error) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        resolve({ ok: false, text, sessionId, error: error.message, durationMs: Date.now() - started, cost })
      })
      child.on('close', (code) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (buffer.trim()) handleLine(buffer)
        if (!text.trim() && stdoutRaw.trim() && !stdoutRaw.trim().startsWith('{')) text = stdoutRaw.trim()
        const cleanStderr = stderr
          // eslint-disable-next-line no-control-regex
          .replace(/\u001b\[[0-9;]*m/g, '')
          .trim()
        let error: string | null = null
        if (timedOut) error = `OpenCode не завершил задачу за ${Math.round(timeoutMs / 1000)} с и был остановлен`
        else if (code !== 0 && !text.trim()) error = cleanStderr.slice(-1200) || `OpenCode завершился с кодом ${code}`
        else if (!text.trim() && code !== 0) error = cleanStderr.slice(-1200) || `OpenCode завершился с кодом ${code}`
        resolve({
          ok: !timedOut && (code === 0 || Boolean(text.trim())),
          text: text.trim(),
          sessionId,
          error,
          durationMs: Date.now() - started,
          cost
        })
      })
    })
  }
}
