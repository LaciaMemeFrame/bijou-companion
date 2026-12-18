#!/usr/bin/env node
/**
 * Analyse a GLB / glTF model without a browser:
 * skeleton (skins/joints), animations, meshes, morph targets and materials.
 *
 * Usage: node scripts/inspect-model.mjs <path-to-model.glb|.gltf> [--json]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'

function readGlbJson(file) {
  const buf = readFileSync(file)
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('Not a GLB file (bad magic)')
  const version = buf.readUInt32LE(4)
  let offset = 12
  while (offset < buf.length) {
    const len = buf.readUInt32LE(offset)
    const type = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    if (type === 0x4e4f534a) {
      return { json: JSON.parse(buf.subarray(start, start + len).toString('utf8')), version, bytes: buf.length }
    }
    offset = start + len
  }
  throw new Error('GLB has no JSON chunk')
}

function flattenNodes(nodes = []) {
  const rows = []
  const visit = (index, depth, parent) => {
    const n = nodes[index] ?? {}
    rows.push({ index, depth, parent, name: n.name || `(node ${index})`, node: n })
    for (const child of n.children ?? []) visit(child, depth + 1, index)
  }
  const scenes = jsonScenes.get()
  for (const sceneIndex of scenes.length ? [0] : []) {
    for (const root of scenes[sceneIndex].nodes ?? []) visit(root, 0, null)
  }
  // Include orphan nodes that are not attached to the default scene.
  const seen = new Set(rows.map((r) => r.index))
  for (let i = 0; i < nodes.length; i++) if (!seen.has(i)) visit(i, 0, null)
  return rows
}

let jsonScenes = { get: () => [] }
let json
let meta

const args = process.argv.slice(2)
const jsonOut = args.includes('--json')
const outArg = args.find((a) => a.startsWith('--out='))
const fileArg = args.find((a) => !a.startsWith('--'))
if (!fileArg) {
  console.error('Usage: node scripts/inspect-model.mjs <model.glb|.gltf> [--json] [--out=report.json]')
  process.exit(2)
}
const file = resolve(fileArg)
const ext = extname(file).toLowerCase()

if (ext === '.glb') {
  const parsed = readGlbJson(file)
  json = parsed.json
  meta = { format: 'glb', version: parsed.version, bytes: parsed.bytes }
} else if (ext === '.gltf') {
  json = JSON.parse(readFileSync(file, 'utf8'))
  meta = { format: 'gltf', version: json.asset?.version, bytes: Buffer.byteLength(JSON.stringify(json)) }
} else if (ext === '.fbx') {
  console.log('FBX is binary/ASCII and is inspected inside the app with Three.js FBXLoader.')
  process.exit(0)
} else {
  throw new Error(`Unsupported model extension: ${ext}`)
}

jsonScenes = { get: () => json.scenes ?? [] }
const nodes = json.nodes ?? []
const flat = flattenNodes(nodes)
const nodeName = (index) => nodes[index]?.name || `(node ${index})`

const accessorCount = (index) => json.accessors?.[index]?.count ?? 0
const accessorMax = (index) => Math.max(...(json.accessors?.[index]?.max?.[0] ?? 0), 0)

const animations = (json.animations ?? []).map((anim, index) => {
  const paths = {}
  let duration = 0
  for (const ch of anim.channels ?? []) { paths[ch.target?.path || 'unknown'] = (paths[ch.target?.path || 'unknown'] ?? 0) + 1 }
  for (const s of anim.samplers ?? []) duration = Math.max(duration, accessorMax(s.input))
  return {
    index,
    name: anim.name || `(animation ${index})`,
    channels: anim.channels?.length ?? 0,
    samplers: anim.samplers?.length ?? 0,
    duration: Number(duration.toFixed(3)),
    paths,
  }
})

const skins = (json.skins ?? []).map((skin, index) => ({
  index,
  name: skin.name || `(skin ${index})`,
  skeleton: skin.skeleton != null ? nodeName(skin.skeleton) : null,
  jointCount: skin.joints?.length ?? 0,
  joints: (skin.joints ?? []).map((j) => nodeName(j)),
}))

const meshes = (json.meshes ?? []).map((mesh, index) => {
  const primitives = (mesh.primitives ?? []).map((p) => ({
    mode: p.mode ?? 4,
    material: p.material != null ? json.materials?.[p.material]?.name ?? `(material ${p.material})` : null,
    vertices: accessorCount(p.attributes?.POSITION),
    triangles: p.indices != null ? Math.round(accessorCount(p.indices) / 3) : Math.round(accessorCount(p.attributes?.POSITION) / 3),
    hasJoints: p.attributes?.JOINTS_0 != null,
    hasWeights: p.attributes?.WEIGHTS_0 != null,
    morphTargets: p.targets?.length ?? 0,
    attributes: Object.keys(p.attributes ?? {}),
  }))
  return {
    index,
    name: mesh.name || `(mesh ${index})`,
    weights: mesh.weights ?? null,
    extras: mesh.extras?.targetNames ?? null,
    targetNames: mesh.extras?.targetNames ?? [],
    primitives,
  }
})

const materials = (json.materials ?? []).map((m, index) => ({
  index,
  name: m.name || `(material ${index})`,
  alphaMode: m.alphaMode ?? 'OPAQUE',
  doubleSided: !!m.doubleSided,
  hasTexture: JSON.stringify(m.pbrMetallicRoughness ?? {}).includes('Texture') || m.normalTexture != null,
}))

const report = {
  file,
  fileName: basename(file),
  meta,
  asset: json.asset ?? {},
  extensionsUsed: json.extensionsUsed ?? [],
  extensionsRequired: json.extensionsRequired ?? [],
  counts: {
    scenes: json.scenes?.length ?? 0,
    nodes: nodes.length,
    meshes: meshes.length,
    materials: materials.length,
    textures: json.textures?.length ?? 0,
    images: json.images?.length ?? 0,
    skins: skins.length,
    animations: animations.length,
    cameras: json.cameras?.length ?? 0,
  },
  hierarchy: flat.map((r) => `${'  '.repeat(r.depth)}${r.name}${r.node.mesh != null ? ` [mesh ${r.node.mesh}]` : ''}${r.node.skin != null ? ` [skin ${r.node.skin}]` : ''}`),
  skins,
  animations,
  meshes,
  materials,
  images: (json.images ?? []).map((img, i) => ({ index: i, name: img.name ?? null, mimeType: img.mimeType ?? null, uri: img.uri ?? (img.bufferView != null ? '(embedded bufferView)' : null) })),
}

if (outArg) {
  const outFile = resolve(outArg.slice('--out='.length))
  writeFileSync(outFile, JSON.stringify(report, null, 2))
  console.log(`JSON report written: ${outFile}`)
}

if (jsonOut) {
  console.log(JSON.stringify(report, null, 2))
} else {
  const line = (s = '') => console.log(s)
  line(`Model: ${report.fileName} (${meta.format}, ${(meta.bytes / 1024 / 1024).toFixed(2)} MB)`)
  line(`Generator: ${report.asset.generator ?? 'unknown'} | glTF ${report.asset.version ?? '?'}`)
  line(`Extensions used: ${report.extensionsUsed.join(', ') || 'none'}`)
  line(`Extensions required: ${report.extensionsRequired.join(', ') || 'none'}`)
  line('')
  line(`Counts: nodes=${report.counts.nodes} meshes=${report.counts.meshes} materials=${report.counts.materials} textures=${report.counts.textures} skins=${report.counts.skins} animations=${report.counts.animations}`)
  line('')
  line('== Skins / joints ==')
  if (!skins.length) line('  (no skins)')
  for (const s of skins) {
    line(`  ${s.name}: ${s.jointCount} joints, skeleton=${s.skeleton}`)
    line(`    ${s.joints.join(', ')}`)
  }
  line('')
  line('== Animations ==')
  if (!animations.length) line('  (no animations)')
  for (const a of animations) line(`  ${a.name}: ${a.duration}s, ${a.channels} channels ${JSON.stringify(a.paths)}`)
  line('')
  line('== Meshes / morph targets ==')
  for (const m of meshes) {
    const targets = m.targetNames.length ? m.targetNames.join(', ') : (m.primitives.some((p) => p.morphTargets) ? `${m.primitives[0].morphTargets} unnamed targets` : 'none')
    const verts = m.primitives.reduce((n, p) => n + p.vertices, 0)
    const tris = m.primitives.reduce((n, p) => n + p.triangles, 0)
    const skinned = m.primitives.some((p) => p.hasJoints)
    line(`  ${m.name}: prims=${m.primitives.length} verts=${verts} tris=${tris} skinned=${skinned} morphs=${targets}`)
  }
  line('')
  line('== Materials ==')
  for (const m of materials) line(`  ${m.name}: alpha=${m.alphaMode} doubleSided=${m.doubleSided} textures=${m.hasTexture}`)
  line('')
  line('== Images ==')
  if (!report.images.length) line('  (no images)')
  for (const img of report.images) line(`  ${img.name ?? '(unnamed)'}: ${img.mimeType ?? '?'} ${img.uri ?? ''}`)
  line('')
  line('== Node hierarchy ==')
  for (const h of report.hierarchy) line(`  ${h}`)
}
