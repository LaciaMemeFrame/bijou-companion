import * as THREE from 'three'
import type { Emotion } from '@shared/types'
import { ProceduralMouth } from './MouthSprite'
import type { AvatarController, AvatarOptions, LoadedAvatarInfo } from './ModelAvatar'

interface FallbackPose {
  pitch: number
  roll: number
  yaw: number
  bounce: number
  bounceSpeed: number
  sway: number
  curve: number
  asym: number
  width: number
  eye: number
  gem: number
}

const BASE: FallbackPose = { pitch: 0, roll: 0, yaw: 0, bounce: 0.025, bounceSpeed: 2.1, sway: 0.03, curve: 0.3, asym: 0, width: 1, eye: 1, gem: 0 }

const POSES: Record<Emotion, FallbackPose> = {
  neutral: { ...BASE },
  joy: { pitch: -0.1, roll: 0.1, yaw: 0, bounce: 0.07, bounceSpeed: 3.6, sway: 0.05, curve: 0.95, asym: 0, width: 1.08, eye: 0.95, gem: 0.4 },
  sarcasm: { pitch: 0.04, roll: -0.12, yaw: 0.12, bounce: 0.02, bounceSpeed: 1.4, sway: 0.035, curve: 0.5, asym: 0.85, width: 0.95, eye: 0.75, gem: 0 },
  smirk: { pitch: 0, roll: 0.13, yaw: -0.1, bounce: 0.035, bounceSpeed: 2.2, sway: 0.04, curve: 0.68, asym: 0.75, width: 0.96, eye: 0.85, gem: 0.1 },
  surprised: { pitch: -0.14, roll: 0, yaw: 0, bounce: 0.085, bounceSpeed: 4.2, sway: 0.02, curve: 0.05, asym: 0, width: 0.62, eye: 1.18, gem: 0.55 },
  sleepy: { pitch: 0.16, roll: -0.14, yaw: 0, bounce: 0.012, bounceSpeed: 0.8, sway: 0.022, curve: 0.12, asym: 0.1, width: 0.78, eye: 0.55, gem: -0.1 }
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))
const damp = (c: number, t: number, l: number, dt: number): number => c + (t - c) * (1 - Math.exp(-l * dt))

function mat(color: string, options: { roughness?: number; metalness?: number; emissive?: string; emissiveIntensity?: number; transparent?: boolean; opacity?: number } = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: options.roughness ?? 0.55,
    metalness: options.metalness ?? 0.05,
    emissive: new THREE.Color(options.emissive ?? '#000000'),
    emissiveIntensity: options.emissiveIntensity ?? 0,
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1
  })
}

/**
 * Charming primitive-based placeholder shown when no 3D model file is present
 * (or when loading the model failed). It implements the same controller contract
 * as ModelAvatar, so voice / emotions / lipsync keep working out of the box.
 */
export class FallbackAvatar implements AvatarController {
  readonly root = new THREE.Group()
  readonly info: LoadedAvatarInfo
  private readonly options: AvatarOptions
  private readonly bodyGroup = new THREE.Group()
  private readonly headGroup = new THREE.Group()
  private readonly eyeGroups: THREE.Group[] = []
  private readonly wingPivots: { obj: THREE.Object3D; baseZ: number; phase: number }[] = []
  private readonly gem: THREE.Mesh
  private readonly mouth: ProceduralMouth
  private readonly mouthMesh: THREE.Mesh
  private readonly glow: THREE.PointLight

  private pose: FallbackPose = { ...BASE }
  private targetPose: FallbackPose = { ...BASE }
  private emotion: Emotion = 'neutral'
  private emotionShowUntil = -1
  private lastTime = 0
  private speaking = false
  private levelTarget = 0
  private toneTarget = 0.5
  private level = 0
  private tone = 0.5
  private blinkStart = -1
  private nextBlinkAt = 2
  private blink = 0

