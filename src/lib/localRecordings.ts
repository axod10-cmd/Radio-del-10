import { DEFAULT_CHANNELS } from '../config/constants'
import type { Recording, Channel } from '../types/database'

const DB_NAME = 'radio10_recordings_db'
const STORE_NAME = 'recordings'
const DB_VERSION = 1

export interface LocalRecordingRecord {
  id: string
  broadcast_id: string | null
  program_id: string | null
  channel_id: string | null
  title: string
  description: string | null
  duration_seconds: number
  file_size_bytes: number | null
  mime_type: string
  blob: Blob | null
  external_url?: string | null
  is_published: boolean
  status: 'ready' | 'published'
  recorded_at: string
  published_at: string | null
  created_at: string
}

export interface RecordingWithChannel extends Recording {
  channel?: Channel
  isLocal?: boolean
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function inferFormat(mimeType?: string): string {
  if (!mimeType) return 'webm'
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3'
  if (mimeType.includes('wav')) return 'wav'
  if (mimeType.includes('ogg')) return 'ogg'
  if (mimeType.includes('mp4') || mimeType.includes('m4a') || mimeType.includes('aac')) return 'm4a'
  return 'webm'
}

function mapToRecordingWithChannel(rec: LocalRecordingRecord): RecordingWithChannel {
  const matchedChannel =
    DEFAULT_CHANNELS.find((c) => c.id === rec.channel_id || c.slug === rec.channel_id) ||
    DEFAULT_CHANNELS[0]

  const fileUrl = rec.blob ? URL.createObjectURL(rec.blob) : rec.external_url || null

  return {
    id: rec.id,
    broadcast_id: rec.broadcast_id,
    program_id: rec.program_id,
    channel_id: rec.channel_id,
    title: rec.title,
    description: rec.description,
    file_path: null,
    file_url: fileUrl,
    file_size_bytes: rec.file_size_bytes,
    duration_seconds: rec.duration_seconds,
    format: inferFormat(rec.mime_type),
    status: rec.status,
    is_published: rec.is_published,
    published_by: null,
    published_at: rec.published_at,
    recorded_at: rec.recorded_at,
    expires_at: null,
    consent_obtained: rec.is_published,
    created_at: rec.created_at,
    channel: matchedChannel,
    isLocal: true,
  }
}

export async function detectAudioDuration(fileOrUrl: File | Blob | string): Promise<number> {
  return new Promise((resolve) => {
    const isBlob = typeof fileOrUrl !== 'string'
    const src = isBlob ? URL.createObjectURL(fileOrUrl) : fileOrUrl
    const audio = new Audio()
    let settled = false

    const finish = (seconds: number) => {
      if (settled) return
      settled = true
      if (isBlob) URL.revokeObjectURL(src)
      resolve(Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0)
    }

    const timer = setTimeout(() => finish(0), 3000)

    audio.preload = 'metadata'
    audio.onloadedmetadata = () => {
      clearTimeout(timer)
      finish(audio.duration)
    }
    audio.onerror = () => {
      clearTimeout(timer)
      finish(0)
    }
    audio.src = src
  })
}

export async function saveLocalRecording(input: {
  broadcastId: string | null
  channelId: string | null
  title: string
  description?: string | null
  durationSeconds: number
  blob?: Blob | null
  externalUrl?: string | null
  isPublished?: boolean
  recordedAt?: string
}): Promise<RecordingWithChannel> {
  const now = new Date().toISOString()
  const isPublished = Boolean(input.isPublished)
  const record: LocalRecordingRecord = {
    id: `local-rec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    broadcast_id: input.broadcastId,
    program_id: null,
    channel_id: input.channelId,
    title: input.title || 'Transmisión Escolar en Vivo',
    description:
      input.description !== undefined
        ? input.description
        : 'Grabación automática realizada desde el Estudio de Transmisión.',
    duration_seconds: Math.max(0, Math.round(input.durationSeconds)),
    file_size_bytes: input.blob ? input.blob.size : null,
    mime_type: input.blob?.type || (input.externalUrl ? 'audio/mpeg' : 'audio/webm'),
    blob: input.blob || null,
    external_url: input.externalUrl || null,
    is_published: isPublished,
    status: isPublished ? 'published' : 'ready',
    recorded_at: input.recordedAt || now,
    published_at: isPublished ? now : null,
    created_at: now,
  }

  const db = await openDB()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(record)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  db.close()

  return mapToRecordingWithChannel(record)
}

export async function getLocalRecordings(onlyPublished = false): Promise<RecordingWithChannel[]> {
  try {
    const db = await openDB()
    const records = await new Promise<LocalRecordingRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).getAll()
      req.onsuccess = () => resolve(req.result || [])
      req.onerror = () => reject(req.error)
    })
    db.close()

    return records
      .filter((r) => (onlyPublished ? r.is_published && r.status === 'published' : true))
      .sort((a, b) => new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime())
      .map(mapToRecordingWithChannel)
  } catch (err) {
    console.warn('Could not read local recordings from IndexedDB:', err)
    return []
  }
}

export async function togglePublishLocalRecording(
  id: string,
  nextPublished: boolean
): Promise<boolean> {
  const db = await openDB()
  const updated = await new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const getReq = store.get(id)
    getReq.onsuccess = () => {
      const rec = getReq.result as LocalRecordingRecord | undefined
      if (!rec) {
        resolve(false)
        return
      }
      rec.is_published = nextPublished
      rec.status = nextPublished ? 'published' : 'ready'
      rec.published_at = nextPublished ? new Date().toISOString() : null
      store.put(rec)
    }
    tx.oncomplete = () => resolve(true)
    tx.onerror = () => reject(tx.error)
  })
  db.close()
  return updated
}

export async function deleteLocalRecording(id: string): Promise<void> {
  const db = await openDB()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  db.close()
}
