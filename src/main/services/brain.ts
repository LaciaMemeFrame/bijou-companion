import { randomUUID } from 'node:crypto'
import type { BrainProvider, BrainSettings, Settings, TestResult } from '@shared/types'
import { PROVIDER_PRESETS } from '@shared/defaults'
import { getDevRoot } from '../paths'
import type { OpencodeService } from './opencode'
import { TOOL_DEFINITIONS, TOOL_NAMES, executeTool, parseToolArgs, type ToolRuntime, type ToolResult } from './tools'

export interface BrainHistoryItem {
  role: 'user' | 'assistant'
  content: string
}

export interface BrainCompletionRequest {
  systemPrompt: string
  history: BrainHistoryItem[]
  userText: string
  allowTools: boolean
  onDelta: (delta: string) => void
  runtime: ToolRuntime
}

export interface BrainCompletionResult {
  text: string
  provider: BrainProvider
  toolRounds: number
}

interface ApiToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

type ApiMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ApiToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

interface StreamedToolCall {
  index: number
  id: string
  name: string
  arguments: string
}

interface PlannedToolCall {
  name: string
  arguments: Record<string, unknown>
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Tools still available when the user delegates all modifying actions to the OpenCode agent. */
const OPENCODE_ONLY_TOOLS = new Set([
  'opencode_task',
  'remember_fact',
  'set_emotion',
  'list_directory',
  'read_file',
  'open_url',
  'open_app',
  'open_folder',
  'take_screenshot',
  'play_animation'
])

/**
 * Cheap pre-filter: only messages that look like a PC action go through the OpenCode PC planner
 * (an extra CLI call). Normal chatter goes straight to the persona response.
 */
const PC_ACTION_HINT_RE =
  /(откр(ой|ыть|ой-ка)|закр(ой|ыть)|запуст(и|ить)|включ(и|ить)|выключ(и|ить)|созда(й|ть)|запиш(и|и)|прочита(й|ть)|покаж(и|и)|найд(и|и)|удал(и|ить)|перемест(и|ить)|переимену(й|ть)|скопиру(й|ть)|выполн(и|ить)|нажм(и|и)|набер(и|и)|скриншот|скрин|снимок|проводник|папк|файл|диск|каталог|ссылк|сайт|браузер|программ|приложен|команд|терминал|powershell|редактор|реестр|настройк|компьютер|рабоч\w* стол|калькулятор|блокнот|notepad|explorer|excel|word|steam|discord|telegram|телеграм|youtube|ютуб|станц|потанц|помаши|помаха|махни|потянись|потянуться|покружись|кружись|поклонись|обними|\bopen\b|\blaunch\b|\bscreenshot\b|\bfolder\b|\bfile\b|\bdesktop\b|\bterminal\b|\bdance\b|\bwave\b|\bstretch\b|\bspin\b)/i

const DEMO_DEFAULT = [
  '[emotion:smirk] Я бы ответила что-то умное, но у меня в демо-режиме вместо мозгов — блестящий кристалл. Подключи API-ключ в настройках, и я развернусь на полную!',
  '[emotion:sarcasm] Серьёзно? Ты спрашиваешь это у демо-версии? Даже мой кристалл на груди сейчас закатил глаза. Настрой провайдера в разделе «Мозг», и поболтаем по-настоящему.',
  '[emotion:joy] Ой, мне нравится твой энтузиазм! Только вот мозги у меня пока демонстрационные. Загляни в настройки «Мозг», и я стану чуточку умнее.',
  '[emotion:sleepy] М-м-м… Я уснула на середине твоего вопроса, прости. Разбуди меня настоящим API-ключом в настройках, а?'
]

const DEMO_JOKES = [
  '[emotion:smirk] Почему программисты путают Хэллоуин и Рождество? Потому что OCT 31 = DEC 25. Да-да, я тоже сейчас мысленно закатила глаза.',
  '[emotion:joy] Мой любимый вид спорта — синхронное плавание в тазике с печеньками. Серьёзный соперник, между прочим.',
  '[emotion:sarcasm] Шутка про сон: я бы рассказала её целиком, но уснула на punchline. Считай это интерактивным театром.'
]

export function buildDemoReply(userText: string, settings: Settings): string {
  const text = userText.trim()
  const lower = text.toLowerCase()
  const name = settings.brain.personaName || 'Биджу'
  const nameMatch = text.match(/меня зовут\s+([A-Za-zА-Яа-яЁё-]{2,30})/i)
  if (nameMatch) {
    const userName = nameMatch[1]
    return `[emotion:joy] О, приятно познакомиться, ${userName}! Я ${name}, сонная гемм-фейка и по совместительству твоя личная вредность. Запомнила, не отвертишься! [remember: Пользователя зовут ${userName}]`
  }
  if (/^(привет|здравствуй|хай|ку|прив|доброе утро|добрый день|добрый вечер)/i.test(lower)) {
    return `[emotion:joy] О, привет-привет! Я уж думала, ты забыл про свою сонную фейку. Ну, рассказывай, что будем покорять сегодня?`
  }
  if (/(как дела|как ты|как настроение|чем занимаешься)/i.test(lower)) {
    return `[emotion:smirk] Как у гемм-фейки, которую разбудили до обеда: слегка помятая, но полная решимости. А у тебя как?`
  }
  if (/(что умеешь|твои возможности|помощь|help|что можешь)/i.test(lower)) {
    return `[emotion:joy] Могу болтать голосом, кривляться на рабочем столе, шутить, запоминать всякое и даже управлять твоим компьютером — с твоего подтверждения, конечно. Ещё умею отвечать зрителям в Twitch. Нажми на «Мозг» и подключи модель, чтобы я перестала притворяться.`
  }
  if (/(шутк|анекдот|рассмеши|пошути)/i.test(lower)) {
    return DEMO_JOKES[Math.floor(Math.random() * DEMO_JOKES.length)]
  }
  if (/(спасибо|благодар|спс)/i.test(lower)) {
    return `[emotion:joy] Да не за что! Хотя могла бы сказать это и с большим восхищением. Шучу, мне приятно.`
  }
  if (/(пока|до свидания|до встречи|ухожу|спокойной ночи)/i.test(lower)) {
    return `[emotion:sleepy] Далеко не уходи… то есть, давай, иди. Я тут вздремну чуть-чуть. Если что, я рядом, на рабочем столе.`
  }
  if (/(сон|спать|устал|выспал|не выспал)/i.test(lower)) {
    return `[emotion:sleepy] Сон — это святое. Я вот считаю, что идеальный рабочий график — с 14:00 до «когда уже надоест». Ты тоже приляг, если совсем вымотался.`
  }
  if (/(opencode|программ|код|баг|github|гитхаб)/i.test(lower)) {
    return `[emotion:smirk] Код, баги, GitHub… Обожаю запах горящих дедлайнов. Подключи настоящую модель в настройках, и я смогу поручать задачки OpenCode-агенту.`
  }
  if (/(люблю|скучал|ты классная|ты крутая|ты лучшая)/i.test(lower)) {
    return `[emotion:smirk] Ого, комплименты! Продолжай, мне нравится, куда это ведёт. Ты тоже ничего, я проверяла.`
  }
  if (/(глупая|дура|тупая|бесишь|ненавижу)/i.test(lower)) {
    return `[emotion:sarcasm] Ох, как мило. Я прямо растаяла. Нет, подожди, это просто кристалл перегрелся от твоего обаяния.`
  }
  if (text.endsWith('?')) {
    return `[emotion:surprised] Ой, вопрос! А у меня в демо-режиме только кристалл и вредность. Добавь API-ключ в разделе «Мозг», и я отвечу как следует.`
  }
  return DEMO_DEFAULT[Math.floor(Math.random() * DEMO_DEFAULT.length)]
}

export class BrainService {
  constructor(
    private readonly getSettings: () => Settings,
    private readonly opencode: OpencodeService,
    private readonly log: (line: string) => void = (line) => console.log('[brain]', line)
  ) {}

