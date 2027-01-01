import { ATTACHMENT_LIMITS, kindLimit } from '@vsp/shared'

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime'])
const AUDIO_TYPES = new Set(['audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac'])

const DOCUMENT_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
])

export function newLocalId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()

  return `att-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export function kindFromFile(file) {
  const name = (file.name || '').toLowerCase()
  const type = file.type || ''

  if (IMAGE_TYPES.has(type) || /\.(jpe?g|png|webp)$/.test(name)) return 'image'
  if (VIDEO_TYPES.has(type) || /\.(mp4|mov)$/.test(name)) return 'video'
  if (AUDIO_TYPES.has(type) || /\.(m4a|aac)$/.test(name) || (name.endsWith('.mp4') && type.startsWith('audio'))) return 'audio'
  if (DOCUMENT_TYPES.has(type) || /\.(pdf|docx|xlsx|pptx)$/.test(name)) return 'document'

  return null
}

export function acceptedTypes(kind) {
  if (kind === 'image') return 'image/jpeg,image/png,image/webp'
  if (kind === 'video') return 'video/mp4,video/quicktime,.mp4,.mov'
  if (kind === 'audio') return 'audio/mp4,audio/x-m4a,audio/aac,.m4a,.mp4'
  
return '.pdf,.docx,.xlsx,.pptx,application/pdf'
}

function countKind(attachments, kind) {
  return attachments.filter(item => item.kind === kind).length
}

function totalBytes(attachments) {
  return attachments.reduce((sum, item) => sum + (item.byteSize || 0), 0)
}

export function validateAttachmentSet(attachments, next) {
  const limit = kindLimit(next.kind)

  if (attachments.length + 1 > ATTACHMENT_LIMITS.combinedCount) {
    return `A service can have at most ${ATTACHMENT_LIMITS.combinedCount} attachments.`
  }

  if (countKind(attachments, next.kind) + 1 > limit.maxCount) {
    return `A service can have at most ${limit.maxCount} ${next.kind} attachments.`
  }

  if (next.byteSize > limit.maxBytes) {
    return next.kind === 'image'
      ? 'The image is larger than 900 KB.'
      : next.kind === 'video'
        ? 'The video is larger than 20 MB.'
        : next.kind === 'audio'
          ? 'The voice note is larger than 5 MB.'
          : 'The document is larger than 10 MB.'
  }

  if (totalBytes(attachments) + next.byteSize > ATTACHMENT_LIMITS.combinedBytes) {
    return 'Intake attachments exceed 50 MB.'
  }

  if (limit.maxDurationSec != null && next.durationMs != null && next.durationMs > limit.maxDurationSec * 1000) {
    return next.kind === 'video' ? 'The video is longer than 60 seconds.' : 'The voice note is longer than 3 minutes.'
  }

  return null
}

export async function compressImageIfNeeded(file) {
  if (!IMAGE_TYPES.has(file.type) || file.size <= ATTACHMENT_LIMITS.images.maxBytes) return file

  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, Math.sqrt(ATTACHMENT_LIMITS.images.maxBytes / file.size) * 0.95)

  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')

  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)

  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82))

  if (!blob) return file

  return new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' })
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function recordingMimeType() {
  if (typeof MediaRecorder === 'undefined') return null

  const candidates = ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'audio/aac']

  return candidates.find(type => MediaRecorder.isTypeSupported(type)) || null
}
