import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, resolve, sep } from 'node:path'
import type { ModelInspection, ModelPayload, ModelResource } from '@shared/types'
import { resolveModelPath } from './paths'

interface GltfJson {
  asset?: { version?: string; generator?: string }
  scenes?: { nodes?: number[] }[]
  nodes?: { name?: string; mesh?: number; skin?: number; children?: number[] }[]
  meshes?: {
    name?: string
    extras?: { targetNames?: string[] }
    primitives?: {
      attributes?: Record<string, number>
      indices?: number
      material?: number
      targets?: unknown[]
      extras?: { targetNames?: string[] }
    }[]
  }[]
  materials?: { name?: string }[]
  textures?: unknown[]
  accessors?: { count?: number; max?: number[] }[]
  skins?: { name?: string; joints?: number[]; skeleton?: number }[]
  animations?: {
    name?: string
    channels?: { target?: { path?: string; node?: number } }[]
    samplers?: { input?: number }[]
  }[]
}

const KOSEKI_LICENSE = 'CC BY 4.0 — «Koseki Bijou SleepSuit» by datavuis (Sketchfab)'
const KOSEKI_SOURCE = 'https://sketchfab.com/3d-models/koseki-bijou-sleepsuit-cbfdb0fdc2574b4d9f249bef30b5e7ad'

function emptyInspection(path: string | null, error: string | null): ModelInspection {
  return {
    found: false,
    path,
    fileName: path ? basename(path) : null,
    format: path ? extname(path).slice(1).toLowerCase() : null,
    bytes: 0,
    error,
    nodeCount: 0,
    meshCount: 0,
    materialCount: 0,
    textureCount: 0,
    triangleCount: 0,
    vertexCount: 0,
    skins: [],
    animations: [],
    morphTargets: [],
    meshNames: [],
    rigMode: 'unknown',
    bounds: null,
    notes: [],
    license: null,
    attribution: null
  }
}

function parseGlbJson(file: string): GltfJson {
  const buf = readFileSync(file)
  if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46546c67) throw new Error('Файл не является корректным GLB')
  let offset = 12
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32LE(offset)
    const type = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    if (type === 0x4e4f534a) return JSON.parse(buf.subarray(start, start + len).toString('utf8')) as GltfJson
    offset = start + len
  }
  throw new Error('В GLB нет JSON-чанка')
}

function nodeName(json: GltfJson, index: number | undefined): string {
  if (index == null) return '(?)'
  return json.nodes?.[index]?.name || `node_${index}`
}

