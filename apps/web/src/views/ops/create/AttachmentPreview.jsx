'use client'

import { useEffect, useState } from 'react'

import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogContent from '@mui/material/DialogContent'
import Typography from '@mui/material/Typography'

function isPdf(item) {
  return item?.mime === 'application/pdf' || /\.pdf$/i.test(item?.originalName || '')
}

export default function AttachmentPreview({ item, blob, fileId }) {
  const [url, setUrl] = useState(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const source = blob || item?.blob || null
  const recording = item?.recordingState === 'recording'

  useEffect(() => {
    let cancelled = false
    let objectUrl = null

    async function load() {
      setError('')
      setUrl(null)

      if (recording) return

      try {
        let nextBlob = source

        if (!nextBlob && fileId) {
          const response = await fetch(`/api/v1/files/${fileId}`, { credentials: 'include' })

          if (!response.ok) throw new Error('This file could not be loaded.')
          nextBlob = await response.blob()
        }

        if (!nextBlob) {
          setError('Preview unavailable')

          return
        }

        objectUrl = URL.createObjectURL(nextBlob)
        if (!cancelled) setUrl(objectUrl)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Preview unavailable')
      }
    }

    load()

    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [source, fileId, recording, item?.localId, item?.attachmentId])

  if (recording) {
    return <Typography variant='caption' color='text.secondary'>Recording…</Typography>
  }

  if (error) {
    return <Typography variant='caption' color='text.secondary'>{error}</Typography>
  }

  if (!url) {
    return <Typography variant='caption' color='text.secondary'>Loading preview…</Typography>
  }

  if (item?.kind === 'image') {
    return (
      <>
        <Box
          component='img'
          src={url}
          alt={item.originalName || 'Photo preview'}
          onClick={() => setOpen(true)}
          sx={{ width: 112, height: 112, objectFit: 'cover', borderRadius: 1, cursor: 'pointer', display: 'block' }}
        />
        <Dialog open={open} onClose={() => setOpen(false)} maxWidth='md'>
          <DialogContent>
            <Box component='img' src={url} alt={item.originalName || 'Photo preview'} sx={{ maxWidth: '100%', maxHeight: '80vh', display: 'block' }} />
          </DialogContent>
        </Dialog>
      </>
    )
  }

  if (item?.kind === 'video') {
    return (
      <Box
        component='video'
        src={url}
        controls
        preload='metadata'
        sx={{ width: '100%', maxWidth: 320, maxHeight: 200, borderRadius: 1, backgroundColor: 'common.black' }}
      />
    )
  }

  if (item?.kind === 'audio') {
    return <Box component='audio' src={url} controls preload='metadata' sx={{ width: '100%', maxWidth: 320 }} />
  }

  if (isPdf(item)) {
    return (
      <>
        <Box
          component='iframe'
          src={url}
          title={item.originalName || 'PDF preview'}
          sx={{ width: '100%', maxWidth: 320, height: 180, border: 0, borderRadius: 1, backgroundColor: 'action.hover' }}
        />
        <Button size='small' onClick={() => setOpen(true)}>Open preview</Button>
        <Dialog open={open} onClose={() => setOpen(false)} maxWidth='md' fullWidth>
          <DialogContent sx={{ height: '80vh' }}>
            <Box component='iframe' src={url} title={item.originalName || 'PDF preview'} sx={{ width: '100%', height: '100%', border: 0 }} />
          </DialogContent>
        </Dialog>
      </>
    )
  }

  return (
    <Button size='small' variant='outlined' onClick={() => window.open(url, '_blank', 'noopener')}>
      Open {item?.originalName || 'document'}
    </Button>
  )
}