  constructor(options: AvatarOptions) {
    this.options = { ...options }
    this.root.name = 'FallbackAvatarRoot'
    this.root.add(this.bodyGroup)
    this.root.add(this.headGroup)
    this.headGroup.position.set(0, 1.56, 0)

    const skin = mat('#ffe3d3', { roughness: 0.65 })
    const hair = mat('#6f61ff', { roughness: 0.45, metalness: 0.15 })
    const hairLight = mat('#9a8cff', { roughness: 0.4, metalness: 0.15 })
    const dress = mat('#7c6cff', { roughness: 0.5, metalness: 0.1 })
    const mint = mat('#5fe6d8', { roughness: 0.4, metalness: 0.15, emissive: '#1b8f88', emissiveIntensity: 0.25 })
    const dark = mat('#2a2140', { roughness: 0.3 })

    const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, material)
      mesh.position.set(x, y, z)
      parent.add(mesh)
      return mesh
    }

    // ── Body (fallback coordinates, root ground at y=0) ──
    // legs & shoes
    for (const x of [-0.15, 0.15]) {
      add(this.bodyGroup, new THREE.CapsuleGeometry(0.065, 0.36, 6, 12), skin, x, 0.34, 0)
      const shoe = add(this.bodyGroup, new THREE.SphereGeometry(0.105, 18, 12), mint, x, 0.1, 0.035)
      shoe.scale.set(1, 0.75, 1.35)
    }
    // dress
    const dressMesh = add(this.bodyGroup, new THREE.ConeGeometry(0.5, 0.78, 32, 1, false), dress, 0, 0.95, 0)
    dressMesh.scale.z = 0.86
    const trim = add(this.bodyGroup, new THREE.TorusGeometry(0.455, 0.035, 10, 36), mint, 0, 0.6, 0)
    trim.rotation.x = Math.PI / 2
    trim.scale.y = 0.86
    // torso
    add(this.bodyGroup, new THREE.CapsuleGeometry(0.235, 0.3, 8, 20), mint, 0, 1.4, 0)
    // arms
    for (const side of [-1, 1]) {
      const arm = add(this.bodyGroup, new THREE.CapsuleGeometry(0.07, 0.34, 6, 12), skin, side * 0.38, 1.43, 0)
      arm.rotation.z = side * 0.75
      add(this.bodyGroup, new THREE.SphereGeometry(0.085, 14, 10), mint, side * 0.55, 1.24, 0)
    }
    // wings
    const wingMat = mat('#a5f3fc', { roughness: 0.3, metalness: 0.1, emissive: '#38bdf8', emissiveIntensity: 0.3, transparent: true, opacity: 0.8 })
    for (const side of [-1, 1]) {
      const wing = add(this.bodyGroup, new THREE.SphereGeometry(0.27, 20, 14), wingMat, side * 0.5, 1.42, -0.22)
      wing.scale.set(1.35, 0.72, 0.08)
      wing.rotation.z = side * 0.38
      this.wingPivots.push({ obj: wing, baseZ: wing.rotation.z, phase: side > 0 ? 0.8 : 0 })
    }
    // chest gem
    this.gem = add(this.bodyGroup, new THREE.OctahedronGeometry(0.085), mat('#6ff7ff', { roughness: 0.1, metalness: 0.3, emissive: '#3ad6ff', emissiveIntensity: 1.3 }), 0, 1.46, 0.235)
    this.glow = new THREE.PointLight('#5fe6ff', 0.5, 2.2)
    this.glow.position.set(0, 1.5, 0.5)
    this.bodyGroup.add(this.glow)

    // ── Head group (origin at neck, y=1.56 in root) ──
    const headY = 0.36
    add(this.headGroup, new THREE.SphereGeometry(0.43, 32, 24), skin, 0, headY, 0)
    const hairCap = add(this.headGroup, new THREE.SphereGeometry(0.465, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.64), hair, 0, headY + 0.055, -0.055)
    hairCap.rotation.x = -0.12
    // bangs
    for (const [x, y, z, s] of [
      [-0.22, headY + 0.29, 0.27, 0.19],
      [0, headY + 0.33, 0.31, 0.2],
      [0.22, headY + 0.29, 0.27, 0.19]
    ] as const) {
      const bang = add(this.headGroup, new THREE.SphereGeometry(s, 16, 12), hairLight, x, y, z)
      bang.scale.set(1, 0.82, 0.62)
    }
    // bun + back hair
    for (const side of [-1, 1]) {
      add(this.headGroup, new THREE.SphereGeometry(0.17, 18, 14), hairLight, side * 0.38, headY + 0.4, -0.06)
      add(this.headGroup, new THREE.SphereGeometry(0.055, 10, 8), mat('#6ff7ff', { emissive: '#3ad6ff', emissiveIntensity: 0.9 }), side * 0.47, headY + 0.4, 0.02)
    }
    const backHair = add(this.headGroup, new THREE.SphereGeometry(0.38, 24, 18), hair, 0, headY - 0.12, -0.18)
    backHair.scale.set(1.05, 1.15, 0.75)
    // crown gem
    const crownGem = add(this.headGroup, new THREE.OctahedronGeometry(0.085), mat('#7ef9ff', { roughness: 0.1, metalness: 0.35, emissive: '#3ad6ff', emissiveIntensity: 1.2 }), 0, headY + 0.56, 0.02)
    crownGem.rotation.y = 0.4

    // eyes
    for (const x of [-0.155, 0.155]) {
      const eye = new THREE.Group()
      eye.position.set(x, headY + 0.045, 0.385)
      const iris = new THREE.Mesh(new THREE.SphereGeometry(0.075, 18, 14), dark)
      iris.scale.set(0.82, 1.18, 0.32)
      eye.add(iris)
      const shine = new THREE.Mesh(new THREE.SphereGeometry(0.023, 10, 8), mat('#ffffff', { emissive: '#ffffff', emissiveIntensity: 0.6 }))
      shine.position.set(-0.022, 0.04, 0.02)
      shine.scale.set(1, 1.2, 0.5)
      eye.add(shine)
      this.headGroup.add(eye)
      this.eyeGroups.push(eye)
    }
    // cheeks
    const cheekMat = new THREE.MeshBasicMaterial({ color: '#ff9fb5', transparent: true, opacity: 0.45 })
    for (const x of [-0.27, 0.27]) {
      const cheek = add(this.headGroup, new THREE.CircleGeometry(0.052, 18), cheekMat, x, headY - 0.09, 0.392)
      cheek.rotation.y = x > 0 ? -0.3 : 0.3
    }

    // procedural mouth
    this.mouth = new ProceduralMouth()
    this.mouthMesh = this.mouth.createMesh(0.22, 0.123)
    this.mouthMesh.position.set(0, headY - 0.15, 0.428)
    this.headGroup.add(this.mouthMesh)
    this.mouthMesh.visible = false

    // data for disposal & info
    let meshCount = 0
    let vertexCount = 0
    let triangleCount = 0
    const geometries = new Set<THREE.BufferGeometry>()
    this.root.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      meshCount++
      geometries.add(m.geometry)
      const pos = m.geometry.getAttribute('position')
      vertexCount += pos?.count ?? 0
      triangleCount += Math.round(((m.geometry.index ? m.geometry.index.count : pos?.count ?? 0) as number) / 3)
    })
    this.info = {
      rigMode: 'procedural-virtual-rig',
      meshCount,
      vertexCount,
      triangleCount,
      skins: [],
      animations: [],
      morphTargets: [],
      notes: ['Процедурная заглушка-компаньон: реальная 3D-модель не найдена или не загрузилась. Положите .glb в assets/model/ или укажите путь в настройках.']
    }
    void geometries
  }

  setEmotion(emotion: Emotion): void {
    this.emotion = emotion
    this.targetPose = { ...(POSES[emotion] ?? BASE) }
    this.emotionShowUntil = this.lastTime + (emotion === 'neutral' ? 0.4 : 3.4)
  }

  setSpeaking(speaking: boolean): void {
    this.speaking = speaking
    if (!speaking) this.levelTarget = 0
  }

  setAudio(level: number, tone: number): void {
    this.levelTarget = clamp(Number.isFinite(level) ? level : 0, 0, 1)
    this.toneTarget = clamp(Number.isFinite(tone) ? tone : 0.5, 0, 1)
  }

  setOptions(options: AvatarOptions): void {
    Object.assign(this.options, options)
    if (this.mouthMesh && !this.options.proceduralMouth) this.mouthMesh.visible = false
  }

  update(dtRaw: number, time: number): void {
    const dt = clamp(dtRaw, 0, 0.1)
    this.lastTime = time
    const idle = this.options.idleAnimations ? 1 : 0

    if (this.blinkStart < 0 && time >= this.nextBlinkAt) {
      this.blinkStart = time
      this.nextBlinkAt = time + 2.1 + Math.random() * 3.2
    }
    if (this.blinkStart >= 0) {
      const t = (time - this.blinkStart) / 0.17
      if (t >= 1) {
        this.blinkStart = -1
        this.blink = 0
      } else this.blink = t < 0.4 ? t / 0.4 : t < 0.6 ? 1 : Math.max(0, 1 - (t - 0.6) / 0.4)
    } else this.blink = 0

    this.level = damp(this.level, this.levelTarget, this.levelTarget > this.level ? 24 : 13, dt)
    if (!this.speaking) this.level = damp(this.level, 0, 16, dt)
    const level = clamp(this.level, 0, 1)
    this.tone = damp(this.tone, this.toneTarget, 7, dt)

    const p = this.pose
    const t = this.targetPose
    p.pitch = damp(p.pitch, t.pitch, 4.5, dt)
    p.roll = damp(p.roll, t.roll, 4.5, dt)
    p.yaw = damp(p.yaw, t.yaw, 4.5, dt)
    p.bounce = damp(p.bounce, t.bounce, 4.5, dt)
    p.bounceSpeed = damp(p.bounceSpeed, t.bounceSpeed, 4.5, dt)
    p.sway = damp(p.sway, t.sway, 4.5, dt)
    p.curve = damp(p.curve, t.curve, 5, dt)
    p.asym = damp(p.asym, t.asym, 5, dt)
    p.width = damp(p.width, t.width, 5, dt)
    p.eye = damp(p.eye, t.eye, 5, dt)
    p.gem = damp(p.gem, t.gem, 4, dt)

    // Body float: gentle hover (it's a fairy, after all)
    const breath = 0.5 + 0.5 * Math.sin(time * 1.8)
    const hover = idle * (0.07 + 0.035 * Math.sin(time * 1.7)) + (this.speaking ? level * 0.035 + 0.012 * level * Math.sin(time * 11) : 0)
    this.bodyGroup.position.y = hover - 0.07 * (1 - idle)
    this.bodyGroup.rotation.z = idle * p.sway * Math.sin(time * 1.25) + (this.speaking ? 0.012 * level * Math.sin(time * 7.5) : 0)
    this.bodyGroup.rotation.y = idle * p.sway * 0.6 * Math.sin(time * 0.8 + 0.8)
    this.bodyGroup.scale.set(1 + 0.006 * breath * idle, 1 + 0.012 * breath * idle, 1 + 0.006 * breath * idle)

    this.headGroup.position.y = 1.56 + hover
    this.headGroup.rotation.set(
      p.pitch + idle * (0.03 * Math.sin(time * 1.1 + 0.4) + 0.012 * Math.sin(time * 2.3)) + (this.speaking ? level * (-0.055 + 0.025 * Math.sin(time * 10)) : 0),
      p.yaw + idle * 0.07 * Math.sin(time * 0.55 + 0.7) + (this.speaking ? 0.035 * level * Math.sin(time * 6.5) : 0),
      p.roll + idle * 0.04 * Math.sin(time * 0.85 + 1.7) + (this.speaking ? 0.04 * level * (this.tone - 0.5) * Math.sin(time * 7.2) : 0)
    )

    for (const wing of this.wingPivots) {
      wing.obj.rotation.z = wing.baseZ + idle * 0.22 * Math.sin(time * 4.2 + wing.phase) + (this.speaking ? 0.08 * level * Math.sin(time * 12 + wing.phase) : 0)
    }
    const gemScale = clamp(1 + 0.24 * level * (this.speaking ? 1 : 0.4) + 0.06 * Math.sin(time * 3.2) * idle + p.gem * 0.16, 0.75, 1.8)
    this.gem.scale.setScalar(gemScale)
    this.gem.rotation.y = time * 0.7
    this.glow.intensity = 0.45 + 0.25 * breath + 0.9 * level * (this.speaking ? 1 : 0.25) + p.gem * 0.3

    const eyeScale = clamp(p.eye - 0.9 * this.blink, 0.06, 1.3)
    for (const eye of this.eyeGroups) eye.scale.set(1, eyeScale, 1)

    const showingEmotion = time < this.emotionShowUntil && this.emotion !== 'neutral'
    const speakingNow = this.speaking && level > 0.025
    const visible = Boolean(this.options.proceduralMouth) && (speakingNow || showingEmotion)
    if (visible) {
      let open = speakingNow ? level : 0
      if (this.emotion === 'surprised' && open < 0.18) open = 0.18
      if (this.emotion === 'sleepy' && !speakingNow) open = 0
      this.mouth.draw({ visible: true, open, width: p.width * (0.9 + 0.3 * this.tone), curve: p.curve, asym: p.asym })
    } else {
      this.mouth.draw({ visible: false, open: 0, width: p.width, curve: p.curve, asym: p.asym })
    }
    this.mouthMesh.visible = visible
    this.mouthMesh.position.z = 0.428 + level * 0.004
  }

  dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    this.root.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      geometries.add(m.geometry)
      const mats = Array.isArray(m.material) ? m.material : [m.material]
      for (const material of mats) if (material) materials.add(material)
    })
    for (const g of geometries) g.dispose()
    for (const m of materials) m.dispose()
    this.mouth.dispose()
  }
}