function inspectGltf(json: GltfJson, file: string, bytes: number, format: string): ModelInspection {
  const nodes = json.nodes ?? []
  const meshes = json.meshes ?? []
  const accessors = json.accessors ?? []
  let triangleCount = 0
  let vertexCount = 0
  for (const mesh of meshes) {
    for (const p of mesh.primitives ?? []) {
      const posCount = accessors[p.attributes?.POSITION ?? -1]?.count ?? 0
      vertexCount += posCount
      const idxCount = p.indices != null ? accessors[p.indices]?.count ?? 0 : posCount
      triangleCount += Math.floor(idxCount / 3)
    }
  }

  const morphTargets: { mesh: string; names: string[] }[] = []
  let anyMorphs = false
  meshes.forEach((mesh, mi) => {
    const names = mesh.extras?.targetNames ?? mesh.primitives?.find((p) => p.extras?.targetNames)?.extras?.targetNames
    const targetCount = Math.max(0, ...(mesh.primitives ?? []).map((p) => p.targets?.length ?? 0))
    if (targetCount > 0) anyMorphs = true
    if (names?.length) morphTargets.push({ mesh: mesh.name || `mesh_${mi}`, names })
    else if (targetCount > 0) morphTargets.push({ mesh: mesh.name || `mesh_${mi}`, names: Array.from({ length: targetCount }, (_, i) => `target_${i + 1}`) })
  })

  const skins = (json.skins ?? []).map((s, i) => ({
    name: s.name || `skin_${i}`,
    jointCount: s.joints?.length ?? 0,
    joints: (s.joints ?? []).map((j) => nodeName(json, j))
  }))

  const animations = (json.animations ?? []).map((a, i) => {
    let duration = 0
    for (const sampler of a.samplers ?? []) {
      const max = accessors[sampler.input ?? -1]?.max
      if (max && typeof max[0] === 'number') duration = Math.max(duration, max[0])
    }
    return { name: a.name || `animation_${i + 1}`, duration: Number(duration.toFixed(3)), channels: a.channels?.length ?? 0 }
  })

  const meshNames = nodes.filter((n) => n.mesh != null).map((n, i) => n.name || meshes[n.mesh as number]?.name || `node_${i}`)
  const hasSkeleton = skins.some((s) => s.jointCount > 0)
  const rigMode: ModelInspection['rigMode'] = hasSkeleton || anyMorphs || animations.length > 0 ? 'skeletal-morph' : 'procedural-virtual-rig'
  const lower = basename(file).toLowerCase()
  const isKoseki = lower.includes('koseki') || lower.includes('bijou') || lower.includes('sleepsuit')
  const notes: string[] = []
  if (!hasSkeleton && !anyMorphs && animations.length === 0) {
    notes.push('Скелет, морф-таргеты и анимации не найдены — включён процедурный виртуальный риг (голова, волосы, тело, дыхание, липсинк).')
  }
  if (skins.length && !anyMorphs) notes.push('Есть скелет, но нет лицевых blendshapes — липсинк и эмоции будут частично процедурными.')
  if (!hasSkeleton && anyMorphs) notes.push('Морф-таргеты найдены, скелета нет — мимика через blendshapes, тело через процедурную анимацию.')
  if (format === 'glb') notes.push('Текстуры встроены в GLB; отдельные PNG из архива Sketchfab не требуются.')

  // Rough bounds from POSITION accessors of primitives (node transforms are usually identity in Sketchfab exports).
  let min: [number, number, number] | null = null
  let max: [number, number, number] | null = null
  for (const mesh of meshes) {
    for (const p of mesh.primitives ?? []) {
      const acc = accessors[p.attributes?.POSITION ?? -1] as { min?: number[]; max?: number[] } | undefined
      if (!acc?.min || !acc?.max) continue
      if (!min || !max) {
        min = [acc.min[0], acc.min[1], acc.min[2]]
        max = [acc.max[0], acc.max[1], acc.max[2]]
      } else {
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], acc.min[k])
          max[k] = Math.max(max[k], acc.max[k])
        }
      }
    }
  }

  return {
    found: true,
    path: file,
    fileName: basename(file),
    format,
    bytes,
    error: null,
    nodeCount: nodes.length,
    meshCount: meshes.length,
    materialCount: json.materials?.length ?? 0,
    textureCount: json.textures?.length ?? 0,
    triangleCount,
    vertexCount,
    skins,
    animations,
    morphTargets,
    meshNames,
    rigMode,
    bounds: min && max ? { min, max } : null,
    notes,
    license: isKoseki ? KOSEKI_LICENSE : null,
    attribution: isKoseki ? KOSEKI_SOURCE : null
  }
}