  private endpoint(baseUrl: string, path: string): string {
    const base = baseUrl.trim().replace(/\/+$/, '')
    if (!base) return ''
    if (base.endsWith('/chat/completions') && path === '/chat/completions') return base
    return `${base}${path}`
  }

  private headers(brain: BrainSettings): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (brain.apiKey.trim()) headers.Authorization = `Bearer ${brain.apiKey.trim()}`
    if (brain.provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/LaciaMemeFrame/bijou-companion'
      headers['X-Title'] = 'Bijou Companion'
    }
    return headers
  }

  private friendlyHttpError(status: number, body: string, brain: BrainSettings): string {
    const snippet = body.replace(/\s+/g, ' ').slice(0, 500)
    let hint = ''
    if (status === 401 || status === 403) hint = ' Похоже, проблема с API-ключом.'
    else if (status === 404) hint = ' Проверьте base URL и название модели.'
    else if (status === 429) hint = ' Слишком много запросов или закончилась квота.'
    else if (status >= 500) hint = ' Провайдер временно недоступен.'
    return `LLM API ${status} (${brain.provider}/${brain.model || '?'}):${hint} ${snippet}`
  }

  private buildMessages(req: BrainCompletionRequest): ApiMessage[] {
    const messages: ApiMessage[] = [{ role: 'system', content: req.systemPrompt }]
    for (const item of req.history) messages.push({ role: item.role, content: item.content })
    messages.push({ role: 'user', content: req.userText })
    return messages
  }

