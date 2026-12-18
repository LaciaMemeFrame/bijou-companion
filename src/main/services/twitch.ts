import { randomInt, randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import type { TwitchIncoming, TwitchStatus } from '@shared/types'

const KNOWN_BOTS = new Set([
  'nightbot', 'streamelements', 'streamlabs', 'moobot', 'fossabot', 'wizebot', 'sery_bot', 'soundalerts', 'commanderroot',
  'r0b0t0', 'own3d', 'creatisbot', 'energy_bot', 'atherous', 'kofistreambot', 'botrix', 'pretzelrocks', 'vibebot'
])

function unescapeTag(value: string): string {
  return value
    .replace(/\\s/g, ' ')
    .replace(/\\:/g, ';')
    .replace(/\\r/g, '\r')
    .replace(/\\n/g, '\n')
    .replace(/\\\\/g, '\\')
}

function parseTags(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of raw.split(';')) {
    const idx = pair.indexOf('=')
    if (idx <= 0) continue
    out[pair.slice(0, idx)] = unescapeTag(pair.slice(idx + 1))
  }
  return out
}

export class TwitchService {
  private ws: WebSocket | null = null
  private manuallyClosed = true
  private reconnectTimer: NodeJS.Timeout | null = null
  private state: TwitchStatus['state'] = 'disconnected'
  private channel = ''
  private detail = 'Не подключено'
  private lastMessageAt: number | null = null
  private messageCount = 0

  constructor(
    private readonly onIncoming: (message: TwitchIncoming) => void,
    private readonly onStatus: (status: TwitchStatus) => void,
    private readonly getQueueLength: () => number = () => 0
  ) {}

  status(): TwitchStatus {
    return {
      state: this.state,
      channel: this.channel,
      detail: this.detail,
      queued: this.getQueueLength(),
      lastMessageAt: this.lastMessageAt
    }
  }

  private setStatus(state: TwitchStatus['state'], detail: string): void {
    this.state = state
    this.detail = detail
    this.onStatus(this.status())
  }

  notifyQueueChanged(): void {
    this.onStatus(this.status())
  }

  connect(channelRaw: string): Promise<void> {
    const channel = channelRaw.trim().replace(/^#/, '').toLowerCase()
    if (!/^[a-z0-9_]{3,25}$/.test(channel)) {
      this.setStatus('error', 'Некорректное имя канала Twitch (латиница, цифры, подчёркивание, 3–25 символов)')
      return Promise.resolve()
    }
    this.disconnectInternal()
    this.manuallyClosed = false
    this.channel = channel
    this.setStatus('connecting', `Подключаюсь к чату #${channel}…`)
    return new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      let ws: WebSocket
      try {
        ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443', { handshakeTimeout: 15_000 })
      } catch (error) {
        this.setStatus('error', error instanceof Error ? error.message : String(error))
        done()
        return
      }
      this.ws = ws
      const nick = `justinfan${randomInt(10000, 99999)}`

      ws.on('open', () => {
        if (this.ws !== ws) return
        ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands')
        ws.send('PASS SCHMOOPIIE')
        ws.send(`NICK ${nick}`)
        ws.send(`JOIN #${channel}`)
        this.setStatus('connected', `В чате #${channel} (чтение, анонимно)`)
        done()
      })

      ws.on('message', (data) => {
        if (this.ws !== ws) return
        const text = data.toString('utf8')
        for (const line of text.split(/\r?\n/)) {
          if (line) this.handleLine(line, channel)
        }
      })

      ws.on('error', (error) => {
        if (this.ws !== ws) return
        this.setStatus('error', `Ошибка Twitch: ${error.message}`)
        done()
      })

      ws.on('close', () => {
        if (this.ws !== ws) return
        this.ws = null
        done()
        if (!this.manuallyClosed && this.channel) {
          this.setStatus('connecting', `Соединение потеряно, переподключаюсь к #${this.channel}…`)
          this.reconnectTimer = setTimeout(() => {
            if (!this.manuallyClosed) void this.connect(this.channel)
          }, 5000)
        } else if (this.state !== 'error') {
          this.setStatus('disconnected', 'Не подключено')
        }
      })
    })
  }

  private disconnectInternal(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const ws = this.ws
    this.ws = null
    if (ws) {
      try {
        ws.removeAllListeners()
        ws.on('error', () => undefined)
        ws.close()
      } catch {
        /* ignore */
      }
    }
  }

  disconnect(): void {
    this.manuallyClosed = true
    this.disconnectInternal()
    this.channel = ''
    this.setStatus('disconnected', 'Не подключено')
  }

  private handleLine(line: string, channel: string): void {
    if (line.startsWith('PING')) {
      const token = line.slice(4).trim()
      this.ws?.send(`PONG ${token || ':tmi.twitch.tv'}`)
      return
    }
    if (line.includes(' RECONNECT')) {
      this.ws?.close()
      return
    }
    if (line.includes(' NOTICE ') && /login authentication failed|improperly formatted auth/i.test(line)) {
      this.setStatus('error', 'Twitch отклонил подключение')
      return
    }
    let rest = line
    let tags: Record<string, string> = {}
    if (rest.startsWith('@')) {
      const space = rest.indexOf(' ')
      if (space < 0) return
      tags = parseTags(rest.slice(1, space))
      rest = rest.slice(space + 1)
    }
    let prefix = ''
    if (rest.startsWith(':')) {
      const space = rest.indexOf(' ')
      if (space < 0) return
      prefix = rest.slice(1, space)
      rest = rest.slice(space + 1)
    }
    const parts = rest.split(' ')
    const command = parts[0]
    if (command === 'PRIVMSG') {
      const channelPart = parts[1] || ''
      const messageStart = rest.indexOf(' :', 1)
      const text = messageStart >= 0 ? rest.slice(messageStart + 2) : ''
      const login = prefix.split('!')[0] || 'unknown'
      const displayName = tags['display-name'] || login
      const badges = tags.badges || ''
      const broadcaster = badges.includes('broadcaster/') || login === channel
      const isMod = broadcaster || tags.mod === '1' || badges.includes('moderator/')
      const subscriber = tags.subscriber === '1' || badges.includes('subscriber/') || badges.includes('founder/')
      const bot = KNOWN_BOTS.has(login.toLowerCase()) || badges.includes('bot/')
      const incoming: TwitchIncoming = {
        id: tags.id || randomUUID(),
        channel: channelPart.replace(/^#/, '') || channel,
        author: displayName,
        text,
        color: tags.color || null,
        mod: isMod,
        subscriber,
        broadcaster,
        bot,
        firstMessage: tags['first-msg'] === '1',
        ts: Date.now()
      }
      this.lastMessageAt = incoming.ts
      this.messageCount++
      this.onIncoming(incoming)
    }
  }

  /** Injects a fake chat message for local testing. */
  simulate(text: string, author = 'ТестовыйЗритель'): void {
    const channel = this.channel || 'test'
    const incoming: TwitchIncoming = {
      id: randomUUID(),
      channel,
      author,
      text,
      color: '#a78bfa',
      mod: false,
      subscriber: true,
      broadcaster: false,
      bot: false,
      firstMessage: false,
      ts: Date.now()
    }
    this.lastMessageAt = incoming.ts
    this.onIncoming(incoming)
  }

  stop(): void {
    this.disconnect()
  }
}