export function inspectModel(path: string | null): ModelInspection {
  if (!path) {
    const insp = emptyInspection(null, 'Модель не найдена. Скачайте Koseki Bijou SleepSuit (.glb) в assets/model/ или укажите путь в настройках.')
    insp.notes.push('Пока используется процедурная заглушка-компаньон.')
    return insp
  }
  try {
    const st = statSync(path)
    const ext = extname(path).toLowerCase()
    const bytes = st.size
    if (ext === '.glb' || ext === '.vrm') {
      const json = parseGlbJson(path)
      return inspectGltf(json, path, bytes, ext === '.vrm' ? 'vrm' : 'glb')
    }
    if (ext === '.gltf') {
      const json = JSON.parse(readFileSync(path, 'utf8')) as GltfJson
      return inspectGltf(json, path, bytes, 'gltf')
    }
    if (ext === '.fbx') {
      const insp = emptyInspection(path, null)
      insp.found = true
      insp.bytes = bytes
      insp.format = 'fbx'
      insp.rigMode = 'unknown'
      insp.notes.push('FBX разбирается рендерером после загрузки. Для точного отчёта о костях и blendshapes предпочтительнее .glb.')
      const lower = basename(path).toLowerCase()
      if (lower.includes('koseki') || lower.includes('bijou') || lower.includes('sleepsuit')) {
        insp.license = KOSEKI_LICENSE
        insp.attribution = KOSEKI_SOURCE
      }
      return insp
    }
    return emptyInspection(path, `Неподдерживаемый формат модели: ${ext}`)
  } catch (error) {
    return emptyInspection(path, error instanceof Error ? error.message : String(error))
  }
}

export function inspectConfiguredModel(configuredPath: string): ModelInspection {
  return inspectModel(resolveModelPath(configuredPath))
}

export function buildModelPayload(configuredPath: string): ModelPayload {
  const path = resolveModelPath(configuredPath)
  const inspection = inspectModel(path)
  if (!path || !inspection.found) return { ok: false, error: inspection.error || 'Модель не найдена', inspection }
  try {
    const ext = extname(path).toLowerCase()
    if (ext === '.gltf') {
      return buildGltfPayload(path, inspection)
    }
    const data = new Uint8Array(readFileSync(path))
    const format = ext === '.fbx' ? 'fbx' : 'glb'
    return { ok: true, format, fileName: basename(path), data, inspection }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), inspection }
  }
}

const MIME_BY_EXT: Record<string, string> = {
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ktx2': 'image/ktx2',
  '.basis': 'application/octet-stream'
}

/**
 * .gltf is JSON with external buffers/images. We read those files in main (restricted to the model's
 * directory) and hand them to the renderer as blob resources, so no file:// fetch is needed.
 */
function buildGltfPayload(file: string, inspection: ModelInspection): ModelPayload {
  const raw = readFileSync(file, 'utf8')
  const json = JSON.parse(raw) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] }
  const baseDir = dirname(file)
  const baseWithSep = baseDir.endsWith(sep) ? baseDir : baseDir + sep
  const uris = new Set<string>()
  for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    const uri = item?.uri
    if (!uri || uri.startsWith('data:')) continue
    if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) continue // http(s)/blob resources are left to the loader
    uris.add(uri)
  }
  const resources: ModelResource[] = []
  for (const uri of uris) {
    let rel: string
    try {
      rel = decodeURIComponent(uri.split(/[?#]/)[0])
    } catch {
      rel = uri.split(/[?#]/)[0]
    }
    const target = resolve(baseDir, rel)
    if (!target.startsWith(baseWithSep) && target !== baseDir) {
      return { ok: false, error: `Ресурс .gltf выходит за пределы папки модели: ${uri}`, inspection }
    }
    try {
      const st = statSync(target)
      if (!st.isFile()) throw new Error('не файл')
      if (st.size > 200 * 1024 * 1024) throw new Error('файл больше 200 МБ')
      resources.push({
        uri,
        data: new Uint8Array(readFileSync(target)),
        mime: MIME_BY_EXT[extname(target).toLowerCase()] ?? 'application/octet-stream'
      })
    } catch (error) {
      return {
        ok: false,
        error: `Не удалось прочитать внешний ресурс .gltf «${uri}»: ${error instanceof Error ? error.message : String(error)}`,
        inspection
      }
    }
  }
  return {
    ok: true,
    format: 'gltf',
    fileName: basename(file),
    data: new Uint8Array(Buffer.from(raw, 'utf8')),
    resources,
    inspection
  }
}
