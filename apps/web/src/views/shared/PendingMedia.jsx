'use client'

import { useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Typography from '@mui/material/Typography'
import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import AttachmentPreview from '@views/ops/create/AttachmentPreview'
import { EmployeeAvatar, squareJpeg } from '@views/shared/EmployeeAvatar'

export async function fileToBase64(file) {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const value of bytes) binary += String.fromCharCode(value)
  return btoa(binary)
}

export async function fitJpeg(file) {
  const bitmap = await createImageBitmap(file)
  const longest = Math.max(bitmap.width, bitmap.height)
  const scale = longest > 1280 ? 1280 / longest : 1
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('The photo could not be prepared.')
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82))
  if (!blob) throw new Error('The photo could not be prepared.')
  if (blob.size > 900_000) throw new Error('The photo is still larger than 900 KB after resize.')
  const buffer = await blob.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (const value of bytes) binary += String.fromCharCode(value)
  return btoa(binary)
}

export async function uploadJsonImage(file, category, { square = false } = {}) {
  const dataBase64 = square ? await squareJpeg(file) : await fitJpeg(file)
  const uploaded = await api.post('/files', { mime: 'image/jpeg', dataBase64, category })
  return uploaded.data.id
}

export async function applyPendingPhoto({ file, remove, existingId, category, savePath, deletePath, square = false }) {
  if (remove) {
    if (existingId) await api.del(deletePath)
    return null
  }
  if (!file) return existingId || null
  const attachmentId = await uploadJsonImage(file, category, { square })
  const saved = await api.post(savePath, { attachmentId })
  return saved.data.photoAttachmentId || saved.data.logoAttachmentId || attachmentId
}

export async function applyPendingDocuments(ownerType, ownerId, docs) {
  for (const doc of docs) {
    const body = new FormData()
    body.append('file', doc.file)
    body.append('clientUploadId', doc.localId)
    body.append('category', 'record_document')
    const uploaded = await api.post('/files/upload', body)
    await api.post('/documents', {
      ownerType,
      ownerId,
      documentType: doc.documentType,
      number: doc.number || undefined,
      expiryDate: doc.expiryDate || undefined,
      attachmentId: uploaded.data.id
    })
  }
}

function useLocalPreview(file) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!file) {
      setUrl('')
      return undefined
    }
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file])
  return url
}

