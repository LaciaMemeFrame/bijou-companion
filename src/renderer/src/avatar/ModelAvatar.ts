import * as THREE from 'three'
import type { Emotion, ModelInspection } from '@shared/types'
import { ProceduralMouth, type MouthShape } from './MouthSprite'

export interface AvatarOptions {
  idleAnimations: boolean
  proceduralMouth: boolean
}

export interface LoadedAvatarInfo {
  rigMode: 'procedural-virtual-rig' | 'skeletal-morph'
  meshCount: number
  vertexCount: number
  triangleCount: number
  skins: { name: string; jointCount: number; joints: string[] }[]
  animations: { name: string; duration: number; channels: number }[]
  morphTargets: { mesh: string; names: string[] }[]
  notes: string[]
}

export interface AvatarController {
  root: THREE.Object3D
  info: LoadedAvatarInfo
  setEmotion(emotion: Emotion): void
  setSpeaking(speaking: boolean): void
  setAudio(level: number, tone: number): void
  setOptions(options: AvatarOptions): void
  update(dt: number, time: number): void
  dispose(): void
}

interface Pose {
  pitch: number
  yaw: number
  roll: number
  bounce: number
  bounceSpeed: number
  sway: number
  swaySpeed: number
  lift: number
  curve: number
  asym: number
  width: number
  eye: number
  gem: number
}

interface PivotRecord {
  pivot: THREE.Group
  baseQuat: THREE.Quaternion
  phase: number
}

interface MorphBinding {
  mesh: THREE.Mesh
  index: number
}

interface MorphRig {
  blink: MorphBinding[]
  mouthOpen: MorphBinding[]
  mouthSmile: MorphBinding[]
  mouthWide: MorphBinding[]
  mouthO: MorphBinding[]
  joyEyes: MorphBinding[]
  surprise: MorphBinding[]
  sleepy: MorphBinding[]
}

const BASE_POSE: Pose = {
  pitch: 0,
  yaw: 0,
  roll: 0,
  bounce: 0.01,
  bounceSpeed: 1.5,
  sway: 0.024,
  swaySpeed: 0.9,
  lift: 0,
  curve: 0.25,
  asym: 0,
  width: 0.95,
  eye: 1,
  gem: 0
}

const EMOTION_POSES: Record<Emotion, Pose> = {
  neutral: { ...BASE_POSE },
  joy: { pitch: -0.06, yaw: 0, roll: 0.1, bounce: 0.034, bounceSpeed: 3.3, sway: 0.04, swaySpeed: 1.8, lift: 0.01, curve: 0.95, asym: 0, width: 1.06, eye: 0.95, gem: 0.35 },
  sarcasm: { pitch: 0.025, yaw: 0.1, roll: -0.11, bounce: 0.009, bounceSpeed: 1.0, sway: 0.03, swaySpeed: 0.8, lift: 0, curve: 0.52, asym: 0.8, width: 0.92, eye: 0.78, gem: 0 },
  smirk: { pitch: 0, yaw: -0.08, roll: 0.12, bounce: 0.015, bounceSpeed: 1.6, sway: 0.032, swaySpeed: 1.05, lift: 0.006, curve: 0.68, asym: 0.72, width: 0.94, eye: 0.86, gem: 0.1 },
  surprised: { pitch: -0.11, yaw: 0, roll: 0, bounce: 0.04, bounceSpeed: 3.6, sway: 0.016, swaySpeed: 1.25, lift: 0.04, curve: 0.05, asym: 0, width: 0.62, eye: 1.14, gem: 0.5 },
  sleepy: { pitch: 0.13, yaw: 0, roll: -0.12, bounce: 0.006, bounceSpeed: 0.65, sway: 0.02, swaySpeed: 0.45, lift: -0.022, curve: 0.1, asym: 0.12, width: 0.76, eye: 0.58, gem: -0.1 }
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))
const damp = (current: number, target: number, lambda: number, dt: number): number => current + (target - current) * (1 - Math.exp(-lambda * dt))

