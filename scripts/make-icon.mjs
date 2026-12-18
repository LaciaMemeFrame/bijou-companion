#!/usr/bin/env node
/** Generates build/icon.png (256), build/tray.png (32) and build/tray@2x.png (64) with zero dependencies. */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'build')
mkdirSync(outDir, { recursive: true })

function crc32(buf) {
  let c
  const table = crc32.table || (crc32.table = (() => {
    const t = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      t[n] = c >>> 0
    }
    return t
  })())
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

function encodePng(width, height, rgba) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

function insidePoly(x, y, pts) {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function sdRoundRect(x, y, hw, hh, r) {
  const qx = Math.abs(x) - hw + r
  const qy = Math.abs(y) - hh + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

const mix = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t))
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]

function sample(nx, ny) {
  // returns [r,g,b,a] in 0..255 or null
  // rounded square background
  if (sdRoundRect(nx, ny, 0.47, 0.47, 0.17) > 0) return null
  const t = (nx + ny + 1) / 2
  const c1 = hex('#6d5dfc'), c2 = hex('#37e0c8')
  let r = mix(c1[0], c2[0], t), g = mix(c1[1], c2[1], t), b = mix(c1[2], c2[2], t)
  // subtle vignette
  const dark = Math.min(1, Math.hypot(nx, ny) * 0.65)
  r *= 1 - 0.18 * dark; g *= 1 - 0.18 * dark; b *= 1 - 0.18 * dark

  // gem outline / body
  const gem = [[0, -0.50], [0.36, -0.10], [0, 0.50], [-0.36, -0.10]]
  const topL = [[0, -0.50], [0, -0.10], [-0.36, -0.10]]
  const topR = [[0, -0.50], [0.36, -0.10], [0, -0.10]]
  const botL = [[-0.36, -0.10], [0, -0.10], [0, 0.50]]
  const botR = [[0, -0.10], [0.36, -0.10], [0, 0.50]]
  if (insidePoly(nx, ny, gem)) {
    if (insidePoly(nx, ny, topL)) { r = 232; g = 246; b = 255 }
    else if (insidePoly(nx, ny, topR)) { r = 165; g = 243; b = 252 }
    else if (insidePoly(nx, ny, botL)) { r = 125; g = 211; b = 252 }
    else if (insidePoly(nx, ny, botR)) { r = 167; g = 139; b = 250 }
    // facet lines
    const near = (a, c, w) => Math.abs(a - c) < w
    if (near(nx, 0, 0.014) || near(ny, -0.10, 0.014)) { r *= 0.72; g *= 0.8; b *= 0.9 }
    // sleepy eyes
    for (const ex of [-0.105, 0.105]) {
      const dx = (nx - ex) / 0.046, dy = (ny + 0.045) / 0.07
      if (dx * dx + dy * dy < 1) { r = 31; g = 27; b = 58 }
      const hx = (nx - ex + 0.014) / 0.014, hy = (ny + 0.075) / 0.02
      if (hx * hx + hy * hy < 1) { r = 255; g = 255; b = 255 }
    }
    // tiny smile
    const mx = nx, my = ny - 0.08
    if (Math.abs(mx) < 0.06 && Math.abs(my - 0.035 * (1 - (mx * mx) / 0.0036)) < 0.013) { r = 31; g = 27; b = 58 }
  }
  // sparkle top-right
  const sx = nx - 0.29, sy = ny + 0.29
  if (Math.abs(sx) + Math.abs(sy) < 0.06) { r = 255; g = 255; b = 255 }
  return [r, g, b, 255]
}

function render(size) {
  const rgba = Buffer.alloc(size * size * 4)
  const ss = size <= 32 ? 3 : 2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const nx = ((x + (sx + 0.5) / ss) / size) * 2 - 1
        const ny = ((y + (sy + 0.5) / ss) / size) * 2 - 1
        const s = sample(nx, ny)
        if (s) { r += s[0] * s[3]; g += s[1] * s[3]; b += s[2] * s[3]; a += s[3] }
      }
      const n = ss * ss
      const idx = (y * size + x) * 4
      const alpha = a / n
      rgba[idx] = alpha > 0 ? Math.round(r / a) : 0
      rgba[idx + 1] = alpha > 0 ? Math.round(g / a) : 0
      rgba[idx + 2] = alpha > 0 ? Math.round(b / a) : 0
      rgba[idx + 3] = Math.round(alpha)
    }
  }
  return encodePng(size, size, rgba)
}

for (const [name, size] of [['icon.png', 256], ['tray.png', 32], ['tray@2x.png', 64]]) {
  const file = join(outDir, name)
  writeFileSync(file, render(size))
  console.log('wrote', file)
}
