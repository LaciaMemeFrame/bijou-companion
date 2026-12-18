/** Bridge between main-process services and renderer windows. */
export interface UiBridge {
  toPanel(channel: string, payload?: unknown): void
  toOverlay(channel: string, payload?: unknown): void
  both(channel: string, payload?: unknown): void
  focusPanel(): void
  isOverlayReady(): boolean
  showPanel(): void
}