function emptyMorphRig(): MorphRig {
  return { blink: [], mouthOpen: [], mouthSmile: [], mouthWide: [], mouthO: [], joyEyes: [], surprise: [], sleepy: [] }
}

export class ModelAvatar implements AvatarController {
  readonly root: THREE.Group
  readonly info: LoadedAvatarInfo

  private readonly options: AvatarOptions
  private readonly normalizer = new THREE.Group()
  private readonly attachRoot = new THREE.Group()
  private headPivot: THREE.Group | null = null
  private headBasePos = new THREE.Vector3()
  private hairPivots: PivotRecord[] = []
  private wingPivots: PivotRecord[] = []
  private gemPivot: PivotRecord | null = null
  private eyePivot: THREE.Group | null = null
  private mouth: ProceduralMouth | null = null
  private mouthMesh: THREE.Mesh | null = null
  private usesMorphMouth = false
  private readonly useVirtualRig: boolean

  private readonly morph: MorphRig = emptyMorphRig()
  private readonly morphTargetsInfo: { mesh: string; names: string[] }[] = []

  private mixer: THREE.AnimationMixer | null = null
  private readonly clips: THREE.AnimationClip[]

  private pose: Pose = { ...BASE_POSE }
  private targetPose: Pose = { ...BASE_POSE }
  private emotion: Emotion = 'neutral'
  private emotionShowUntil = -1
  private lastTime = 0
  private speaking = false
  private audioLevelTarget = 0
  private audioToneTarget = 0.5
  private level = 0
  private tone = 0.5
  private blinkStart = -1
  private nextBlinkAt = 2.2
  private blinkWeight = 0

  private readonly tmpEuler = new THREE.Euler()
  private readonly tmpQuat = new THREE.Quaternion()