  private async streamChatCompletion(
    brain: BrainSettings,
    messages: ApiMessage[],
    tools: typeof TOOL_DEFINITIONS | null,
    onDelta: (delta: string) => void
  ): Promise<{ content: string; toolCalls: ApiToolCall[]; finishReason: string | null }> {
    const url = this.endpoint(brain.baseUrl, '/chat/completions') || 'http://127.0.0.1:11434/v1/chat/completions'
    const preset = PROVIDER_PRESETS[brain.provider]
    const body: Record<string, unknown> = {
      model: brain.model.trim(),
      messages,
      temperature: brain.temperature,
      max_tokens: brain.maxTokens,
      stream: true
    }
    if (!body.model) throw new Error('Не выбрана модель. Откройте настройки «Мозг» и укажите модель.')
    if (tools && tools.length && preset.supportsTools) {
      body.tools = tools
      body.tool_choice = 'auto'
    }
    this.log(`POST ${url} model=${String(body.model)} tools=${Boolean(body.tools)} messages=${messages.length}`)
    let res: Response
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: this.headers(brain),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000)
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      throw new Error(`Не удалось подключиться к ${url}: ${msg}`)
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(this.friendlyHttpError(res.status, text, brain))
    }

    const contentType = res.headers.get('content-type') || ''
    const accent = { content: '', toolCalls: [] as ApiToolCall[], finishReason: null as string | null }

    if (!contentType.includes('text/event-stream') || !res.body) {
      const json = (await res.json()) as {
        choices?: { message?: { content?: string | null; tool_calls?: ApiToolCall[] }; finish_reason?: string }[]
      }
      const choice = json.choices?.[0]
      const content = choice?.message?.content ?? ''
      if (content) {
        accent.content = content
        onDelta(content)
      }
      accent.toolCalls = choice?.message?.tool_calls ?? []
      accent.finishReason = choice?.finish_reason ?? null
      return accent
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    const toolMap = new Map<number, StreamedToolCall>()
    const processLine = (rawLine: string): void => {
      const line = rawLine.trim()
      if (!line || line.startsWith(':') || !line.startsWith('data:')) return
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') return
      let json: {
        choices?: {
          delta?: {
            content?: string | null
            tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[]
          }
          message?: { content?: string | null; tool_calls?: ApiToolCall[] }
          finish_reason?: string | null
        }[]
      }
      try {
        json = JSON.parse(data) as typeof json
      } catch {
        return
      }
      const choice = json.choices?.[0]
      if (!choice) return
      if (choice.finish_reason) accent.finishReason = choice.finish_reason
      const delta = choice.delta
      const chunkText = delta?.content ?? (choice.message?.content || '')
      if (chunkText) {
        accent.content += chunkText
        onDelta(chunkText)
      }
      const calls = (delta?.tool_calls ?? choice.message?.tool_calls ?? []) as {
        index?: number
        id?: string
        function?: { name?: string; arguments?: string }
      }[]
      for (const tc of calls) {
        const index = tc.index ?? 0
        const existing = toolMap.get(index) ?? { index, id: '', name: '', arguments: '' }
        if ('id' in tc && tc.id) existing.id = tc.id
        const fn = tc.function
        if (fn) {
          if (fn.name && !existing.name) existing.name = fn.name
          if (fn.arguments) existing.arguments += fn.arguments
        }
        toolMap.set(index, existing)
      }
    }

    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 1)
        processLine(line)
      }
    }
    if (buffer.trim()) processLine(buffer)
    accent.toolCalls = [...toolMap.values()]
      .sort((a, b) => a.index - b.index)
      .filter((c) => c.name)
      .map((c) => ({
        id: c.id || `call_${randomUUID()}`,
        type: 'function' as const,
        function: { name: c.name, arguments: c.arguments || '{}' }
      }))
    return accent
  }

  /** Extracts a JSON tool plan from an OpenCode planner reply (tolerates code fences and stray text). */
  private parsePlannedCalls(text: string): PlannedToolCall[] {
    if (!text) return []
    let body = text.trim()
    const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i)
    if (fence) body = fence[1].trim()
    let parsed: unknown = null
    try {
      parsed = JSON.parse(body)
    } catch {
      const start = body.indexOf('{')
      const end = body.lastIndexOf('}')
      if (start >= 0 && end > start) {
        try {
          parsed = JSON.parse(body.slice(start, end + 1))
        } catch {
          parsed = null
        }
      }
    }
    if (!parsed || typeof parsed !== 'object') return []
    const obj = parsed as Record<string, unknown>
    const rawCalls: unknown[] = Array.isArray(obj.tool_calls)
      ? obj.tool_calls
      : Array.isArray(obj.calls)
        ? obj.calls
        : typeof obj.name === 'string'
          ? [obj]
          : []
    const calls: PlannedToolCall[] = []
    for (const raw of rawCalls.slice(0, 5)) {
      if (!raw || typeof raw !== 'object') continue
      const c = raw as Record<string, unknown>
      const name = String(c.name ?? c.tool ?? '').trim()
      let args: unknown = c.arguments ?? c.args ?? c.parameters ?? {}
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args)
        } catch {
          args = {}
        }
      }
      if (!name || !args || typeof args !== 'object' || Array.isArray(args)) continue
      calls.push({ name, arguments: args as Record<string, unknown> })
    }
    return calls
  }

  /**
   * OpenCode as a brain does not accept OpenAI-style `tools` arrays, so for PC requests we ask the CLI
   * for a strict JSON plan, execute the planned Bijou tools (with the usual confirmation gate), and
   * only then ask OpenCode to comment on the results in character.
   */
  private async planOpencodeTools(req: BrainCompletionRequest, tools: typeof TOOL_DEFINITIONS, settings: Settings): Promise<PlannedToolCall[]> {
    const userText = req.userText.trim()
    if (!PC_ACTION_HINT_RE.test(userText)) return []
    const toolLines = tools
      .map((t) => `- ${t.function.name}: ${t.function.description}\n  parameters: ${JSON.stringify(t.function.parameters)}`)
      .join('\n')
    const recent = req.history
      .slice(-4)
      .map((h) => `${h.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${h.content.replace(/\s+/g, ' ').slice(0, 300)}`)
      .join('\n')
    const prompt = `Ты — планировщик действий ПК для 3D-компаньона Биджу. Проанализируй последнее сообщение пользователя и реши, какие действия на компьютере нужно выполнить.
Верни ТОЛЬКО JSON-объект без markdown, без пояснений и без вызова собственных инструментов:
{"tool_calls":[{"name":"имя_инструмента","arguments":{...}}]}
Если пользователь просто болтает, задаёт вопрос или просит то, что не требует действий на ПК — верни {"tool_calls":[]}.
НЕ вызывай bash, read, write, edit, glob, grep и другие свои инструменты — ты только составляешь план для инструментов Биджу.

Доступные инструменты:
${toolLines}

Правила:
- «открой проводник» / «открой папку» → open_app {"app":"explorer"} или open_folder {"path":"..."}; алиасы путей: desktop, documents, downloads, home.
- «открой сайт/ютуб/ссылку» → open_url {"url":"https://..."} (добавь https://, если схемы нет).
- «сделай скриншот» → take_screenshot {}.
- «станцуй / потанцуй» → play_animation {"action":"dance"}; «помаши рукой / помаши» → play_animation {"action":"wave"}; «потянись» → play_animation {"action":"stretch"}; «покружись / крутанись» → play_animation {"action":"spin"}.
- «какие файлы в папке X» → list_directory {"path":"..."}.
- «прочитай файл» → read_file; «создай/запиши файл» → write_file; «удали» → delete_path (в корзину).
- «выполни команду» → run_shell {"command":"...","reason":"..."}.
- Сложная многошаговая задача (написать код, разобрать проект, несколько действий подряд) → opencode_task {"task":"подробное описание задачи"}.
- Не более 4 инструментов. Если не хватает данных (например, непонятно, какую папку открыть) — верни пустой список.
- Пути Windows указывай как C:\\\\... или алиасы.

Недавние сообщения:
${recent || '(нет)'}

Сообщение пользователя: ${userText}

Твой JSON:`
    const res = await this.opencode.run(prompt, {
      cwd: getDevRoot(),
      title: 'Bijou PC plan',
      model: settings.brain.opencodeModel || undefined,
      autoApprove: false,
      timeoutMs: 90_000
    })
    if (!res.ok && !res.text) {
      this.log(`PC planner failed: ${res.error || 'no response'}`)
      return []
    }
    const calls = this.parsePlannedCalls(res.text)
    this.log(`PC plan for "${userText.slice(0, 70)}": ${JSON.stringify(calls).slice(0, 600)}`)
    return calls
  }

  async complete(req: BrainCompletionRequest): Promise<BrainCompletionResult> {
    const settings = req.runtime.settings
    const brain = settings.brain
    const provider = brain.provider

    if (provider === 'demo') {
      const reply = buildDemoReply(req.userText, settings)
      // Small chunks make the demo feel like a live stream without being slow.
      for (let i = 0; i < reply.length; i += 7) {
        req.onDelta(reply.slice(i, i + 7))
        await sleep(14)
      }
      return { text: reply, provider, toolRounds: 0 }
    }

    if (provider === 'opencode') {
      const parts: string[] = [req.systemPrompt]
      let toolRounds = 0

      if (req.allowTools && settings.brain.toolsEnabled) {
        const planTools = brain.pcEngine === 'opencode' ? TOOL_DEFINITIONS.filter((t) => OPENCODE_ONLY_TOOLS.has(t.function.name)) : TOOL_DEFINITIONS
        let calls: PlannedToolCall[] = []
        try {
          calls = await this.planOpencodeTools(req, planTools, settings)
        } catch (error) {
          this.log(`PC planner error: ${error instanceof Error ? error.message : String(error)}`)
        }
        const outputs: string[] = []
        for (const call of calls) {
          toolRounds++
          let result: ToolResult
          if (!TOOL_NAMES.has(call.name)) {
            result = { ok: false, error: `Инструмент «${call.name}» не существует` }
            req.runtime.notify({ phase: 'error', tool: call.name, detail: result.error ?? 'Ошибка', ok: false })
          } else if (brain.pcEngine === 'opencode' && !OPENCODE_ONLY_TOOLS.has(call.name)) {
            result = { ok: false, error: `В режиме «Только OpenCode» инструмент ${call.name} отключён — используй opencode_task.` }
            req.runtime.notify({ phase: 'error', tool: call.name, detail: result.error ?? 'Ошибка', ok: false })
          } else {
            result = await executeTool(call.name, call.arguments, req.runtime)
          }
          const payload = result.ok
            ? { ok: true, ...(typeof result.data === 'object' && result.data !== null ? (result.data as object) : { result: result.data ?? 'Готово' }) }
            : { ok: false, denied: result.denied || false, error: result.error || 'Ошибка' }
          outputs.push(`Инструмент: ${call.name}\nАргументы: ${JSON.stringify(call.arguments)}\nРезультат: ${JSON.stringify(payload).slice(0, 3000)}`)
        }
        if (outputs.length) {
          parts.push(
            '',
            'РЕЗУЛЬТАТЫ ТОЛЬКО ЧТО ВЫПОЛНЕННЫХ ДЕЙСТВИЙ НА ПК (по просьбе пользователя):',
            outputs.join('\n\n'),
            '',
            'Кратко и живо прокомментируй результат от лица персонажа. Если действие было отклонено пользователем — не повторяй его. Не вызывай инструменты и не дублируй команды.'
          )
        } else {
          parts.push('', 'Сейчас не выполняй никаких инструментов и действий на ПК — просто ответь пользователю как персонаж.')
        }
      } else {
        parts.push('', 'Сейчас не выполняй никаких инструментов и действий на ПК — просто ответь пользователю как персонаж.')
      }

      parts.push(
        '',
        ...req.history.map((h) => `${h.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${h.content}`),
        `Пользователь: ${req.userText}`,
        '',
        'Ответь одним сообщением от лица персонажа, без markdown и без вызова инструментов.'
      )
      const res = await this.opencode.run(parts.join('\n'), {
        cwd: getDevRoot(),
        title: toolRounds > 0 ? 'Bijou PC result' : 'Bijou chat',
        model: brain.opencodeModel || undefined,
        autoApprove: false,
        timeoutMs: 180_000,
        onText: (delta) => req.onDelta(delta)
      })
      if (!res.ok && !res.text) throw new Error(res.error || 'OpenCode CLI не ответил')
      return { text: res.text, provider, toolRounds }
    }

    const messages = this.buildMessages(req)
    const toolsAllowed = req.allowTools && settings.brain.toolsEnabled && PROVIDER_PRESETS[provider].supportsTools
    const activeTools = toolsAllowed
      ? brain.pcEngine === 'opencode'
        ? TOOL_DEFINITIONS.filter((t) => OPENCODE_ONLY_TOOLS.has(t.function.name))
        : TOOL_DEFINITIONS
      : null
    let finalText = ''
    let toolRounds = 0
    const MAX_ROUNDS = 6

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const { content, toolCalls } = await this.streamChatCompletion(brain, messages, activeTools, req.onDelta)
      if (content) finalText += content
      if (!toolCalls.length) break
      toolRounds++
      const assistant: ApiMessage = {
        role: 'assistant',
        content: content || null,
        tool_calls: toolCalls.map((c) => ({
          id: c.id,
          type: 'function' as const,
          function: { name: c.function.name, arguments: c.function.arguments || '{}' }
        }))
      }
      messages.push(assistant)
      for (const call of toolCalls) {
        const name = call.function.name
        let result: ToolResult
        if (!TOOL_NAMES.has(name)) {
          result = { ok: false, error: `Инструмент «${name}» не существует` }
          req.runtime.notify({ phase: 'error', tool: name, detail: result.error ?? 'Ошибка', ok: false })
        } else if (brain.pcEngine === 'opencode' && !OPENCODE_ONLY_TOOLS.has(name)) {
          result = { ok: false, error: `В режиме «Только OpenCode» инструмент ${name} отключён — используй opencode_task.` }
          req.runtime.notify({ phase: 'error', tool: name, detail: result.error ?? 'Ошибка', ok: false })
        } else {
          result = await executeTool(name, parseToolArgs(call.function.arguments), req.runtime)
        }
        const payload = result.ok
          ? { ok: true, ...(typeof result.data === 'object' && result.data !== null ? (result.data as object) : { result: result.data ?? 'Готово' }) }
          : { ok: false, denied: result.denied || false, error: result.error || 'Ошибка' }
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(payload) })
      }
      if (round === MAX_ROUNDS - 1) {
        finalText += '\n[emotion:smirk] Так, я увлеклась инструментами. Давай остановимся на этом, пока я не начала чинить холодильник через PowerShell.'
      }
    }
    return { text: finalText.trim(), provider, toolRounds }
  }

  async test(): Promise<TestResult> {
    const brain = this.getSettings().brain
    const started = Date.now()
    const provider = brain.provider
    if (provider === 'demo') {
      return { ok: true, detail: 'Демо-режим активен: ответы без API. Для настоящего мозга выберите провайдера.', latencyMs: 0 }
    }
    if (provider === 'opencode') {
      const status = await this.opencode.status()
      if (!status.available) return { ok: false, detail: status.error || 'OpenCode CLI недоступен' }
      const res = await this.opencode.run('Ответь ровно одним словом: работает', { title: 'Bijou brain test', autoApprove: false, timeoutMs: 90_000 })
      if (!res.ok) return { ok: false, detail: res.error || 'OpenCode не ответил', latencyMs: Date.now() - started }
      return { ok: true, detail: `OpenCode CLI (${status.version || 'ok'}): «${res.text.slice(0, 80)}»`, latencyMs: Date.now() - started }
    }
    const base = brain.baseUrl.trim().replace(/\/+$/, '')
    if (!base) return { ok: false, detail: 'Не указан base URL провайдера' }
    try {
      const headers: Record<string, string> = {}
      if (brain.apiKey.trim()) headers.Authorization = `Bearer ${brain.apiKey.trim()}`
      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = 'https://github.com/LaciaMemeFrame/bijou-companion'
        headers['X-Title'] = 'Bijou Companion'
      }
      const modelsRes = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(20_000) })
      if (modelsRes.ok) {
        const json = (await modelsRes.json()) as { data?: { id?: string }[] }
        const models = (json.data ?? []).map((m) => m.id ?? '').filter(Boolean).slice(0, 60)
        if (models.length) {
          const hasModel = models.includes(brain.model)
          return {
            ok: true,
            detail: `Подключение успешно. Доступно моделей: ${models.length}${brain.model ? (hasModel ? `, модель «${brain.model}» найдена.` : `, но модели «${brain.model}» нет в списке — проверьте имя.`) : '.'}`,
            latencyMs: Date.now() - started,
            models
          }
        }
      }
      // Fallback: minimal chat completion. Some gateways do not implement /models.
      const res = await fetch(this.endpoint(brain.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: this.headers(brain),
        body: JSON.stringify({ model: brain.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false }),
        signal: AbortSignal.timeout(30_000)
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        return { ok: false, detail: this.friendlyHttpError(res.status, body, brain), latencyMs: Date.now() - started }
      }
      return { ok: true, detail: 'Провайдер ответил на тестовый запрос. Подключение работает.', latencyMs: Date.now() - started }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error), latencyMs: Date.now() - started }
    }
  }
}
