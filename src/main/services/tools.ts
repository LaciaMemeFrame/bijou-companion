import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { app, clipboard, ClipboardItem, desktopCapturer, screen, shell } from 'electron'
import type { ConfirmRequest, Emotion, Settings, ToolActivity } from '@shared/types'
import { expandHome, getDevRoot, runCommand } from '../paths'
import type { ConfirmService } from './confirm'
import type { MemoryService } from './memory'
import type { OpencodeService } from './opencode'
import { normalizeEmotion } from './persona'

export const ANIMATION_ACTIONS = ['wave', 'dance', 'stretch', 'spin', 'poke'] as const
export type AnimationAction = (typeof ANIMATION_ACTIONS)[number]

export function normalizeAnimationAction(value: unknown): AnimationAction | null {
  if (typeof value !== 'string') return null
  const key = value.trim().toLowerCase().replace(/[^a-z]/g, '')
  const aliases: Record<string, AnimationAction> = {
    wave: 'wave',
    wavehand: 'wave',
    dance: 'dance',
    dancing: 'dance',
    stretch: 'stretch',
    spin: 'spin',
    twirl: 'spin',
    rotate: 'spin',
    poke: 'poke'
  }
  return aliases[key] ?? null
}

export interface ToolRuntime {
  settings: Settings
  memory: MemoryService
  confirm: ConfirmService
  opencode: OpencodeService
  notify: (activity: ToolActivity) => void
  onEmotion: (emotion: Emotion) => void
  onAction: (action: AnimationAction) => void
}

export interface ToolResult {
  ok: boolean
  data?: unknown
  error?: string
  denied?: boolean
}

interface OpenAiToolDefinition {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export const TOOL_DEFINITIONS: OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'open_app',
      description:
        'Открыть установленную на Windows программу. Известные алиасы: notepad, calculator, paint, explorer, browser. Для неизвестных программ потребуется подтверждение пользователя.',
      parameters: {
        type: 'object',
        properties: { app: { type: 'string', description: 'Название программы или исполняемого файла, например notepad, calculator, paint, explorer, browser' } },
        required: ['app'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'open_url',
      description: 'Открыть ссылку http/https в браузере по умолчанию.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Полный URL, начиная с http:// или https://' } },
        required: ['url'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'open_folder',
      description: 'Открыть папку в Проводнике Windows. Поддерживает алиасы desktop, documents, downloads, home и пустой путь (домашняя папка). Безопасное действие.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Путь к папке или алиас, например downloads или C:\\Users\\dimas\\Desktop' } },
        required: [],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'take_screenshot',
      description: 'Сделать снимок основного экрана, сохранить PNG в Pictures\\Bijou Screenshots и скопировать картинку в буфер обмена. Безопасное действие.',
      parameters: { type: 'object', properties: {}, additionalProperties: false }
    }
  },
  {
    type: 'function',
    function: {
      name: 'play_animation',
      description: 'Показать анимацию аватара: wave (помахать рукой), dance (станцевать), stretch (потянуться), spin (покрутиться), poke (среагировать на щелчок). Безопасное действие.',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['wave', 'dance', 'stretch', 'spin', 'poke'] } },
        required: ['action'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_directory',
      description: 'Показать содержимое папки на компьютере. Поддерживает алиасы desktop, documents, downloads, home и пустой путь (рабочая папка проекта).',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Путь к папке или алиас' } },
        required: [],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Прочитать текстовый файл (до 250 КБ) с компьютера.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Путь к файлу' } },
        required: ['path'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Создать или перезаписать текстовый файл. Требует подтверждения пользователя.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Путь к файлу' },
          content: { type: 'string', description: 'Полное текстовое содержимое файла' }
        },
        required: ['path', 'content'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_path',
      description: 'Переместить файл или папку в корзину Windows. Требует подтверждения пользователя.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Путь к файлу или папке' } },
        required: ['path'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'run_shell',
      description: 'Выполнить команду PowerShell на компьютере и вернуть stdout/stderr. Требует подтверждения пользователя.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Команда PowerShell' },
          cwd: { type: 'string', description: 'Необязательная рабочая папка' },
          reason: { type: 'string', description: 'Зачем нужна команда — показывается пользователю при подтверждении' }
        },
        required: ['command'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'opencode_task',
      description:
        'Делегировать сложную задачу локальному агенту OpenCode (программирование, работа с файлами и терминалом). Агент выполнит задачу автономно; требуется подтверждение пользователя.',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Подробное описание задачи для агента OpenCode на русском или английском' },
          cwd: { type: 'string', description: 'Необязательная рабочая папка (по умолчанию папка проекта)' }
        },
        required: ['task'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'remember_fact',
      description: 'Сохранить важный факт о пользователе в долговременную память.',
      parameters: {
        type: 'object',
        properties: { fact: { type: 'string', description: 'Краткий факт от третьего лица, например «Пользователя зовут Дмитрий»' } },
        required: ['fact'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_emotion',
      description: 'Показать эмоцию на аватаре: joy, sarcasm, smirk, surprised, sleepy, neutral.',
      parameters: {
        type: 'object',
        properties: { emotion: { type: 'string', enum: ['neutral', 'joy', 'sarcasm', 'smirk', 'surprised', 'sleepy'] } },
        required: ['emotion'],
        additionalProperties: false
      }
    }
  }
]