  constructor(object: THREE.Object3D, animations: THREE.AnimationClip[], inspection: ModelInspection, options: AvatarOptions) {
    this.options = { ...options }
    this.clips = animations ?? []
    this.root = new THREE.Group()
    this.root.name = 'ModelAvatarRoot'
    this.normalizer.name = 'normalizer'
    this.attachRoot.name = 'attachRoot'
    this.root.add(this.normalizer)
    this.normalizer.add(this.attachRoot)
    this.attachRoot.add(object)
    this.root.updateMatrixWorld(true)

    // ── Bounds & normalization to height 2.6, feet at y=0, centered in X/Z ──
    const box = new THREE.Box3().setFromObject(object)
    if (box.isEmpty()) throw new Error('У модели пустые габариты — нечего отображать')
    const size = box.getSize(new THREE.Vector3())
    const center = box.getCenter(new THREE.Vector3())
    const height = Math.max(size.y, 1e-4)
    const minY = box.min.y
    const depth = Math.max(size.z, 1e-4)
    const targetHeight = 2.6
    const s0 = targetHeight / height
    this.normalizer.scale.setScalar(s0)
    this.normalizer.position.set(-center.x * s0, -minY * s0, -center.z * s0)
    this.root.updateMatrixWorld(true)

    // ── Collect meshes, stats & morph bindings ──
    const meshes: THREE.Mesh[] = []
    const skins: LoadedAvatarInfo['skins'] = []
    let hasSkeleton = false
    let vertexCount = 0
    let triangleCount = 0
    const seenMorphs = new Set<string>()
    object.traverse((child) => {
      if ((child as THREE.SkinnedMesh).isSkinnedMesh) hasSkeleton = true
      if ((child as THREE.Bone).isBone) hasSkeleton = true
      if (!(child as THREE.Mesh).isMesh) return
      const mesh = child as THREE.Mesh
      meshes.push(mesh)
      const pos = mesh.geometry.getAttribute('position')
      vertexCount += pos?.count ?? 0
      triangleCount += Math.round((mesh.geometry.index ? mesh.geometry.index.count : (pos?.count ?? 0)) / 3)
      const dict = mesh.morphTargetDictionary
      if (dict && mesh.morphTargetInfluences) {
        const names = Object.keys(dict)
        if (names.length) {
          seenMorphs.add(mesh.name || mesh.uuid)
          this.morphTargetsInfo.push({ mesh: mesh.name || mesh.uuid, names: [...names] })
        }
        for (const [targetName, index] of Object.entries(dict)) {
          this.bindMorph(targetName, { mesh, index })
        }
      }
    })
    if (hasSkeleton && inspection.skins.length) skins.push(...inspection.skins)

    // ── Virtual rig for static / morph-only models ──
    const isKosekiLike = meshes.some((m) => /bitmat|face_?gems|vong_?ngoc|dep_?bong|hairbang/i.test(m.name || ''))
    this.useVirtualRig = !hasSkeleton && meshes.length > 0 && meshes.length <= 400
    const notes: string[] = []

    if (this.useVirtualRig) {
      const neckY = minY + height * (isKosekiLike ? 0.827 : 0.83)
      const mouthLocal = new THREE.Vector3(
        center.x,
        minY + height * (isKosekiLike ? 0.855 : 0.85),
        isKosekiLike ? box.min.z + depth * 0.877 : box.max.z + depth * 0.012
      )
      const mouthWidth = height * (isKosekiLike ? 0.031 : 0.034)
      const mouthHeight = mouthWidth * 0.56

      this.headPivot = new THREE.Group()
      this.headPivot.name = 'virtualHeadPivot'
      this.headPivot.position.set(center.x, neckY, center.z)
      this.attachRoot.add(this.headPivot)
      this.headBasePos.copy(this.headPivot.position)
      this.root.updateMatrixWorld(true)

      this.mouth = new ProceduralMouth()
      this.mouthMesh = this.mouth.createMesh(mouthWidth, mouthHeight)
      this.mouthMesh.position.set(mouthLocal.x - center.x, mouthLocal.y - neckY, mouthLocal.z - center.z)
      this.headPivot.add(this.mouthMesh)
      this.mouthMesh.visible = false

      const crownPivot = new THREE.Vector3(center.x, minY + height * 0.94, center.z)
      const headNameRe = /hair(?:back|middle|front|bang|side)|eyeball|eyebag|face_?gems|bitmat|(^|\s)head(_|\d|\s|$)|(^|\s)teeth(_|\d|\s|$)/
      const skipHeadRe = /headphone|headset/i
      let headCount = 0
      let bodyCount = 0

      const snapshot = [...meshes]
      for (const mesh of snapshot) {
        // Multi-primitive glTF nodes become a Group (node name) with child meshes, so inspect the whole ancestry.
        const lineageParts: string[] = []
        let cursor: THREE.Object3D | null = mesh
        while (cursor && cursor !== object) {
          if (cursor.name) lineageParts.push(cursor.name)
          cursor = cursor.parent
        }
        if (!lineageParts.length && mesh.name) lineageParts.push(mesh.name)
        const lineage = lineageParts.join(' ').toLowerCase()
        this.root.updateMatrixWorld(true)
        const meshBox = new THREE.Box3().setFromObject(mesh)
        const worldCenter = meshBox.getCenter(new THREE.Vector3())
        const modelCenter = this.attachRoot.worldToLocal(worldCenter.clone())

        if (/wings?(_|\s|$)/.test(lineage) && !skipHeadRe.test(lineage)) {
          const pivot = this.makePivot(this.attachRoot, modelCenter, mesh)
          this.wingPivots.push({ pivot, baseQuat: pivot.quaternion.clone(), phase: this.wingPivots.length * 1.7 })
          bodyCount++
          continue
        }
        if (/chest_?gem/.test(lineage) && this.gemPivot === null) {
          const pivot = this.makePivot(this.attachRoot, modelCenter, mesh)
          this.gemPivot = { pivot, baseQuat: pivot.quaternion.clone(), phase: 0.4 }
          bodyCount++
          continue
        }
        const isHead = headNameRe.test(lineage) && !skipHeadRe.test(lineage)
        if (!isHead) {
          this.attachPreserving(this.attachRoot, mesh)
          bodyCount++
          continue
        }
        if (/eyeball/.test(lineage) && !this.eyePivot) {
          this.eyePivot = this.makePivot(this.headPivot, modelCenter, mesh)
        } else if (/hair(?:side|bang|front)/.test(lineage)) {
          const pivot = this.makePivot(this.headPivot, crownPivot, mesh)
          this.hairPivots.push({ pivot, baseQuat: pivot.quaternion.clone(), phase: this.hairPivots.length * 1.9 + 0.6 })
        } else {
          this.attachPreserving(this.headPivot, mesh)
        }
        headCount++
      }
      if (object.parent === this.attachRoot) this.attachRoot.remove(object)
      this.root.updateMatrixWorld(true)
      notes.push(`Процедурный виртуальный риг: голова (${headCount} меш.), тело (${bodyCount} меш.), волосы (${this.hairPivots.length}), крылья (${this.wingPivots.length}).`)
    } else if (this.clips.length) {
      this.mixer = new THREE.AnimationMixer(this.root)
      const clip = this.clips.find((c) => /idle|wait|breath|loop|stand/i.test(c.name)) ?? this.clips[0]
      try {
        this.mixer.clipAction(clip).play()
        notes.push(`Проигрывается встроенная анимация «${clip.name || 'clip'}».`)
      } catch (error) {
        notes.push(`Не удалось запустить встроенную анимацию: ${String(error)}`)
      }
    }

    this.usesMorphMouth = this.morph.mouthOpen.length > 0
    if (this.useVirtualRig && !this.usesMorphMouth && this.options.proceduralMouth) {
      notes.push('Липсинк: процедурный рот + наклоны головы и тела (blendshapes рта у модели отсутствуют).')
    } else if (!this.useVirtualRig) {
      notes.push('Модель со скелетом/анимациями: используется встроенная анимация и blendshapes, виртуальный риг не вмешивается в скелет.')
    }

    const animationsInfo = this.clips.map((c, i) => ({ name: c.name || `clip_${i + 1}`, duration: Number(c.duration.toFixed(3)), channels: c.tracks.length }))
    const morphTargets = this.morphTargetsInfo.length ? this.morphTargetsInfo : inspection.morphTargets
    this.info = {
      rigMode: this.useVirtualRig ? 'procedural-virtual-rig' : 'skeletal-morph',
      meshCount: meshes.length,
      vertexCount,
      triangleCount,
      skins,
      animations: animationsInfo,
      morphTargets,
      notes
    }
    void seenMorphs
    this.setEmotion('neutral')
    this.emotionShowUntil = -1
  }