function DropZone({ disabled, onFile, accept, children }) {
  const [over, setOver] = useState(false)
  return (
    <Box
      onDragOver={event => {
        event.preventDefault()
        if (!disabled) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={event => {
        event.preventDefault()
        setOver(false)
        if (disabled) return
        const file = event.dataTransfer.files?.[0]
        if (file) onFile(file)
      }}
      sx={{
        border: '1px dashed',
        borderColor: over ? 'primary.main' : 'divider',
        borderRadius: 1,
        p: 2,
        bgcolor: over ? 'action.hover' : 'transparent'
      }}
    >
      {children}
      <Typography variant='caption' color='text.secondary'>Drop a file here, or use the button.</Typography>
      <input hidden accept={accept} />
    </Box>
  )
}

export function PendingPhotoField({
  label,
  name,
  existingId,
  file,
  removeExisting,
  onFile,
  onClear,
  variant = 'image',
  disabled = false
}) {
  const preview = useLocalPreview(file)
  const showingExisting = Boolean(existingId) && !file && !removeExisting
  const empty = !file && !showingExisting

  return (
    <Box className='flex flex-col gap-2'>
      <Typography variant='body2' color='text.secondary'>{label}</Typography>
      <DropZone disabled={disabled} accept='image/jpeg,image/png,image/webp' onFile={onFile}>
        <Box className='flex items-center gap-3 flex-wrap'>
          {variant === 'avatar' ? (
            file && preview ? (
              <Box component='img' src={preview} alt={name || label} sx={{ width: 64, height: 64, borderRadius: '50%', objectFit: 'cover' }} />
            ) : (
              <EmployeeAvatar name={name} photoAttachmentId={showingExisting ? existingId : null} size={64} />
            )
          ) : file && preview ? (
            <Box component='img' src={preview} alt={label} sx={{ width: 112, height: 112, objectFit: 'cover', borderRadius: 1 }} />
          ) : showingExisting ? (
            <AttachmentPreview item={{ kind: 'image' }} fileId={existingId} />
          ) : (
            <Typography variant='body2'>No photo selected.</Typography>
          )}
          <Box className='flex flex-col gap-2'>
            <Button component='label' variant='outlined' disabled={disabled}>
              {empty ? 'Choose photo' : 'Replace photo'}
              <input hidden type='file' accept='image/jpeg,image/png,image/webp' onChange={event => {
                const next = event.target.files?.[0]
                event.target.value = ''
                if (next) onFile(next)
              }} />
            </Button>
            {!empty ? <Button color='secondary' disabled={disabled} onClick={onClear}>Remove photo</Button> : null}
          </Box>
        </Box>
      </DropZone>
    </Box>
  )
}

export function PendingDocumentsField({ docs, onChange, disabled = false }) {
  const [form, setForm] = useState({ documentType: 'licence', number: '', expiryDate: '' })

  function addFile(file) {
    onChange([
      ...docs,
      {
        localId: `doc-${Date.now()}-${docs.length}`,
        file,
        documentType: form.documentType.trim() || 'document',
        number: form.number.trim(),
        expiryDate: form.expiryDate
      }
    ])
    setForm({ documentType: form.documentType, number: '', expiryDate: '' })
  }

  return (
    <Box className='flex flex-col gap-2'>
      <Typography variant='body2' color='text.secondary'>Documents</Typography>
      {docs.length ? docs.map(doc => (
        <Box key={doc.localId} className='flex items-center gap-2 flex-wrap'>
          <AttachmentPreview item={{ kind: doc.file.type.startsWith('image/') ? 'image' : 'document', mime: doc.file.type, originalName: doc.file.name }} blob={doc.file} />
          <Typography variant='body2'>{doc.documentType}{doc.number ? ` · ${doc.number}` : ''} · {doc.file.name}</Typography>
          <Button size='small' disabled={disabled} onClick={() => onChange(docs.filter(item => item.localId !== doc.localId))}>Remove</Button>
        </Box>
      )) : <Typography variant='body2'>No documents selected.</Typography>}
      <CustomTextField label='Document type' value={form.documentType} onChange={event => setForm({ ...form, documentType: event.target.value })} />
      <CustomTextField label='Number' value={form.number} onChange={event => setForm({ ...form, number: event.target.value })} />
      <CustomTextField type='date' label='Expiry date' value={form.expiryDate} onChange={event => setForm({ ...form, expiryDate: event.target.value })} InputLabelProps={{ shrink: true }} />
      <DropZone disabled={disabled} accept='image/jpeg,image/png,image/webp,application/pdf' onFile={addFile}>
        <Button component='label' variant='outlined' disabled={disabled}>
          Add document
          <input hidden type='file' accept='image/jpeg,image/png,image/webp,application/pdf' onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) addFile(file)
          }} />
        </Button>
      </DropZone>
    </Box>
  )
}

export function PendingFilesField({ files, onChange, max = 6, accept = 'image/jpeg,image/png,image/webp,application/pdf', label = 'Attachments', disabled = false }) {
  function addFile(file) {
    if (files.length >= max) return
    onChange([...files, { localId: `file-${Date.now()}-${files.length}`, file }].slice(0, max))
  }

  return (
    <Box className='flex flex-col gap-2'>
      <Typography variant='body2'>{label}</Typography>
      {files.map(item => (
        <Box key={item.localId} className='flex items-center gap-2 flex-wrap'>
          <AttachmentPreview item={{ kind: item.file.type.startsWith('image/') ? 'image' : 'document', mime: item.file.type, originalName: item.file.name }} blob={item.file} />
          <Typography variant='body2'>{item.file.name}</Typography>
          <Button size='small' disabled={disabled} onClick={() => onChange(files.filter(row => row.localId !== item.localId))}>Remove</Button>
        </Box>
      ))}
      {files.length < max ? (
        <DropZone disabled={disabled} accept={accept} onFile={addFile}>
          <Button component='label' variant='outlined' disabled={disabled}>
            Add file
            <input hidden type='file' accept={accept} onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) addFile(file)
            }} />
          </Button>
        </DropZone>
      ) : null}
    </Box>
  )
}
