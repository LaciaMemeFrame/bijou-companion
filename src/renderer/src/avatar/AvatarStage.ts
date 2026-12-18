import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import type { AvatarSettings, Emotion, ModelPayload } from '@shared/types'
import { FallbackAvatar } from './FallbackAvatar'
import { ModelAvatar, type AvatarController, type AvatarOptions, type LoadedAvatarInfo } from './ModelAvatar'

export interface StageLoadResult {
  loaded: boolean
  usedFallback: boolean
  error?: string
  info: LoadedAvatarInfo
  report: Record<string, unknown>
}

interface ParsedModel {
  object: THREE.Object3D
  animations: THREE.AnimationClip[]
}

function fallbackInfo(error?: string): LoadedAvatarInfo {
  return {
    rigMode: 'procedural-virtual-rig',
    meshCount: 0,
    vertexCount: 0,
    triangleCount: 0,
    skins: [],
    animations: [],
    morphTargets: [],
    notes: error ? [`Заглушка используется из-за ошибки загрузки модели: ${error}`] : []
  }
}

/**
 * Owns the Three.js scene, camera, renderer and the currently loaded avatar controller.
 * Handles transparent / chroma backgrounds, raycast hit-testing and user scale.
 */
export class AvatarStage {
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(26, 1, 0.1, 80)
  readonly renderer: THREE.WebGLRenderer
  private readonly canvas: HTMLCanvasElement
  private readonly avatarRoot = new THREE.Group()
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private avatar: AvatarController | null = null
  private loadToken = 0
  private options: AvatarOptions = { idleAnimations: true, proceduralMouth: true }
  private emotion: Emotion = 'neutral'
  private speaking = false
  private audioLevel = 0
  private audioTone = 0.5
  private userScale = 1
  private time = 0
  private lastFrame = 0
  private raf = 0
  private disposed = false
  private resizeObserver: ResizeObserver | null = null

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
      premultipliedAlpha: true
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.08
    this.renderer.setClearColor(0x000000, 0)
    this.scene.background = null
    this.scene.add(this.avatarRoot)

    const ambient = new THREE.AmbientLight(0xffffff, 2.2)
    const key = new THREE.DirectionalLight(0xffffff, 2.6)
    key.position.set(2.2, 4.5, 5.5)
    const fill = new THREE.DirectionalLight(0x9fdcff, 1.4)
    fill.position.set(-3.5, 2.2, 3.5)
    const rim = new THREE.DirectionalLight(0xc4b5fd, 1.2)
    rim.position.set(0, 3.5, -4)
    this.scene.add(ambient, key, fill, rim)

