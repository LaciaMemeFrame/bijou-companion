import { app as electronApp } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatService } from './services/chat'
import type { SettingsStore } from './settings'
import type { WindowManager } from './windows'

interface SmokeOptions {
  app: typeof electronApp
  windows: WindowManager
  chat: ChatService
  settingsStore: SettingsStore
  getOverlayReport: () => Record<string, unknown>
  outDir: string
  userDataDir: string
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<boolean> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      console.log(`[smoke] timeout waiting for ${label}`)
      return false
    }
    await sleep(200)
  }
  return true
}

async function capture(windows: WindowManager, name: string, outDir: string): Promise<string[]> {
  const files: string[] = []
  for (const [winName, win] of [
    ['panel', windows.panel],
    ['overlay', windows.overlay]
  ] as const) {
    if (!win || win.isDestroyed()) continue
    try {
      const image = await win.webContents.capturePage()
      const file = join(outDir, `${name}-${winName}.png`)
      writeFileSync(file, image.toPNG())
      files.push(file)
    } catch (error) {
      console.log(`[smoke] capture ${winName} failed: ${String(error)}`)
    }
  }
  return files
}

/**
 * Headless-ish UI verification: run with BIJOU_SMOKE=1 electron .
 * Saves screenshots and diagnostics to smoke-out/, then exits.
 */
export async function runSmokeTest(opts: SmokeOptions): Promise<void> {
  const { windows, chat, settingsStore, outDir, getOverlayReport } = opts
  mkdirSync(outDir, { recursive: true })
  const result: Record<string, unknown> = { startedAt: new Date().toISOString(), steps: [] }
  const steps: string[] = []
  const logStep = (text: string): void => {
    steps.push(text)
    console.log(`[smoke] ${text}`)
  }

  try {
    // Ensure the demo provider is active for deterministic smoke tests.
    settingsStore.update({ brain: { provider: 'demo' }, twitch: { enabled: false } })

    const panelLoaded = await waitFor(() => Boolean(windows.panel && !windows.panel.webContents.isLoading()), 20_000, 'panel load')
    logStep(`panelLoaded=${panelLoaded}`)
    const overlayLoaded = await waitFor(() => Boolean(windows.overlay && !windows.overlay.webContents.isLoading()), 20_000, 'overlay load')
    logStep(`overlayLoaded=${overlayLoaded}`)
    const overlayReady = await waitFor(() => windows.overlayReady, 25_000, 'overlay ready')
    logStep(`overlayReady=${overlayReady}`)
    const modelLoaded = await waitFor(() => Boolean(getOverlayReport().loaded), 25_000, 'avatar model/fallback load')
    logStep(`avatarLoaded=${modelLoaded} report=${JSON.stringify(getOverlayReport()).slice(0, 500)}`)

    await sleep(1800)
    const initialShots = await capture(windows, '01-initial', outDir)
    logStep(`initial screenshots: ${initialShots.join(', ')}`)

    if (windows.panel) {
      const text = await windows.panel.webContents.executeJavaScript('document.body.innerText.slice(0, 300)')
      result.panelTextSample = String(text)
    }
    if (windows.overlay) {
      const overlayInfo = await windows.overlay.webContents.executeJavaScript('({ title: document.title, canvas: Boolean(document.querySelector("canvas")), subtitle: document.querySelector(".subtitle")?.textContent || "" })')
      result.overlayInfo = overlayInfo
    }

    // Demo chat round-trip (includes TTS if voice sidecar is available).
    chat.handleLocalMessage('Привет, Биджу! Как дела?')
    let speechStarted = false
    const speechWaitStart = Date.now()
    while (Date.now() - speechWaitStart < 35_000) {
      await sleep(250)
      if (!windows.overlay || windows.overlay.isDestroyed()) break
      try {
        const hasSubtitle = await windows.overlay.webContents.executeJavaScript('Boolean(document.querySelector(".subtitle")?.textContent?.trim())')
        if (hasSubtitle) {
          speechStarted = true
          break
        }
      } catch {
        /* page may be reloading */
      }
    }
    logStep(`speechStarted=${speechStarted} after ${Date.now() - speechWaitStart}ms`)
    if (speechStarted) await sleep(1300)
    else await sleep(1500)
    const chatShots = await capture(windows, '02-chat', outDir)
    logStep(`chat screenshots: ${chatShots.join(', ')}`)

    if (windows.panel) {
      const chatText = await windows.panel.webContents.executeJavaScript('document.querySelector(".chat-list")?.innerText?.slice(-500) || ""')
      result.chatTextSample = String(chatText)
    }
    if (windows.overlay) {
      try {
        result.subtitleSample = await windows.overlay.webContents.executeJavaScript('document.querySelector(".subtitle")?.textContent || ""')
      } catch {
        /* ignore */
      }
    }

    // Stop speech, then check emotion switch on a calm face.
    chat.stopSpeech()
    await sleep(500)
    chat.showEmotion('sleepy')
    await sleep(900)
    const emotionShots = await capture(windows, '03-emotion', outDir)
    result.emotionShots = emotionShots
    logStep(`emotion screenshots: ${emotionShots.join(', ')}`)

    result.steps = steps
    result.ok = Boolean(panelLoaded && overlayLoaded && overlayReady && modelLoaded)
  } catch (error) {
    result.ok = false
    result.error = error instanceof Error ? error.stack || error.message : String(error)
    console.log('[smoke] error:', result.error)
  } finally {
    result.finishedAt = new Date().toISOString()
    writeFileSync(join(outDir, 'result.json'), JSON.stringify(result, null, 2), 'utf8')
    windows.prepareQuit()
    try {
      chat.dispose()
      settingsStore.saveNow()
    } catch {
      /* ignore */
    }
    // Give the last console output a moment, then terminate reliably.
    setTimeout(() => opts.app.exit(result.ok ? 0 : 1), 300)
  }
}
