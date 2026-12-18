import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type { DeepPartial, Settings } from '@shared/types'
import type { BijouApi } from '@shared/api'

const api: BijouApi = {
  getBootstrap: () => ipcRenderer.invoke(IPC.bootstrap),
  updateSettings: (patch: DeepPartial<Settings>) => ipcRenderer.invoke(IPC.settingsUpdate, patch),
  resetSection: (section) => ipcRenderer.invoke(IPC.settingsResetSection, section),
  chooseModelFile: () => ipcRenderer.invoke(IPC.chooseModelFile),
  resetModelPath: () => ipcRenderer.invoke(IPC.modelResetPath),
  inspectModel: () => ipcRenderer.invoke(IPC.modelInspect),

  getModelPayload: () => ipcRenderer.invoke(IPC.getModelPayload),
  overlayReady: () => ipcRenderer.send(IPC.overlayReady),
  overlaySetInteractive: (interactive: boolean) => ipcRenderer.send(IPC.overlaySetInteractive, interactive),
  overlayBeginDrag: () => ipcRenderer.invoke(IPC.overlayBeginDrag),
  overlaySetPosition: (x: number, y: number) => ipcRenderer.send(IPC.overlaySetPosition, x, y),
  overlaySetScale: (scale: number) => ipcRenderer.invoke(IPC.overlaySetScale, scale),
  overlayFocusPanel: () => ipcRenderer.send(IPC.overlayFocusPanel),
  overlaySpeechEnded: (id: string) => ipcRenderer.send(IPC.overlaySpeechEnded, id),
  overlayReportModel: (info) => ipcRenderer.send(IPC.overlayReportModel, info),
  setOverlayVisible: (visible: boolean) => ipcRenderer.invoke(IPC.overlaySetVisibility, visible),

  sendChat: (text: string) => ipcRenderer.invoke(IPC.chatSend, text),
  stopSpeech: () => ipcRenderer.invoke(IPC.chatStopSpeech),
  clearHistory: () => ipcRenderer.invoke(IPC.chatClearHistory),
  showEmotion: (emotion: string) => ipcRenderer.invoke(IPC.chatEmotion, emotion),
  playAction: (action: string) => ipcRenderer.invoke(IPC.chatAction, action),
  testTts: (text: string) => ipcRenderer.invoke(IPC.voiceTestTts, text),
  transcribe: (audio: Uint8Array, mime: string) => ipcRenderer.invoke(IPC.voiceTranscribe, audio, mime),
  pingVoice: () => ipcRenderer.invoke(IPC.voicePing),
  testBrain: () => ipcRenderer.invoke(IPC.brainTest),

  twitchConnect: () => ipcRenderer.invoke(IPC.twitchConnect),
  twitchDisconnect: () => ipcRenderer.invoke(IPC.twitchDisconnect),
  twitchSimulate: (text: string, author?: string) => ipcRenderer.invoke(IPC.twitchSimulate, text, author),

  respondConfirm: (id: string, approved: boolean) => ipcRenderer.invoke(IPC.confirmRespond, id, approved),

  addMemory: (text: string) => ipcRenderer.invoke(IPC.memoryAdd, text),
  deleteMemory: (id: string) => ipcRenderer.invoke(IPC.memoryDelete, id),
  clearAllMemory: () => ipcRenderer.invoke(IPC.memoryClearAll),

  githubStatus: () => ipcRenderer.invoke(IPC.githubStatus),
  githubSync: (message?: string) => ipcRenderer.invoke(IPC.githubSync, message),
  opencodeStatus: () => ipcRenderer.invoke(IPC.opencodeStatus),
  opencodeTest: (prompt: string) => ipcRenderer.invoke(IPC.opencodeTest, prompt),

  quitApp: () => ipcRenderer.send(IPC.appQuit),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.appOpenExternal, url),

  on: (channel: string, listener: (payload: unknown) => void) => {
    if (!channel.startsWith('ev:')) throw new Error(`Unsupported event channel: ${channel}`)
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown): void => listener(payload)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  }
}

contextBridge.exposeInMainWorld('bijou', api)
