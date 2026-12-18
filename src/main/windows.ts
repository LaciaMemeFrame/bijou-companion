import { app, BrowserWindow, screen, shell, type Rectangle } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { AvatarState, Settings } from '@shared/types'
import type { UiBridge } from './ui'
import { getDevRoot } from './paths'

interface WindowState {
  overlay?: { x: number; y: number }
  chroma?: Rectangle
}

const OVERLAY_WIDTH = 480
const OVERLAY_HEIGHT = 680
const CHROMA_WIDTH = 760
const CHROMA_HEIGHT = 860

export class WindowManager implements UiBridge {
  panel: BrowserWindow | null = null
  overlay: BrowserWindow | null = null
  overlayReady = false
  overlayVisible = true
  overlayInteractive = false
  quitting = false
  private overlayStateFile: string
  private windowState: WindowState = {}
  private stateSaveTimer: NodeJS.Timeout | null = null
  private interactiveLock = false

  constructor(
    private readonly getSettings: () => Settings,
    private readonly log: (line: string) => void = (line) => console.log('[windows]', line)
  ) {
    this.overlayStateFile = join(app.getPath('userData'), 'window-state.json')
    this.loadWindowState()
  }

  private loadWindowState(): void {
    try {
      if (existsSync(this.overlayStateFile)) {
        this.windowState = JSON.parse(readFileSync(this.overlayStateFile, 'utf8')) as WindowState
      }
    } catch {
      this.windowState = {}
    }
  }

  private saveWindowState(): void {
    if (this.stateSaveTimer) clearTimeout(this.stateSaveTimer)
    this.stateSaveTimer = setTimeout(() => {
      try {
        mkdirSync(app.getPath('userData'), { recursive: true })
        writeFileSync(this.overlayStateFile, JSON.stringify(this.windowState, null, 2), 'utf8')
      } catch (error) {
        this.log(`failed to save window state: ${String(error)}`)
      }
    }, 300)
  }

  private preloadPath(): string {
    return join(__dirname, '../preload/index.js')
  }

  private iconPath(): string | undefined {
    const p = app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(getDevRoot(), 'build', 'icon.png')
    return existsSync(p) ? p : undefined
  }

