import { ApiError } from '@/libs/apiClient'

export function uploadIntakeFile({ file, clientUploadId, kind, durationMs, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const body = new FormData()

    body.append('file', file, file.name || 'upload')
    body.append('clientUploadId', clientUploadId)
    body.append('category', 'service_intake')
    body.append('kind', kind)
    if (durationMs != null) body.append('durationMs', String(durationMs))

    xhr.open('POST', '/api/v1/files/upload')
    xhr.withCredentials = true
    xhr.responseType = 'json'

    xhr.upload.onprogress = event => {
      if (event.lengthComputable && onProgress) onProgress(Math.round((event.loaded / event.total) * 100))
    }

    xhr.onload = () => {
      const json = xhr.response || {}

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(json.data)
        
return
      }

      const err = json.error || {}

      reject(new ApiError({
        code: err.code,
        message: err.message,
        details: err.details,
        requestId: err.requestId,
        status: xhr.status
      }))
    }

    xhr.onerror = () => reject(new Error('The upload failed. Retry this file.'))
    xhr.onabort = () => reject(new Error('The upload was cancelled.'))

    if (signal) {
      if (signal.aborted) {
        xhr.abort()
        
return
      }

      signal.addEventListener('abort', () => xhr.abort(), { once: true })
    }

    xhr.send(body)
  })
}
