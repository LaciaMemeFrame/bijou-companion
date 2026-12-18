import { randomUUID } from 'node:crypto'
import { IPC } from '@shared/ipc'
import type { ConfirmRequest } from '@shared/types'
import type { UiBridge } from '../ui'

interface PendingConfirm {
  request: ConfirmRequest
  resolve: (approved: boolean) => void
  timer: NodeJS.Timeout
}

/**
 * Blocks dangerous or sensitive tool calls until the user explicitly approves them
 * in the control panel. There is deliberately no timeout auto-approval.
 */
export class ConfirmService {
  private pending = new Map<string, PendingConfirm>()

  constructor(private readonly ui: UiBridge) {}

  request(input: Omit<ConfirmRequest, 'id'>, timeoutMs = 180_000): Promise<boolean> {
    const id = randomUUID()
    const request: ConfirmRequest = { ...input, id }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          this.ui.toPanel(IPC.evConfirmResolved, { id, approved: false, reason: 'timeout' })
          resolve(false)
        }
      }, timeoutMs)
      this.pending.set(id, { request, resolve, timer })
      this.ui.toPanel(IPC.evConfirmRequest, request)
      this.ui.showPanel()
      this.ui.focusPanel()
    })
  }

  resolve(id: string, approved: boolean): void {
    const item = this.pending.get(id)
    if (!item) return
    this.pending.delete(id)
    clearTimeout(item.timer)
    this.ui.toPanel(IPC.evConfirmResolved, { id, approved })
    item.resolve(approved)
  }

  dispose(): void {
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.resolve(false)
    }
    this.pending.clear()
  }
}