  private bindMorph(targetName: string, binding: MorphBinding): void {
    const n = targetName.toLowerCase().trim()
    const add = (key: keyof MorphRig): void => {
      this.morph[key].push(binding)
    }
    if (/blink|eye.?close|fcl_all_close|まばたき|wink/.test(n) && !/happy|joy|fun|smile|squint/.test(n)) add('blink')
    if (/jaw.?open|mouth.?open|fcl_mth_a|^a+$|あ|mouthopen/.test(n)) add('mouthOpen')
    if (/mouth.?smile|mouthsmile|fcl_mth_(joy|fun)|^smile$|にっこり/.test(n)) add('mouthSmile')
    if (/mouth.?funnel|mouth.?pucker|mouthfunnel|mouthpucker|fcl_mth_o|^o+$|^oh$/.test(n)) add('mouthWide')
    if (/mouth.?o$|^o$|surprised.*mouth/.test(n)) add('mouthO')
    if (/eye.?smile|eyesmile|eye.?squint|eyesquint|fcl_eye_(joy|fun|happy)/.test(n)) add('joyEyes')
    if (/surpris|brow.?up|browinnerup|fcl_brw/.test(n)) add('surprise')
    if (/^sleep|sleepy|fcl_eye_relaxed|^relaxed/.test(n)) add('sleepy')
  }

