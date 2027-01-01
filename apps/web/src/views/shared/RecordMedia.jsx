'use client'

import { useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import LinearProgress from '@mui/material/LinearProgress'
import Typography from '@mui/material/Typography'
import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import AttachmentPreview from '@views/ops/create/AttachmentPreview'
import { uploadJsonImage } from '@views/shared/PendingMedia'

export function RecordPhotoThumb({ photoAttachmentId, label, size = 36 }) {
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

  if (!url) {
    return (
      <Box sx={{ width: size, height: size, borderRadius: 1, bgcolor: 'action.hover', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        <Typography variant='caption' color='text.secondary'>{(label || '?').slice(0, 1).toUpperCase()}</Typography>
      </Box>
    )
  }

  return <Box component='img' src={url} alt={label || 'Photo'} sx={{ width: size, height: size, objectFit: 'cover', borderRadius: 1 }} />
}

export function RecordPhotoEditor({ label, photoAttachmentId, category, savePath, deletePath, canEdit, onChanged }) {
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
      const attachmentId = await uploadJsonImage(file, category, { square: category === 'logo' })
      const saved = await api.post(savePath, { attachmentId })
      const nextId = saved.data.photoAttachmentId || saved.data.logoAttachmentId
      setCurrentId(nextId)
      setPendingFile(null)
      onChanged?.(nextId)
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
      await api.del(deletePath)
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
      <Typography variant='body2' color='text.secondary'>{label}</Typography>
      <Box
        onDragOver={event => { if (canEdit) event.preventDefault() }}
        onDrop={event => {
          event.preventDefault()
          if (!canEdit || busy) return
          const file = event.dataTransfer.files?.[0]
          if (file) upload(file)
        }}
      >
        {currentId ? <AttachmentPreview item={{ kind: 'image' }} fileId={currentId} /> : <Typography variant='body2'>No photo uploaded.</Typography>}
      </Box>
      {canEdit ? (
        <Box className='flex gap-2'>
          <Button component='label' variant='outlined' disabled={busy}>
            {currentId ? 'Replace photo' : 'Upload photo'}
            <input hidden type='file' accept='image/jpeg,image/png,image/webp' onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) upload(file)
            }} />
          </Button>
          {currentId ? <Button disabled={busy} onClick={remove}>Remove photo</Button> : null}
        </Box>
      ) : null}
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

export function RecordDocuments({ ownerType, ownerId, canView, canManage }) {
  const [rows, setRows] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ documentType: 'licence', number: '', expiryDate: '' })

  async function load() {
    if (!canView || !ownerId) return
    try {
      const listed = await api.get(`/documents?ownerType=${ownerType}&ownerId=${ownerId}`)
      setRows(listed.data || [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Documents could not be loaded.')
    }
  }

  useEffect(() => {
    load()
  }, [ownerType, ownerId, canView])

  async function upload(file) {
    setBusy(true)
    setError('')
    try {
      const body = new FormData()
      body.append('file', file)
      body.append('clientUploadId', `doc-${Date.now()}`)
      body.append('category', 'record_document')
      const uploaded = await api.post('/files/upload', body)
      await api.post('/documents', {
        ownerType,
        ownerId,
        documentType: form.documentType,
        number: form.number || undefined,
        expiryDate: form.expiryDate || undefined,
        attachmentId: uploaded.data.id
      })
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The document could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  if (!canView) return <Typography variant='body2' color='text.secondary'>Documents are hidden without document permission.</Typography>

  return (
    <Box className='flex flex-col gap-2'>
      <Typography variant='body2' color='text.secondary'>Documents</Typography>
      {rows.length ? rows.map(row => (
        <Box key={row.id} className='flex items-center gap-2 flex-wrap'>
          <Typography variant='body2'>{row.documentType}{row.number ? ` · ${row.number}` : ''}{row.expiryDate ? ` · expires ${row.expiryDate}` : ''}</Typography>
          {row.attachmentId ? <AttachmentPreview item={{ kind: 'document', mime: 'application/pdf' }} fileId={row.attachmentId} /> : null}
          {canManage ? <Button size='small' onClick={async () => { await api.del(`/documents/${row.id}`); await load() }}>Delete</Button> : null}
        </Box>
      )) : <Typography variant='body2'>No documents on file.</Typography>}
      {canManage ? (
        <Box
          className='flex flex-col gap-2'
          onDragOver={event => event.preventDefault()}
          onDrop={event => {
            event.preventDefault()
            if (busy) return
            const file = event.dataTransfer.files?.[0]
            if (file) upload(file)
          }}
        >
          <CustomTextField label='Document type' value={form.documentType} onChange={event => setForm({ ...form, documentType: event.target.value })} />
          <CustomTextField label='Number' value={form.number} onChange={event => setForm({ ...form, number: event.target.value })} />
          <CustomTextField type='date' label='Expiry date' value={form.expiryDate} onChange={event => setForm({ ...form, expiryDate: event.target.value })} InputLabelProps={{ shrink: true }} />
          <Button component='label' variant='outlined' disabled={busy}>
            Upload document
            <input hidden type='file' accept='image/jpeg,image/png,image/webp,application/pdf' onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) upload(file)
            }} />
          </Button>
        </Box>
      ) : null}
      {busy ? <LinearProgress /> : null}
      {error ? <Typography color='error' variant='body2'>{error}</Typography> : null}
    </Box>
  )
}