    this.fitCamera()
    this.resizeObserver = new ResizeObserver(() => this.handleResize())
    this.resizeObserver.observe(window.document.documentElement)
    window.addEventListener('resize', this.handleResize)
    this.lastFrame = performance.now()
    const loop = (now: number): void => {
      if (this.disposed) return
      this.raf = requestAnimationFrame(loop)
      const dt = Math.min(0.1, (now - this.lastFrame) / 1000)
      this.lastFrame = now
      this.time += dt
      try {
        this.avatar?.update(dt, this.time)
        this.renderer.render(this.scene, this.camera)
      } catch (error) {
        console.error('[AvatarStage] frame error:', error)
      }
    }
    this.raf = requestAnimationFrame(loop)
  }

  private handleResize = (): void => {
    this.fitCamera()
  }

  fitCamera(): void {
    const width = Math.max(1, this.canvas.clientWidth || window.innerWidth)
    const height = Math.max(1, this.canvas.clientHeight || window.innerHeight)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(width, height, false)
    this.camera.aspect = width / height
    const vFov = THREE.MathUtils.degToRad(this.camera.fov)
    const tan = Math.tan(vFov / 2)
    const visibleHeight = 2.95
    const visibleWidth = 2.48
    const distH = visibleHeight / 2 / tan
    const distW = visibleWidth / 2 / (tan * this.camera.aspect)
    const dist = Math.max(distH, distW) * 1.04
    this.camera.position.set(0, 1.36, dist)
    this.camera.lookAt(0, 1.27, 0)
    this.camera.updateProjectionMatrix()
  }

  setOptions(options: AvatarOptions): void {
    this.options = { ...options }
    this.avatar?.setOptions(this.options)
  }

  setScale(scale: number): void {
    this.userScale = Math.max(0.35, Math.min(3, scale))
    this.avatarRoot.scale.setScalar(this.userScale)
  }

  setChroma(enabled: boolean, color: string): void {
    if (enabled) {
      const c = new THREE.Color(color || '#00ff00')
      this.scene.background = c
      this.renderer.setClearColor(c, 1)
      this.canvas.style.background = color || '#00ff00'
    } else {
      this.scene.background = null
      this.renderer.setClearColor(0x000000, 0)
      this.canvas.style.background = 'transparent'
    }
  }

  setEmotion(emotion: Emotion): void {
    this.emotion = emotion
    this.avatar?.setEmotion(emotion)
  }

  setEmotionTo(emotion: Emotion): Emotion {
    this.setEmotion(emotion)
    return this.emotion
  }

  setSpeaking(speaking: boolean): void {
    this.speaking = speaking
    this.avatar?.setSpeaking(speaking)
    if (!speaking) {
      this.audioLevel = 0
      this.avatar?.setAudio(0, 0.5)
    } else if (this.avatar && this.audioLevel === 0) {
      this.avatar.setSpeaking(true)
    }
  }

  setAudio(level: number, tone: number): void {
    this.audioLevel = level
    this.audioTone = tone
    if (this.speaking) this.avatar?.setAudio(level, tone)
  }

  /** Replaces the current avatar. Never throws: falls back to the procedural companion on any error. */
  async load(payload: ModelPayload, avatarSettings: AvatarSettings): Promise<StageLoadResult> {
    const token = ++this.loadToken
    this.options = { idleAnimations: avatarSettings.idleAnimations, proceduralMouth: avatarSettings.proceduralMouth }
    this.userScale = avatarSettings.scale
    this.avatarRoot.scale.setScalar(this.userScale)
    this.setChroma(avatarSettings.chromaMode, avatarSettings.chromaColor)

    const disposeCurrent = (): void => {
      if (this.avatar) {
        try {
          this.avatarRoot.remove(this.avatar.root)
          this.avatar.dispose()
        } catch (error) {
          console.warn('[AvatarStage] dispose error:', error)
        }
        this.avatar = null
      }
      this.avatarRoot.clear()
    }

    const mount = (controller: AvatarController, usedFallback: boolean, error?: string): StageLoadResult => {
      disposeCurrent()
      this.avatar = controller
      this.avatarRoot.add(controller.root)
      controller.setOptions(this.options)
      controller.setEmotion(this.emotion)
      controller.setSpeaking(this.speaking)
      if (this.speaking) controller.setAudio(this.audioLevel, this.audioTone)
      const info = controller.info
      const report: Record<string, unknown> = {
        loaded: true,
        usedFallback,
        format: payload.format ?? null,
        fileName: payload.fileName ?? null,
        error: error ?? null,
        rigMode: info.rigMode,
        meshCount: info.meshCount,
        vertexCount: info.vertexCount,
        triangleCount: info.triangleCount,
        skins: info.skins,
        animations: info.animations,
        morphTargets: info.morphTargets,
        notes: info.notes
      }
      return { loaded: true, usedFallback, error, info, report }
    }

    if (!payload.ok || !payload.data || !payload.format) {
      const err = payload.error || 'Файл модели не передан'
      return mount(new FallbackAvatar(this.options), true, err)
    }

    try {
      const bytes = payload.data
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      const format = payload.format
      const parsed = await new Promise<ParsedModel>((resolve, reject) => {
        try {
          if (format === 'fbx') {
            const loader = new FBXLoader()
            const group = loader.parse(buffer, '') as THREE.Group
            resolve({ object: group, animations: group.animations ?? [] })
          } else {
            const loader = new GLTFLoader()
            loader.setMeshoptDecoder(MeshoptDecoder)
            const blobUrls: string[] = []
            const urlMap = new Map<string, string>()
            if (format === 'gltf') {
              // External .bin/.png resources were read by main; expose them to GLTFLoader as blob URLs.
              for (const resource of payload.resources ?? []) {
                const copy = resource.data.buffer.slice(resource.data.byteOffset, resource.data.byteOffset + resource.data.byteLength) as ArrayBuffer
                const blobUrl = URL.createObjectURL(new Blob([copy], { type: resource.mime || 'application/octet-stream' }))
                blobUrls.push(blobUrl)
                const variants = new Set<string>([resource.uri, resource.uri.replace(/^\.\//, '')])
                try {
                  variants.add(decodeURIComponent(resource.uri))
                  variants.add(decodeURIComponent(resource.uri).replace(/^\.\//, ''))
                } catch {
                  /* malformed escape — keep raw variants */
                }
                for (const variant of variants) urlMap.set(variant, blobUrl)
              }
              const manager = new THREE.LoadingManager()
              manager.setURLModifier((url) => {
                if (!url || url.startsWith('blob:') || url.startsWith('data:')) return url
                const clean = url.replace(/^\.\//, '')
                let decoded = clean
                try {
                  decoded = decodeURIComponent(clean)
                } catch {
                  /* ignore */
                }
                return urlMap.get(url) ?? urlMap.get(clean) ?? urlMap.get(decoded) ?? url
              })
              loader.manager = manager
            }
            const revoke = (): void => {
              for (const url of blobUrls) URL.revokeObjectURL(url)
            }
            const onLoad = (gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] }): void => {
              revoke()
              resolve({ object: gltf.scene, animations: gltf.animations ?? [] })
            }
            const onError = (error: unknown): void => {
              revoke()
              reject(error instanceof Error ? error : new Error(String(error)))
            }
            if (format === 'gltf') {
              loader.parse(new TextDecoder('utf-8').decode(buffer), '', onLoad, onError)
            } else {
              loader.parse(buffer, '', onLoad, onError)
            }
          }
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
      if (token !== this.loadToken) {
        // A newer load started while this one was parsing; discard silently.
        return {
          loaded: false,
          usedFallback: false,
          error: 'Загрузка отменена',
          info: fallbackInfo('Загрузка отменена'),
          report: { loaded: false, cancelled: true }
        }
      }
      if (!parsed.object) throw new Error('Загрузчик не вернул 3D-сцену')
      const controller = new ModelAvatar(parsed.object, parsed.animations, payload.inspection, this.options)
      return mount(controller, false)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[AvatarStage] model load failed, using fallback:', error)
      return mount(new FallbackAvatar(this.options), true, message)
    }
  }

  /** Procedural animation requested from the UI or by the play_animation tool. */
  playAction(action: string): void {
    this.avatar?.playAction?.(action)
  }

  /** Drag reaction: dangling arms, wing flutter and a small landing bounce on release. */
  setDragging(dragging: boolean): void {
    this.avatar?.setDragging?.(dragging)
  }

  /** Short surprised reaction to a click on the avatar. */
  poke(): void {
    this.avatar?.poke?.()
  }

  /** True when the ray through the pointer hits any visible part of the avatar. */
  hitTest(clientX: number, clientY: number): boolean {
    if (!this.avatar) return false
    const rect = this.canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointer, this.camera)
    try {
      const hits = this.raycaster.intersectObject(this.avatarRoot, true)
      const local = new THREE.Vector3()
      return hits.some((hit) => {
        if (!hit.object.visible) return false
        if ((hit.object.userData as { excludeFromRaycast?: boolean }).excludeFromRaycast) {
          // These meshes are deformed in the vertex shader (arms lowered from T-pose), so CPU raycast still sees
          // the horizontal arm ghost. Ignore the ghost band around shoulder height; arm proxy capsules cover it.
          local.copy(hit.point)
          this.avatarRoot.worldToLocal(local)
          if (Math.abs(local.x) > 0.34 && local.y > 1.88 && local.y < 2.16) return false
        }
        return true
      })
    } catch {
      return false
    }
  }

  dispose(): void {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    window.removeEventListener('resize', this.handleResize)
    this.resizeObserver?.disconnect()
    if (this.avatar) {
      try {
        this.avatar.dispose()
      } catch {
        /* ignore */
      }
      this.avatar = null
    }
    this.renderer.dispose()
  }
}