export const TOOL_NAMES = new Set(TOOL_DEFINITIONS.map((t) => t.function.name))

export function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return {}
    try {
      const parsed = JSON.parse(trimmed) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return {}
}

function resolveUserPath(input: unknown, fallback = ''): string {
  let p = String(input ?? '').trim().replace(/^"|"$/g, '')
  if (!p) p = fallback
  if (!p) return getDevRoot()
  const aliases: Record<string, string> = {
    desktop: join(homedir(), 'Desktop'),
    'рабочий стол': join(homedir(), 'Desktop'),
    documents: join(homedir(), 'Documents'),
    'документы': join(homedir(), 'Documents'),
    downloads: join(homedir(), 'Downloads'),
    'загрузки': join(homedir(), 'Downloads'),
    home: homedir(),
    'домашняя': homedir(),
    workspace: getDevRoot(),
    project: getDevRoot(),
    'проект': getDevRoot()
  }
  const lower = p.toLowerCase()
  if (aliases[lower]) return aliases[lower]
  for (const [alias, target] of Object.entries(aliases)) {
    if (lower.startsWith(alias + '/') || lower.startsWith(alias + '\\')) return join(target, p.slice(alias.length + 1))
  }
  p = expandHome(p)
  if (!isAbsolute(p)) return resolve(getDevRoot(), p)
  return resolve(p)
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, max) + `\n… [обрезано, всего ${text.length} символов]`
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

const SAFE_APPS: Record<string, string> = {
  notepad: 'notepad.exe',
  'блокнот': 'notepad.exe',
  calculator: 'calc.exe',
  calc: 'calc.exe',
  'калькулятор': 'calc.exe',
  paint: 'mspaint.exe',
  'пейнт': 'mspaint.exe',
  'графический редактор': 'mspaint.exe',
  explorer: 'explorer.exe',
  'проводник': 'explorer.exe',
  browser: 'msedge.exe',
  edge: 'msedge.exe',
  'браузер': 'msedge.exe',
  chrome: 'chrome.exe'
}

function isCriticallyDangerous(command: string): boolean {
  return /(^|\s)(format|diskpart|bcdedit|vssadmin|wbadmin)\b|remove-item\s+[a-z]:\\(?:\s|$|\*)|rmdir\s+\/s\s+[a-z]:\\|shutdown\b|restart-computer\b|stop-computer\b|reg\s+delete\s+hklm/i.test(
    command
  )
}

function needsConfirm(name: string): boolean {
  return ['write_file', 'delete_path', 'run_shell', 'opencode_task'].includes(name)
}

async function confirmAction(runtime: ToolRuntime, name: string, args: Record<string, unknown>, build: () => Partial<ConfirmRequest>): Promise<boolean> {
  if (!needsConfirm(name) && runtime.settings.brain.autoApproveSafe) return true
  const extra = build()
  return runtime.confirm.request({
    tool: name,
    title: extra.title || `Подтвердить ${name}`,
    description: extra.description || 'Агент просит разрешение на выполнение действия.',
    args,
    risk: 'confirm',
    danger: extra.danger || 'medium'
  })
}

