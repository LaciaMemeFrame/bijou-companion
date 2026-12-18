import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ChatMessage, MemoryFact, MemoryStats } from '@shared/types'

interface MemoryFile {
  version: number
  facts: MemoryFact[]
  messages: ChatMessage[]
}

const STOP_WORDS = new Set([
  'и', 'в', 'во', 'не', 'что', 'он', 'на', 'я', 'с', 'со', 'как', 'а', 'то', 'все', 'она', 'так', 'его', 'но', 'да',
  'ты', 'к', 'у', 'же', 'вы', 'за', 'бы', 'по', 'только', 'ее', 'мне', 'было', 'вот', 'от', 'меня', 'еще', 'нет',
  'о', 'из', 'ему', 'теперь', 'когда', 'даже', 'ну', 'вдруг', 'ли', 'если', 'уже', 'или', 'ни', 'быть', 'был',
  'него', 'до', 'тебя', 'это', 'этот', 'эта', 'эти', 'тот', 'там', 'тут', 'здесь', 'для', 'при', 'про', 'над',
  'the', 'a', 'an', 'is', 'are', 'to', 'of', 'and', 'in', 'on', 'for', 'it', 'this', 'that', 'you', 'i'
])

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 2 && !STOP_WORDS.has(t))
}

export class MemoryService {
  private file: string
  private facts: MemoryFact[] = []
  private messages: ChatMessage[] = []
  private saveTimer: NodeJS.Timeout | null = null

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'memory.json')
    this.load()
  }

  private load(): void {
    try {
      if (!existsSync(this.file)) return
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<MemoryFile>
      this.facts = Array.isArray(raw.facts) ? raw.facts.filter((f) => f && typeof f.text === 'string') : []
      this.messages = Array.isArray(raw.messages) ? raw.messages.filter((m) => m && typeof m.text === 'string') : []
    } catch (error) {
      console.error('[memory] load failed:', error)
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.saveNow(), 300)
  }

  saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const data: MemoryFile = { version: 1, facts: this.facts, messages: this.messages.slice(-400) }
      const tmp = this.file + '.tmp'
      writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
      renameSync(tmp, this.file)
    } catch (error) {
      console.error('[memory] save failed:', error)
    }
  }

  getFacts(): MemoryFact[] {
    return [...this.facts].sort((a, b) => b.createdAt - a.createdAt)
  }

  addFact(text: string, source = 'chat'): MemoryFact | null {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 400)
    if (clean.length < 3) return null
    const lower = clean.toLowerCase()
    const duplicate = this.facts.find((f) => f.text.toLowerCase() === lower)
    if (duplicate) {
      duplicate.lastUsedAt = Date.now()
      this.scheduleSave()
      return duplicate
    }
    const fact: MemoryFact = { id: randomUUID(), text: clean, createdAt: Date.now(), lastUsedAt: Date.now(), source }
    this.facts.push(fact)
    if (this.facts.length > 200) this.facts = this.facts.slice(-200)
    this.scheduleSave()
    return fact
  }

  deleteFact(id: string): MemoryFact[] {
    this.facts = this.facts.filter((f) => f.id !== id)
    this.scheduleSave()
    return this.getFacts()
  }

  clearFacts(): void {
    this.facts = []
    this.scheduleSave()
  }

  clearAll(): MemoryStats {
    this.facts = []
    this.messages = []
    this.scheduleSave()
    return this.stats()
  }

  clearMessages(): void {
    this.messages = []
    this.scheduleSave()
  }

  addMessage(message: ChatMessage): void {
    if (message.role === 'system') return
    this.messages.push({ ...message, pending: false })
    if (this.messages.length > 400) this.messages = this.messages.slice(-400)
    this.scheduleSave()
  }

  updateMessage(id: string, patch: Partial<ChatMessage>): void {
    const msg = this.messages.find((m) => m.id === id)
    if (!msg) return
    Object.assign(msg, patch, { pending: false })
    this.scheduleSave()
  }

  getMessages(limit = 200): ChatMessage[] {
    return this.messages.slice(-limit)
  }

  recentMessagesForPrompt(limit: number): ChatMessage[] {
    return this.messages.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-limit)
  }

  /**
   * Picks long-term facts relevant to the query plus fresh ones, so the persona
   * remembers earlier conversations without blowing up the prompt.
   */
  relevantFacts(query: string, max = 12): string[] {
    const qTokens = new Set(tokenize(query))
    if (!this.facts.length) return []
    const scored = this.facts.map((fact) => {
      const fTokens = tokenize(fact.text)
      let overlap = 0
      for (const token of fTokens) if (qTokens.has(token)) overlap++
      const recencyDays = (Date.now() - fact.createdAt) / 86_400_000
      const score = overlap * 3 + 1 / (1 + recencyDays / 30)
      return { fact, score, overlap }
    })
    scored.sort((a, b) => b.score - a.score)
    const picked: MemoryFact[] = []
    for (const item of scored) if (item.overlap > 0) picked.push(item.fact)
    for (const fact of this.getFacts()) {
      if (picked.length >= max) break
      if (!picked.includes(fact)) picked.push(fact)
    }
    for (const fact of picked) fact.lastUsedAt = Date.now()
    return picked.slice(0, max).map((f) => f.text)
  }

  stats(): MemoryStats {
    return { facts: this.facts.length, messages: this.messages.length }
  }
}
