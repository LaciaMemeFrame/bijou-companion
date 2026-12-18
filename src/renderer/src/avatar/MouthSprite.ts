import * as THREE from 'three'

export interface MouthShape {
  visible: boolean
  open: number
  width: number
  curve: number
  asym: number
}

/**
 * Procedural 2D mouth drawn on a canvas and mapped onto a plane attached to the head.
 * Used when the 3D model has no jaw/mouth blendshapes (Koseki Bijou SleepSuit GLB has none).
 */
export class ProceduralMouth {
  readonly texture: THREE.CanvasTexture
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private lastKey = ''
  private mesh: THREE.Mesh | null = null

  constructor() {
    this.canvas = document.createElement('canvas')
    this.canvas.width = 256
    this.canvas.height = 128
    this.ctx = this.canvas.getContext('2d') as CanvasRenderingContext2D
    this.texture = new THREE.CanvasTexture(this.canvas)
    this.texture.colorSpace = THREE.SRGBColorSpace
    this.texture.minFilter = THREE.LinearFilter
    this.texture.magFilter = THREE.LinearFilter
    this.texture.generateMipmaps = false
    this.draw({ visible: false, open: 0, width: 1, curve: 0.3, asym: 0 })
  }

  /** Creates the plane mesh sized in the model's local units. */
  createMesh(width: number, height: number): THREE.Mesh {
    if (this.mesh) return this.mesh
    const material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      toneMapped: false
    })
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material)
    mesh.name = 'procedural_mouth'
    mesh.renderOrder = 20
    mesh.frustumCulled = false
    this.mesh = mesh
    return mesh
  }

  dispose(): void {
    this.texture.dispose()
    if (this.mesh) {
      this.mesh.geometry.dispose()
      const mat = this.mesh.material as THREE.Material
      mat.dispose()
    }
  }

  draw(shape: MouthShape): void {
    const open = Math.max(0, Math.min(1, shape.open))
    const widthFactor = Math.max(0.5, Math.min(1.4, shape.width))
    const curve = Math.max(0, Math.min(1, shape.curve))
    const asym = Math.max(-1, Math.min(1, shape.asym))
    const key = `${shape.visible ? 1 : 0}|${open.toFixed(3)}|${widthFactor.toFixed(2)}|${curve.toFixed(2)}|${asym.toFixed(2)}`
    if (key === this.lastKey) return
    this.lastKey = key
    const ctx = this.ctx
    ctx.clearRect(0, 0, 256, 128)
    if (!shape.visible) {
      this.texture.needsUpdate = true
      return
    }
    const cx = 128
    const cy = 66
    const w = 48 + 36 * widthFactor + 10 * open
    const leftCornerY = cy + asym * 10 - curve * 7
    const rightCornerY = cy - asym * 10 - curve * 7
    const dark = '#341a33'

    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    if (open < 0.06) {
      // Closed lips: a single stylized curve.
      const ctrlY = cy + 22 * (0.5 - curve) + asym * 8
      ctx.beginPath()
      ctx.moveTo(cx - w * 0.86, leftCornerY)
      ctx.quadraticCurveTo(cx, ctrlY, cx + w * 0.86, rightCornerY)
      ctx.strokeStyle = dark
      ctx.lineWidth = 10
      ctx.stroke()
      this.texture.needsUpdate = true
      return
    }

    // Open mouth: rounded anime-style shape with tongue and a hint of teeth.
    const h = 16 + 88 * open
    ctx.beginPath()
    ctx.moveTo(cx - w, leftCornerY)
    ctx.quadraticCurveTo(cx, cy - h * 0.82 - curve * 6, cx + w, rightCornerY)
    ctx.quadraticCurveTo(cx + w * 0.74, cy + h * 0.62, cx, cy + h * 0.6)
    ctx.quadraticCurveTo(cx - w * 0.74, cy + h * 0.62, cx - w, leftCornerY)
    ctx.closePath()

    ctx.save()
    ctx.fillStyle = '#3d1b37'
    ctx.fill()
    ctx.clip()

    // Tongue
    ctx.beginPath()
    ctx.ellipse(cx, cy + h * 0.48, w * 0.58, h * 0.3, 0, 0, Math.PI * 2)
    ctx.fillStyle = '#ff8fa6'
    ctx.fill()
    ctx.beginPath()
    ctx.ellipse(cx, cy + h * 0.54, w * 0.36, h * 0.14, 0, 0, Math.PI * 2)
    ctx.fillStyle = '#ffb3c2'
    ctx.fill()

    // Upper teeth
    if (open > 0.28) {
      const teethH = Math.min(h * 0.22, 18)
      ctx.fillStyle = 'rgba(255, 250, 252, 0.95)'
      ctx.beginPath()
      ctx.roundRect(cx - w * 0.58, cy - h * 0.55, w * 1.16, teethH + h * 0.25, 9)
      ctx.fill()
    }
    ctx.restore()

    // Outline for crispness
    ctx.strokeStyle = dark
    ctx.lineWidth = 8
    ctx.stroke()
    this.texture.needsUpdate = true
  }
}
