#!/usr/bin/env node
/* Per-node geometry bounds and materials for a GLB (no external deps). */
import { readFileSync } from 'node:fs'
const file = process.argv[2]
if (!file) { console.error('usage: node inspect-geometry.mjs <model.glb>'); process.exit(2) }
const buf = readFileSync(file)
const jsonLen = buf.readUInt32LE(12)
const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'))
const nodes = json.nodes ?? []
const meshes = json.meshes ?? []
const mats = json.materials ?? []
const acc = json.accessors ?? []
const f = (n) => Number(n).toFixed(2)
const apply = (t, p) => {
  let [x, y, z] = p
  if (t?.rotation) {
    const [qx, qy, qz, qw] = t.rotation
    const ix = qw * x + qy * z - qz * y
    const iy = qw * y + qz * x - qx * z
    const iz = qw * z + qx * y - qy * x
    const iw = -qx * x - qy * y - qz * z
    x = ix * qw + iw * -qx + iy * -qz - iz * -qy
    y = iy * qw + iw * -qy + iz * -qx - ix * -qz
    z = iz * qw + iw * -qz + ix * -qy - iy * -qx
  }
  if (t?.scale) { x *= t.scale[0]; y *= t.scale[1]; z *= t.scale[2] }
  if (t?.translation) { x += t.translation[0]; y += t.translation[1]; z += t.translation[2] }
  return [x, y, z]
}
let gmin = [Infinity, Infinity, Infinity], gmax = [-Infinity, -Infinity, -Infinity]
const rows = []
for (const node of nodes) {
  if (node.mesh == null) continue
  const mesh = meshes[node.mesh]
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]
  const primMats = []
  for (const p of mesh.primitives ?? []) {
    const a = acc[p.attributes.POSITION]
    primMats.push(p.material != null ? mats[p.material]?.name : '-')
    for (const corner of [[a.min[0], a.min[1], a.min[2]], [a.max[0], a.max[1], a.max[2]], [a.min[0], a.min[1], a.max[2]], [a.max[0], a.min[1], a.min[2]], [a.min[0], a.max[1], a.min[2]], [a.max[0], a.min[1], a.max[2]], [a.min[0], a.max[1], a.max[2]], [a.max[0], a.max[1], a.min[2]]]) {
      const q = apply(node, corner)
      for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], q[i]); mx[i] = Math.max(mx[i], q[i]); gmin[i] = Math.min(gmin[i], q[i]); gmax[i] = Math.max(gmax[i], q[i]) }
    }
  }
  rows.push({ name: node.name, mesh: node.mesh, mats: [...new Set(primMats)].join('/'), tris: mesh.primitives.reduce((n, p) => n + (p.indices != null ? acc[p.indices].count / 3 : acc[p.attributes.POSITION].count / 3), 0), mn, mx, t: node.translation ?? null, r: node.rotation ?? null, s: node.scale ?? null })
}
console.log('name'.padEnd(18), 'tris'.padStart(6), 'materials'.padEnd(20), 'center(x,y,z)'.padEnd(24), 'size(x,y,z)'.padEnd(24), 'minY..maxY')
for (const r of rows.sort((a, b) => (a.mn[1] + a.mx[1]) - (b.mn[1] + b.mx[1]))) {
  const c = r.mn.map((v, i) => (v + r.mx[i]) / 2), s = r.mn.map((v, i) => r.mx[i] - v)
  console.log(r.name.padEnd(18), String(Math.round(r.tris)).padStart(6), r.mats.padEnd(20), `(${c.map(f).join(', ')})`.padEnd(24), `(${s.map(f).join(', ')})`.padEnd(24), `${f(r.mn[1])}..${f(r.mx[1])}`)
}
console.log('\nGlobal bounds:', gmin.map(f), '→', gmax.map(f), 'size:', gmax.map((v, i) => f(v - gmin[i])))
console.log('Node transforms:', rows.filter((r) => r.t || r.r || r.s).map((r) => `${r.name}: t=${JSON.stringify(r.t)} r=${JSON.stringify(r.r)} s=${JSON.stringify(r.s)}`).join(' | ') || 'none')
