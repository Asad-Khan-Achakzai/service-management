'use client'

import { useEffect, useState } from 'react'
import Avatar from '@mui/material/Avatar'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import LinearProgress from '@mui/material/LinearProgress'
import Typography from '@mui/material/Typography'
import { api } from '@/libs/apiClient'

export function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return parts.slice(0, 2).map(part => part[0]?.toUpperCase() || '').join('')
}

export function EmployeeAvatar({ name, photoAttachmentId, size = 36 }) {
  const [url, setUrl] = useState(null)

  useEffect(() => {
    let cancelled = false
    let objectUrl = null
    setUrl(null)
    if (!photoAttachmentId) return undefined

    fetch(`/api/v1/files/${photoAttachmentId}`, { credentials: 'include' })
      .then(response => {
        if (!response.ok) throw new Error('Photo unavailable')
        return response.blob()
      })
      .then(blob => {
        objectUrl = URL.createObjectURL(blob)
        if (!cancelled) setUrl(objectUrl)
      })
      .catch(() => {
        if (!cancelled) setUrl(null)
      })

    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [photoAttachmentId])

  return (
    <Avatar alt={name || 'Employee'} src={url || undefined} sx={{ width: size, height: size, fontSize: size * 0.38 }}>
      {initialsOf(name)}
    </Avatar>
  )
}

export async function squareJpeg(file) {
  const bitmap = await createImageBitmap(file)
  const side = Math.min(bitmap.width, bitmap.height)
  const sx = Math.floor((bitmap.width - side) / 2)
  const sy = Math.floor((bitmap.height - side) / 2)
  const canvas = document.createElement('canvas')
  const target = Math.min(512, side)
  canvas.width = target
  canvas.height = target
  const context = canvas.getContext('2d')
  context.drawImage(bitmap, sx, sy, side, side, 0, 0, target, target)
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82))
  if (!blob) throw new Error('The photo could not be prepared.')
  if (blob.size > 900_000) throw new Error('The photo is still larger than 900 KB after resize.')
  const buffer = await blob.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const value of bytes) binary += String.fromCharCode(value)
  return btoa(binary)
}

export function EmployeePhotoEditor({ employeeId, name, photoAttachmentId, canEdit, onChanged }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pendingFile, setPendingFile] = useState(null)
  const [currentId, setCurrentId] = useState(photoAttachmentId || null)

  useEffect(() => {
    setCurrentId(photoAttachmentId || null)
  }, [photoAttachmentId])

  async function upload(file) {
    setPendingFile(file)
    setBusy(true)
    setError('')
    try {
      const dataBase64 = await squareJpeg(file)
      const uploaded = await api.post('/files', { mime: 'image/jpeg', dataBase64, category: 'profile' })
      const path = employeeId ? `/employees/${employeeId}/photo` : '/me/photo'
      const saved = await api.post(path, { attachmentId: uploaded.data.id })
      setCurrentId(saved.data.photoAttachmentId)
      setPendingFile(null)
      onChanged?.(saved.data.photoAttachmentId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photo could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    setError('')
    try {
      const path = employeeId ? `/employees/${employeeId}/photo` : '/me/photo'
      await api.del(path)
      setCurrentId(null)
      onChanged?.(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photo could not be removed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box className='flex flex-col gap-2'>
      <Box
        className='flex items-center gap-3'
        onDragOver={event => { if (canEdit) event.preventDefault() }}
        onDrop={event => {
          event.preventDefault()
          if (!canEdit || busy) return
          const file = event.dataTransfer.files?.[0]
          if (file) upload(file)
        }}
      >
        <EmployeeAvatar name={name} photoAttachmentId={currentId} size={64} />
        {canEdit ? (
          <>
            <Button component='label' variant='outlined' disabled={busy}>
              {currentId ? 'Replace photo' : 'Upload photo'}
              <input hidden type='file' accept='image/jpeg,image/png,image/webp' onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) upload(file)
              }} />
            </Button>
            {currentId ? <Button color='secondary' disabled={busy} onClick={remove}>Remove photo</Button> : null}
          </>
        ) : null}
      </Box>
      {busy ? <LinearProgress /> : null}
      {error ? (
        <Typography color='error' variant='body2'>
          {error}{' '}
          {canEdit && pendingFile ? <Button size='small' onClick={() => upload(pendingFile)}>Retry</Button> : null}
        </Typography>
      ) : null}
    </Box>
  )
}