  private attachPreserving(parent: THREE.Object3D, mesh: THREE.Mesh): void {
    this.root.updateMatrixWorld(true)
    parent.attach(mesh)
    this.root.updateMatrixWorld(true)
  }

  private makePivot(parent: THREE.Object3D, modelLocalPos: THREE.Vector3, mesh: THREE.Mesh): THREE.Group {
    this.root.updateMatrixWorld(true)
    const pivot = new THREE.Group()
    parent.add(pivot)
    const parentOrigin = parent === this.attachRoot ? new THREE.Vector3() : this.headPivot ? this.headPivot.position : new THREE.Vector3()
    pivot.position.copy(modelLocalPos).sub(parentOrigin)
    this.root.updateMatrixWorld(true)
    pivot.attach(mesh)
    this.root.updateMatrixWorld(true)
    return pivot
  }

  setEmotion(emotion: Emotion): void {
    this.emotion = emotion
    this.targetPose = { ...(EMOTION_POSES[emotion] ?? BASE_POSE) }
    this.emotionShowUntil = this.lastTime + (emotion === 'neutral' ? 0.4 : 3.4)
  }

  setSpeaking(speaking: boolean): void {
    this.speaking = speaking
    if (!speaking) this.audioLevelTarget = 0
  }

  setAudio(level: number, tone: number): void {
    this.audioLevelTarget = clamp(Number.isFinite(level) ? level : 0, 0, 1)
    this.audioToneTarget = clamp(Number.isFinite(tone) ? tone : 0.5, 0, 1)
  }

  setOptions(options: AvatarOptions): void {
    Object.assign(this.options, options)
    if (this.mouthMesh && !this.options.proceduralMouth) this.mouthMesh.visible = false
  }

  private setMorph(bindings: MorphBinding[], value: number): void {
    const v = clamp(value, 0, 1)
    for (const b of bindings) {
      const arr = b.mesh.morphTargetInfluences
      if (arr && b.index < arr.length) arr[b.index] = v
    }
  }