  private loadRenderer(win: BrowserWindow, page: 'index' | 'overlay'): void {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl) {
      const base = devUrl.replace(/\/+$/, '')
      void win.loadURL(page === 'overlay' ? `${base}/overlay.html` : `${base}/`)
    } else {
      const dir = join(__dirname, '../renderer')
      const file = page === 'overlay' ? 'overlay.html' : 'index.html'
      void win.loadFile(join(dir, file))
    }
  }

  private secureWebContents(win: BrowserWindow): void {
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (event, url) => {
      const current = win.webContents.getURL()
      const sameOrigin = current && new URL(url).origin === new URL(current).origin
      if (!sameOrigin) {
        event.preventDefault()
        if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      }
    })
  }

  createPanel(): BrowserWindow {
    if (this.panel && !this.panel.isDestroyed()) return this.panel
    const win = new BrowserWindow({
      width: 1240,
      height: 830,
      minWidth: 1000,
      minHeight: 660,
      show: false,
      backgroundColor: '#0b0d17',
      title: 'Bijou Companion',
      icon: this.iconPath(),
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.preloadPath(),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false
      }
    })
    this.panel = win
    this.secureWebContents(win)
    win.once('ready-to-show', () => {
      if (!process.env.BIJOU_SMOKE) win.show()
      else win.showInactive()
    })
    win.on('close', (event) => {
      if (!this.quitting) {
        event.preventDefault()
        win.hide()
      }
    })
    win.on('closed', () => {
      if (this.panel === win) this.panel = null
    })
    win.webContents.on('render-process-gone', (_event, details) => this.log(`panel renderer gone: ${details.reason}`))
    this.loadRenderer(win, 'index')
    return win
  }

  private defaultOverlayPosition(chroma: boolean, width: number, height: number): { x: number; y: number } {
    const area = screen.getPrimaryDisplay().workArea
    if (chroma) {
      return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + 40) }
    }
    return { x: Math.round(area.x + area.width - width - 28), y: Math.round(area.y + area.height - height - 8) }
  }

  private clampToScreen(pos: { x: number; y: number }, width: number, height: number): { x: number; y: number } {
    const displays = screen.getAllDisplays()
    const rect = { x: pos.x, y: pos.y, width, height }
    let best = displays[0]
    let bestArea = -1
    for (const display of displays) {
      const a = display.workArea
      const ix = Math.max(0, Math.min(rect.x + rect.width, a.x + a.width) - Math.max(rect.x, a.x))
      const iy = Math.max(0, Math.min(rect.y + rect.height, a.y + a.height) - Math.max(rect.y, a.y))
      const overlap = ix * iy
      if (overlap > bestArea) {
        bestArea = overlap
        best = display
      }
    }
    const area = best.workArea
    return {
      x: Math.round(Math.max(area.x - width + 80, Math.min(area.x + area.width - 80, pos.x))),
      y: Math.round(Math.max(area.y, Math.min(area.y + area.height - 60, pos.y)))
    }
  }

  createOverlay(): BrowserWindow {
    if (this.overlay && !this.overlay.isDestroyed()) {
      this.overlay.destroy()
      this.overlay = null
    }
    const settings = this.getSettings()
    const chroma = settings.avatar.chromaMode
    const width = chroma ? this.windowState.chroma?.width ?? CHROMA_WIDTH : OVERLAY_WIDTH
    const height = chroma ? this.windowState.chroma?.height ?? CHROMA_HEIGHT : OVERLAY_HEIGHT
    const saved = chroma
      ? this.windowState.chroma
        ? { x: this.windowState.chroma.x, y: this.windowState.chroma.y }
        : null
      : this.windowState.overlay ?? null
    const pos = this.clampToScreen(saved ?? this.defaultOverlayPosition(chroma, width, height), width, height)

    const win = new BrowserWindow({
      x: pos.x,
      y: pos.y,
      width,
      height,
      show: false,
      title: chroma ? 'Bijou Companion — OBS chroma' : 'Bijou Companion Avatar',
      icon: this.iconPath(),
      frame: chroma,
      transparent: !chroma,
      backgroundColor: chroma ? settings.avatar.chromaColor : '#00000000',
      resizable: chroma,
      movable: true,
      minimizable: chroma,
      maximizable: chroma,
      fullscreenable: false,
      skipTaskbar: !chroma,
      alwaysOnTop: chroma ? false : settings.avatar.alwaysOnTop,
      hasShadow: chroma,
      autoHideMenuBar: true,
      focusable: true,
      webPreferences: {
        preload: this.preloadPath(),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        devTools: true
      }
    })
    this.overlay = win
    this.overlayReady = false
    this.overlayInteractive = chroma || !settings.avatar.clickThrough
    this.overlayVisible = true
    this.secureWebContents(win)

    if (!chroma) {
      win.setAlwaysOnTop(settings.avatar.alwaysOnTop, 'floating')
    }

    // Transparent windows on Windows do not always emit `ready-to-show`, so show via several triggers.
    let shown = false
    const showOnce = (): void => {
      if (shown || win.isDestroyed() || this.overlay !== win) return
      shown = true
      if (chroma) win.show()
      else win.showInactive()
      this.overlayVisible = true
      this.applyMouseMode()
      this.broadcastAvatarState()
    }
    win.once('ready-to-show', showOnce)
    win.webContents.once('did-finish-load', () => {
      setTimeout(showOnce, 120)
    })
    setTimeout(showOnce, 1800)
    win.on('move', () => {
      if (this.overlay !== win) return
      const [x, y] = win.getPosition()
      if (this.getSettings().avatar.chromaMode) {
        const [w, h] = win.getSize()
        this.windowState.chroma = { x, y, width: w, height: h }
      } else {
        this.windowState.overlay = { x, y }
      }
      this.saveWindowState()
    })
    win.on('resize', () => {
      if (this.overlay !== win) return
      if (this.getSettings().avatar.chromaMode) {
        const [x, y] = win.getPosition()
        const [w, h] = win.getSize()
        this.windowState.chroma = { x, y, width: w, height: h }
        this.saveWindowState()
      }
    })
    win.on('close', (event) => {
      if (!this.quitting) {
        event.preventDefault()
        win.hide()
        this.overlayVisible = false
        this.broadcastAvatarState()
      }
    })
    win.on('closed', () => {
      if (this.overlay === win) {
        this.overlay = null
        this.overlayReady = false
        this.overlayInteractive = false
      }
    })
    win.webContents.on('render-process-gone', (_event, details) => {
      this.log(`overlay renderer gone: ${details.reason}`)
      this.overlayReady = false
      this.broadcastAvatarState()
    })
    this.loadRenderer(win, 'overlay')
    this.log(`overlay created (${chroma ? 'chroma' : 'transparent'}) at ${pos.x},${pos.y} ${width}x${height}`)
    return win
  }

  private applyMouseMode(): void {
    const win = this.overlay
    if (!win || win.isDestroyed()) return
    // Automated smoke runs drive the renderer with synthetic DOM pointer events; never let a real cursor
    // (or a physical click on the test window) interfere with them.
    if (process.env.BIJOU_SMOKE) {
      win.setIgnoreMouseEvents(true, { forward: false })
      return
    }
    const s = this.getSettings()
    if (s.avatar.chromaMode || !s.avatar.clickThrough) {
      win.setIgnoreMouseEvents(false)
      return
    }
    // When not hovering the character: click-through, but keep receiving forwarded mousemove events.
    win.setIgnoreMouseEvents(!this.overlayInteractive, { forward: true })
  }

  recreateOverlay(): void {
    this.overlayReady = false
    this.createOverlay()
  }

  applyOverlaySettings(prev: Settings, next: Settings): void {
    if (prev.avatar.chromaMode !== next.avatar.chromaMode) {
      this.createOverlay()
      return
    }
    const win = this.overlay
    if (!win || win.isDestroyed()) {
      this.createOverlay()
      return
    }
    if (!next.avatar.chromaMode && prev.avatar.alwaysOnTop !== next.avatar.alwaysOnTop) {
      win.setAlwaysOnTop(next.avatar.alwaysOnTop, 'floating')
    }
    if (next.avatar.chromaMode && prev.avatar.chromaColor !== next.avatar.chromaColor) {
      win.setBackgroundColor(next.avatar.chromaColor)
      this.toOverlay(IPC.evAvatarState, this.avatarState())
    }
    if (!next.avatar.chromaMode && prev.avatar.clickThrough !== next.avatar.clickThrough) {
      this.overlayInteractive = !next.avatar.clickThrough
      this.applyMouseMode()
    }
    this.broadcastAvatarState()
  }

  setInteractive(interactive: boolean): void {
    const s = this.getSettings()
    if (s.avatar.chromaMode || !s.avatar.clickThrough) return
    if (this.overlayInteractive === interactive) return
    this.overlayInteractive = interactive
    this.applyMouseMode()
  }

  overlayBeginDrag(): { x: number; y: number } {
    const win = this.overlay
    if (!win || win.isDestroyed()) return { x: 0, y: 0 }
    // While dragging the window may briefly leave the cursor; keep receiving pointer events.
    this.overlayInteractive = true
    this.applyMouseMode()
    const [x, y] = win.getPosition()
    return { x, y }
  }

  overlaySetPosition(x: number, y: number): void {
    const win = this.overlay
    if (!win || win.isDestroyed()) return
    const [w, h] = win.getSize()
    const pos = this.clampToScreen({ x: Math.round(x), y: Math.round(y) }, w, h)
    win.setPosition(pos.x, pos.y, false)
    this.windowState.overlay = pos
    this.saveWindowState()
  }

  setOverlayVisible(visible: boolean): AvatarState {
    const s = this.getSettings()
    if (visible) {
      if (!this.overlay || this.overlay.isDestroyed()) {
        this.createOverlay()
      } else {
        this.overlayVisible = true
        if (s.avatar.chromaMode) this.overlay.show()
        else this.overlay.showInactive()
        this.applyMouseMode()
      }
    } else if (this.overlay && !this.overlay.isDestroyed()) {
      this.overlayVisible = false
      this.overlay.hide()
    }
    this.broadcastAvatarState()
    return this.avatarState()
  }

  avatarState(): AvatarState {
    const s = this.getSettings()
    return {
      overlayVisible: Boolean(this.overlay && !this.overlay.isDestroyed() && this.overlay.isVisible() && this.overlayVisible),
      chromaMode: s.avatar.chromaMode,
      alwaysOnTop: s.avatar.alwaysOnTop,
      clickThrough: s.avatar.clickThrough,
      scale: s.avatar.scale,
      overlayReady: this.overlayReady,
      chromaColor: s.avatar.chromaColor,
      subtitles: s.avatar.subtitles,
      proceduralMouth: s.avatar.proceduralMouth,
      idleAnimations: s.avatar.idleAnimations
    }
  }

  broadcastAvatarState(): void {
    this.both(IPC.evAvatarState, this.avatarState())
  }

  markOverlayReady(): void {
    this.overlayReady = true
    this.broadcastAvatarState()
    this.log('overlay ready')
  }

  showPanel(): void {
    if (!this.panel || this.panel.isDestroyed()) this.createPanel()
    const win = this.panel
    if (!win) return
    if (win.isMinimized()) win.restore()
    if (!win.isVisible()) win.show()
  }

  focusPanel(): void {
    this.showPanel()
    const win = this.panel
    if (!win) return
    win.focus()
  }

  toPanel(channel: string, payload?: unknown): void {
    if (this.panel && !this.panel.isDestroyed() && !this.panel.webContents.isDestroyed()) {
      this.panel.webContents.send(channel, payload)
    }
  }

  toOverlay(channel: string, payload?: unknown): void {
    if (this.overlay && !this.overlay.isDestroyed() && !this.overlay.webContents.isDestroyed()) {
      this.overlay.webContents.send(channel, payload)
    }
  }

  both(channel: string, payload?: unknown): void {
    this.toPanel(channel, payload)
    this.toOverlay(channel, payload)
  }

  isOverlayReady(): boolean {
    return this.overlayReady
  }

  prepareQuit(): void {
    this.quitting = true
    if (this.stateSaveTimer) {
      clearTimeout(this.stateSaveTimer)
      this.stateSaveTimer = null
    }
    try {
      writeFileSync(this.overlayStateFile, JSON.stringify(this.windowState, null, 2), 'utf8')
    } catch {
      /* ignore */
    }
  }

  destroyAll(): void {
    this.prepareQuit()
    if (this.overlay && !this.overlay.isDestroyed()) this.overlay.destroy()
    if (this.panel && !this.panel.isDestroyed()) this.panel.destroy()
    this.overlay = null
    this.panel = null
  }
}