async function doOpenApp(app: string, runtime: ToolRuntime): Promise<ToolResult> {
  const raw = app.trim()
  if (!raw) return { ok: false, error: 'Не указана программа' }
  const known = SAFE_APPS[raw.toLowerCase()]
  let executable = known || raw
  if (!known) {
    const approved = await confirmAction(runtime, 'open_app', { app: raw }, () => ({
      title: 'Запуск неизвестной программы',
      description: `Агент хочет запустить «${raw}» как программу Windows. Подтвердите, только если доверяете этому имени.`,
      danger: 'medium'
    }))
    if (!approved) return { ok: false, denied: true, error: 'Пользователь отклонил запуск программы.' }
  }
  if (executable === 'msedge.exe') {
    const candidates = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ]
    const found = candidates.find((c) => existsSync(c))
    if (found) executable = found
  }
  if (executable === 'chrome.exe') {
    const candidates = [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
    ]
    const found = candidates.find((c) => existsSync(c))
    if (!found) return { ok: false, error: 'Google Chrome не найден. Используйте browser (Edge).' }
    executable = found
  }
  try {
    const child = spawn('cmd.exe', ['/c', 'start', '', executable], { detached: true, stdio: 'ignore', windowsHide: true })
    child.unref()
    return { ok: true, data: { launched: raw, executable } }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function doListDirectory(pathArg: string): Promise<ToolResult> {
  const dir = resolveUserPath(pathArg, getDevRoot())
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { ok: false, error: `Папка не найдена: ${dir}` }
  const entries = readdirSync(dir, { withFileTypes: true })
    .slice(0, 400)
    .map((entry) => {
      let size = 0
      let modified = 0
      try {
        const st = statSync(join(dir, entry.name))
        size = st.size
        modified = st.mtimeMs
      } catch {
        /* ignore */
      }
      return { name: entry.name, type: entry.isDirectory() ? 'dir' : 'file', size, modified: new Date(modified).toISOString() }
    })
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
  return { ok: true, data: { path: dir, count: entries.length, entries: entries.slice(0, 200) } }
}

async function doReadFile(pathArg: string): Promise<ToolResult> {
  const file = resolveUserPath(pathArg)
  if (!existsSync(file) || !statSync(file).isFile()) return { ok: false, error: `Файл не найден: ${file}` }
  const size = statSync(file).size
  if (size > 250 * 1024) return { ok: false, error: `Файл слишком большой (${Math.round(size / 1024)} КБ), лимит 250 КБ.` }
  const buf = readFileSync(file)
  if (buf.subarray(0, 4096).includes(0)) return { ok: false, error: 'Похоже, это бинарный файл — чтение как текста не поддерживается.' }
  const text = buf.toString('utf8')
  return { ok: true, data: { path: file, size, content: truncate(text, 32_000), truncated: text.length > 32_000 } }
}

export async function executeTool(name: string, rawArgs: Record<string, unknown>, runtime: ToolRuntime): Promise<ToolResult> {
  const args = rawArgs
  runtime.notify({ phase: 'start', tool: name, detail: summarizeArgs(name, args) })
  let result: ToolResult
  try {
    result = await runTool(name, args, runtime)
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  runtime.notify({
    phase: result.denied ? 'denied' : result.ok ? 'done' : 'error',
    tool: name,
    detail: result.ok ? summarizeResult(result.data) : result.error || 'Ошибка',
    ok: result.ok
  })
  return result
}

function summarizeArgs(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'open_app':
      return String(args.app ?? '')
    case 'open_url':
      return String(args.url ?? '')
    case 'list_directory':
    case 'read_file':
    case 'delete_path':
    case 'open_folder':
      return String(args.path ?? '')
    case 'take_screenshot':
      return 'основной экран'
    case 'play_animation':
      return String(args.action ?? '')
    case 'write_file':
      return `${String(args.path ?? '')} (${String(args.content ?? '').length} симв.)`
    case 'run_shell':
      return String(args.command ?? '').slice(0, 160)
    case 'opencode_task':
      return String(args.task ?? '').slice(0, 160)
    case 'remember_fact':
      return String(args.fact ?? '').slice(0, 160)
    case 'set_emotion':
      return String(args.emotion ?? '')
    default:
      return safeJson(args).slice(0, 160)
  }
}

function summarizeResult(data: unknown): string {
  if (data == null) return 'Готово'
  if (typeof data === 'string') return data.slice(0, 160)
  const obj = data as Record<string, unknown>
  if (typeof obj.message === 'string') return obj.message
  if (typeof obj.savedTo === 'string') return `Скриншот сохранён: ${obj.savedTo}`
  if (typeof obj.action === 'string') return `Анимация: ${obj.action}`
  if (typeof obj.opened === 'string') return `Открыто: ${obj.opened}`
  if (typeof obj.launched === 'string') return `Запущено: ${obj.launched}`
  if (Array.isArray(obj.entries)) return `Элементов: ${obj.entries.length}`
  if (typeof obj.text === 'string') return obj.text.slice(0, 160)
  return safeJson(data).slice(0, 160)
}

async function runTool(name: string, args: Record<string, unknown>, runtime: ToolRuntime): Promise<ToolResult> {
  switch (name) {
    case 'open_app':
      return doOpenApp(String(args.app ?? ''), runtime)

    case 'open_url': {
      const raw = String(args.url ?? '').trim()
      let url: URL
      try {
        url = new URL(raw)
      } catch {
        return { ok: false, error: 'Некорректный URL' }
      }
      if (!['http:', 'https:'].includes(url.protocol)) return { ok: false, error: 'Разрешены только http/https ссылки' }
      await shell.openExternal(url.toString())
      return { ok: true, data: { opened: url.toString() } }
    }

    case 'open_folder': {
      const dir = resolveUserPath(String(args.path ?? ''), homedir())
      if (!existsSync(dir) || !statSync(dir).isDirectory()) return { ok: false, error: `Папка не найдена: ${dir}` }
      try {
        const child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore', windowsHide: true })
        child.unref()
        return { ok: true, data: { opened: dir } }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }

    case 'take_screenshot': {
      const primary = screen.getPrimaryDisplay()
      const scale = primary.scaleFactor || 1
      const width = Math.round(primary.size.width * scale)
      const height = Math.round(primary.size.height * scale)
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height }, fetchWindowIcons: false })
      const source = sources.find((s) => String(s.display_id) === String(primary.id)) ?? sources[0]
      if (!source || source.thumbnail.isEmpty()) return { ok: false, error: 'Не удалось получить изображение экрана' }
      const dir = join(app.getPath('pictures'), 'Bijou Screenshots')
      mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
      const file = join(dir, `screenshot-${stamp}.png`)
      const png = source.thumbnail.toPNG()
      writeFileSync(file, png)
      let copied = false
      try {
        const blob = new Blob([new Uint8Array(png)], { type: 'image/png' })
        await clipboard.write([new ClipboardItem({ 'image/png': blob })])
        copied = true
      } catch {
        /* clipboard may be busy — the file is still saved */
      }
      const size = source.thumbnail.getSize()
      return { ok: true, data: { savedTo: file, copiedToClipboard: copied, width: size.width, height: size.height } }
    }

    case 'list_directory':
      return doListDirectory(String(args.path ?? ''))

    case 'read_file':
      return doReadFile(String(args.path ?? ''))

    case 'write_file': {
      const file = resolveUserPath(String(args.path ?? ''))
      const content = String(args.content ?? '')
      if (!content && !args.content) return { ok: false, error: 'Не передано содержимое файла' }
      if (Buffer.byteLength(content, 'utf8') > 2 * 1024 * 1024) return { ok: false, error: 'Содержимое больше 2 МБ' }
      const existing = existsSync(file)
      const approved = await confirmAction(runtime, 'write_file', { path: file, bytes: Buffer.byteLength(content, 'utf8'), preview: content.slice(0, 500) }, () => ({
        title: existing ? 'Перезаписать файл?' : 'Создать файл?',
        description: `${existing ? 'Файл уже существует и будет перезаписан' : 'Будет создан новый файл'}:\n${file}\n\nРазмер: ${Buffer.byteLength(content, 'utf8')} байт.\n\nНачало содержимого:\n${content.slice(0, 500)}${content.length > 500 ? '…' : ''}`,
        danger: 'medium'
      }))
      if (!approved) return { ok: false, denied: true, error: 'Пользователь отклонил запись файла.' }
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content, 'utf8')
      return { ok: true, data: { path: file, bytes: Buffer.byteLength(content, 'utf8'), overwritten: existing } }
    }

    case 'delete_path': {
      const target = resolveUserPath(String(args.path ?? ''))
      const root = parse(target).root
      if (!target || target === root || target === homedir() || target.length < root.length + 3) {
        return { ok: false, error: 'Удаление корня диска или домашней папки запрещено' }
      }
      if (!existsSync(target)) return { ok: false, error: `Путь не найден: ${target}` }
      const isDir = statSync(target).isDirectory()
      const approved = await confirmAction(runtime, 'delete_path', { path: target, type: isDir ? 'directory' : 'file' }, () => ({
        title: 'Переместить в корзину?',
        description: `${isDir ? 'Папка' : 'Файл'} будет перемещён(а) в корзину Windows (можно восстановить):\n${target}`,
        danger: 'high'
      }))
      if (!approved) return { ok: false, denied: true, error: 'Пользователь отклонил удаление.' }
      await shell.trashItem(target)
      return { ok: true, data: { trashed: target, message: 'Перемещено в корзину' } }
    }

    case 'run_shell': {
      const command = String(args.command ?? '').trim()
      if (!command) return { ok: false, error: 'Пустая команда' }
      const cwd = resolveUserPath(String(args.cwd ?? ''), getDevRoot())
      const danger = isCriticallyDangerous(command) ? 'high' : 'medium'
      const approved = await confirmAction(runtime, 'run_shell', { command, cwd, reason: args.reason ?? '' }, () => ({
        title: danger === 'high' ? '⚠ Потенциально разрушительная команда' : 'Выполнить команду PowerShell?',
        description: `Команда:\n${command}\n\nРабочая папка: ${cwd}\n${args.reason ? `\nЗачем: ${String(args.reason)}` : ''}\n\nКоманда будет выполнена с правами вашего пользователя.`,
        danger
      }))
      if (!approved) return { ok: false, denied: true, error: 'Пользователь отклонил выполнение команды.' }
      const res = await runCommand(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
        { cwd: existsSync(cwd) ? cwd : getDevRoot(), timeout: 30_000 }
      )
      return {
        ok: res.code === 0,
        data: {
          exitCode: res.code,
          stdout: truncate(res.stdout.trim(), 12_000),
          stderr: truncate(res.stderr.trim(), 4000),
          cwd
        },
        error: res.code === 0 ? undefined : `Команда завершилась с кодом ${res.code}`
      }
    }

    case 'opencode_task': {
      const task = String(args.task ?? '').trim()
      if (!task) return { ok: false, error: 'Пустая задача для OpenCode' }
      const cwd = resolveUserPath(String(args.cwd ?? ''), getDevRoot())
      const status = await runtime.opencode.status()
      if (!status.available) return { ok: false, error: status.error || 'OpenCode CLI недоступен' }
      const approved = await confirmAction(runtime, 'opencode_task', { task, cwd, cli: status.path }, () => ({
        title: 'Передать задачу агенту OpenCode?',
        description: `Локальный агент OpenCode (${status.version || 'CLI'}) получит автономный доступ к файлам и терминалу в папке:\n${cwd}\n\nЗадача:\n${task}\n\nАгент сможет выполнять команды без дополнительных вопросов. Подтвердите, только если доверяете формулировке задачи.`,
        danger: 'high'
      }))
      if (!approved) return { ok: false, denied: true, error: 'Пользователь отклонил задачу OpenCode.' }
      const result = await runtime.opencode.run(task, {
        cwd,
        autoApprove: true,
        title: 'Bijou PC task',
        timeoutMs: 10 * 60 * 1000
      })
      if (!result.ok && !result.text) return { ok: false, error: result.error || 'OpenCode не смог выполнить задачу' }
      return {
        ok: true,
        data: {
          result: truncate(result.text, 12_000),
          sessionId: result.sessionId,
          durationMs: result.durationMs,
          cost: result.cost,
          warning: result.error || undefined
        }
      }
    }

    case 'remember_fact': {
      const fact = runtime.memory.addFact(String(args.fact ?? ''), 'tool')
      if (!fact) return { ok: false, error: 'Факт слишком короткий' }
      return { ok: true, data: { remembered: fact.text, id: fact.id } }
    }

    case 'set_emotion': {
      const emotion = normalizeEmotion(args.emotion)
      runtime.onEmotion(emotion)
      return { ok: true, data: { emotion } }
    }

    case 'play_animation': {
      const action = normalizeAnimationAction(args.action)
      if (!action) return { ok: false, error: `Неизвестная анимация: ${String(args.action ?? '')}. Доступны: ${ANIMATION_ACTIONS.join(', ')}` }
      runtime.onAction(action)
      return { ok: true, data: { action } }
    }

    default:
      return { ok: false, error: `Неизвестный инструмент: ${basename(String(name))}` }
  }
}