  update(dtRaw: number, time: number): void {
    const dt = clamp(dtRaw, 0, 0.1)
    this.lastTime = time
    const idle = this.options.idleAnimations ? 1 : 0

    if (this.mixer) this.mixer.update(dt)

    // Auto blink
    if (this.blinkStart < 0 && time >= this.nextBlinkAt) {
      this.blinkStart = time
      this.nextBlinkAt = time + 2.2 + Math.random() * 3.6
    }
    if (this.blinkStart >= 0) {
      const t = (time - this.blinkStart) / 0.16
      if (t >= 1) {
        this.blinkStart = -1
        this.blinkWeight = 0
      } else {
        this.blinkWeight = t < 0.36 ? t / 0.36 : t < 0.56 ? 1 : Math.max(0, 1 - (t - 0.56) / 0.44)
      }
    } else {
      this.blinkWeight = 0
    }

    // Audio smoothing (fast attack, slightly slower release so the mouth doesn't chatter).
    const attack = this.audioLevelTarget > this.level ? 24 : 13
    this.level = damp(this.level, this.audioLevelTarget, attack, dt)
    this.tone = damp(this.tone, this.audioToneTarget, 7, dt)
    if (!this.speaking) this.level = damp(this.level, 0, 16, dt)
    const level = clamp(this.level, 0, 1)

    // Emotion pose blending
    const p = this.pose
    const t = this.targetPose
    p.pitch = damp(p.pitch, t.pitch, 4.2, dt)
    p.yaw = damp(p.yaw, t.yaw, 4.2, dt)
    p.roll = damp(p.roll, t.roll, 4.2, dt)
    p.bounce = damp(p.bounce, t.bounce, 4.2, dt)
    p.bounceSpeed = damp(p.bounceSpeed, t.bounceSpeed, 4.2, dt)
    p.sway = damp(p.sway, t.sway, 4.2, dt)
    p.swaySpeed = damp(p.swaySpeed, t.swaySpeed, 4.2, dt)
    p.lift = damp(p.lift, t.lift, 4.2, dt)
    p.curve = damp(p.curve, t.curve, 5, dt)
    p.asym = damp(p.asym, t.asym, 5, dt)
    p.width = damp(p.width, t.width, 5, dt)
    p.eye = damp(p.eye, t.eye, 5, dt)
    p.gem = damp(p.gem, t.gem, 4, dt)

    // ── Root: breathing, bounce, sway ──
    const breath = 0.5 + 0.5 * Math.sin(time * 1.55)
    this.root.scale.set(1 + 0.0045 * breath * idle, 1 + 0.009 * breath * idle, 1 + 0.0045 * breath * idle)
    const bounce = Math.abs(Math.sin(time * p.bounceSpeed * 0.9)) * p.bounce * idle
    const talkBob = this.speaking ? 0.012 * level + 0.006 * level * Math.sin(time * 11.5) : 0
    this.root.position.y = p.lift + bounce + talkBob
    this.root.rotation.x = idle * 0.006 * Math.sin(time * 1.1 + 0.3)
    this.root.rotation.y = idle * p.sway * 0.7 * Math.sin(time * p.swaySpeed * 0.62 + 1.1) + (this.speaking ? 0.015 * level * Math.sin(time * 5.2) : 0)
    this.root.rotation.z = idle * p.sway * Math.sin(time * p.swaySpeed) + (this.speaking ? 0.008 * level * Math.sin(time * 8.3) : 0)

    // ── Head pivot ──
    if (this.headPivot) {
      const pitch =
        p.pitch +
        idle * (0.022 * Math.sin(time * 1.15 + 0.4) + 0.01 * Math.sin(time * 2.37)) +
        (this.speaking ? level * (-0.04 + 0.022 * Math.sin(time * 10.5)) : 0)
      const yaw =
        p.yaw +
        idle * (0.055 * Math.sin(time * 0.55 + 0.9) + 0.022 * Math.sin(time * 1.37)) +
        (this.speaking ? 0.03 * level * Math.sin(time * 6.8) : 0)
      const roll =
        p.roll +
        idle * 0.03 * Math.sin(time * 0.83 + 2.1) +
        (this.speaking ? 0.04 * level * (this.tone - 0.5) * Math.sin(time * 7.4) : 0)
      this.tmpEuler.set(pitch, yaw, roll, 'YXZ')
      this.tmpQuat.setFromEuler(this.tmpEuler)
      this.headPivot.position.copy(this.headBasePos)
      this.headPivot.position.y += idle * 0.008 * (breath - 0.5) * 0.4
      this.headPivot.quaternion.copy(this.tmpQuat)
    }

    // ── Hair & wings secondary motion ──
    for (const rec of this.hairPivots) {
      const x = idle * 0.024 * Math.sin(time * 1.45 + rec.phase) + (this.speaking ? 0.03 * level * Math.sin(time * 9 + rec.phase) : 0)
      const z = idle * 0.035 * Math.sin(time * 1.08 + rec.phase * 1.3) + (this.speaking ? 0.02 * level * Math.sin(time * 7.2 + rec.phase) : 0)
      this.tmpEuler.set(x, 0, z, 'XYZ')
      this.tmpQuat.setFromEuler(this.tmpEuler)
      rec.pivot.quaternion.copy(rec.baseQuat).multiply(this.tmpQuat)
    }
    for (const rec of this.wingPivots) {
      this.tmpEuler.set(0, idle * 0.2 * Math.sin(time * 2.5 + rec.phase), idle * 0.08 * Math.sin(time * 3.2 + rec.phase), 'XYZ')
      this.tmpQuat.setFromEuler(this.tmpEuler)
      rec.pivot.quaternion.copy(rec.baseQuat).multiply(this.tmpQuat)
    }
    if (this.gemPivot) {
      const scale = clamp(1 + 0.26 * level * (this.speaking ? 1 : 0.35) + 0.05 * Math.sin(time * 3 + this.gemPivot.phase) * idle + p.gem * 0.14, 0.72, 1.75)
      this.gemPivot.pivot.scale.setScalar(scale)
    }

    // ── Blink & eye squint ──
    if (this.eyePivot) {
      const scaleY = clamp(p.eye - 0.88 * this.blinkWeight, 0.07, 1.3)
      this.eyePivot.scale.set(1, scaleY, 1)
    }

    // ── Blendshapes ──
    const showingEmotion = time < this.emotionShowUntil && this.emotion !== 'neutral'
    const expressionWeight = showingEmotion || this.speaking ? 1 : 0.25
    this.setMorph(this.morph.blink, this.blinkWeight)
    this.setMorph(this.morph.mouthOpen, this.speaking ? Math.min(1, level * 1.15) : 0)
    this.setMorph(this.morph.mouthSmile, p.curve * 0.85 * expressionWeight)
    this.setMorph(this.morph.mouthWide, this.speaking ? clamp((this.tone - 0.45) * 1.1, 0, 0.7) : 0)
    this.setMorph(this.morph.mouthO, this.emotion === 'surprised' ? Math.max(0.35, level) * expressionWeight : 0)
    this.setMorph(this.morph.joyEyes, this.emotion === 'joy' ? 0.7 * expressionWeight : 0)
    this.setMorph(this.morph.surprise, this.emotion === 'surprised' ? 0.65 * expressionWeight : 0)
    this.setMorph(this.morph.sleepy, this.emotion === 'sleepy' ? 0.7 * expressionWeight : 0)

    // ── Procedural mouth for models without mouth blendshapes ──
    if (this.mouthMesh && this.mouth) {
      const allowed = this.options.proceduralMouth && !this.usesMorphMouth
      const speakingNow = this.speaking && level > 0.025
      const showEmotionMouth = showingEmotion && this.emotion !== 'neutral'
      const visible = allowed && (speakingNow || showEmotionMouth)
      if (visible) {
        let open = speakingNow ? level : 0
        if (this.emotion === 'surprised' && open < 0.16) open = 0.16
        if (this.emotion === 'sleepy' && !speakingNow) open = 0
        const width = p.width * (0.9 + 0.3 * this.tone)
        const shape: MouthShape = { visible: true, open, width, curve: p.curve, asym: p.asym }
        this.mouth.draw(shape)
      } else {
        this.mouth.draw({ visible: false, open: 0, width: p.width, curve: p.curve, asym: p.asym })
      }
      this.mouthMesh.visible = visible
    }
  }

  dispose(): void {
    if (this.mixer) {
      this.mixer.stopAllAction()
      this.mixer = null
    }
    const materials = new Set<THREE.Material>()
    const geometries = new Set<THREE.BufferGeometry>()
    const textures = new Set<THREE.Texture>()
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh) return
      if (mesh.geometry) geometries.add(mesh.geometry)
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const mat of mats) {
        if (!mat) continue
        materials.add(mat)
        for (const value of Object.values(mat)) {
          if (value && (value as THREE.Texture).isTexture) textures.add(value as THREE.Texture)
        }
      }
    })
    for (const t of textures) t.dispose()
    for (const m of materials) m.dispose()
    for (const g of geometries) g.dispose()
    this.mouth?.dispose()
    this.mouth = null
    this.mouthMesh = null
  }
}
