'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'

import { isValidCoordinatePair, looksLikeMapsLink, parseMajorToMinor } from '@vsp/shared'

import { useQuery } from '@tanstack/react-query'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import Grid from '@mui/material/Grid'
import LinearProgress from '@mui/material/LinearProgress'
import Typography from '@mui/material/Typography'
import useMediaQuery from '@mui/material/useMediaQuery'
import { useTheme } from '@mui/material/styles'

import CustomTextField from '@core/components/mui/TextField'
import { api, newIdempotencyKey } from '@/libs/apiClient'
import { useSession, useSupportReadOnly } from '@/contexts/SessionContext'
import { PageHeader } from '@views/access/AccessChrome'
import { money } from '@views/shared/ListChrome'
import { EmployeeAvatar } from '@views/shared/EmployeeAvatar'

import AttachmentPreview from './create/AttachmentPreview'
import DescriptionEditor from './create/DescriptionEditor'
import {
  acceptedTypes,
  compressImageIfNeeded,
  formatBytes,
  kindFromFile,
  newLocalId,
  recordingMimeType,
  validateAttachmentSet
} from './create/attachments'
import { clearCreateDraft, deleteDraftBlob, readCreateDraft, writeCreateDraft } from './create/draftStore'
import { buildIntakeBody, emptyCreateForm, validateIntake } from './create/intakePayload'
import { fallbackCenter, geocodeCompanyAddress, reverseGeocode, searchPlace } from './create/locationProvider'
import { placeSummary, resolveMapsLinkInput } from './create/mapsResolve'
import { uploadIntakeFile } from './create/uploadIntake'

const LocationMap = dynamic(() => import('./create/LocationMap'), { ssr: false })

function permissionSet(session) {
  return new Set(session?.permissions || [])
}

export default function CreateServiceView() {
  const session = useSession()
  const readOnly = useSupportReadOnly()
  const router = useRouter()
  const theme = useTheme()
  const laptopQuery = useMediaQuery(theme.breakpoints.up('lg'))
  const [mounted, setMounted] = useState(false)
  const laptop = mounted && laptopQuery
  const permissions = permissionSet(session)
  const canCreate = permissions.has('services.create')
  const canAssign = permissions.has('dispatch.assign')
  const canSettings = permissions.has('settings.manage')
  const currency = session?.company?.currency || ''
  const companyId = session?.company?.id
  const userId = session?.user?.id

  const [form, setForm] = useState(emptyCreateForm)
  const [hydrated, setHydrated] = useState(false)
  const [draftWarning, setDraftWarning] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showDestination, setShowDestination] = useState(false)
  const [showIneligible, setShowIneligible] = useState(false)
  const [candidates, setCandidates] = useState([])
  const [recsError, setRecsError] = useState('')
  const [recsLoading, setRecsLoading] = useState(false)
  const [recsCurrent, setRecsCurrent] = useState(false)
  const [recsRetry, setRecsRetry] = useState(0)
  const [mapCenter, setMapCenter] = useState(fallbackCenter)
  const [locationNotice, setLocationNotice] = useState('')
  const [recording, setRecording] = useState(false)
  const formRef = useRef(form)
  const submitLock = useRef(false)
  const uploadLock = useRef(false)
  const pinSeq = useRef({ location: 0, destination: 0 })
  const recsSeq = useRef(0)
  const recorderRef = useRef(null)
  const chunksRef = useRef([])
  const recordStarted = useRef(0)
  const recordTimer = useRef(null)
  const recordingLocalId = useRef(null)
  const abortUploads = useRef(new Map())

  formRef.current = form

  const companySettings = useQuery({
    queryKey: ['company-settings'],
    queryFn: () => api.get('/company/settings'),
    enabled: canSettings,
    retry: false
  })

  const selectedDriver = candidates.find(item => item.id === form.driverId && item.eligible)
  const recommended = candidates.find(item => item.eligible)
  const eligible = candidates.filter(item => item.eligible)
  const ineligible = candidates.filter(item => item.eligible === false)
  const pickupReady = form.lat != null && form.lng != null
  const priceMinor = parseMajorToMinor(form.price)
  const [voiceMime, setVoiceMime] = useState(null)

  const patch = useCallback(next => {
    setForm(current => ({ ...current, ...next }))
  }, [])

  const clearFieldError = useCallback(key => {
    setFieldErrors(current => {
      if (!current[key]) return current
      const next = { ...current }

      delete next[key]

      return next
    })
  }, [])

  const persist = useCallback(async next => {
    if (!companyId || !userId) return

    try {
      await writeCreateDraft(companyId, userId, next || formRef.current)
    } catch {
      setDraftWarning('This browser could not save the draft. A refresh may lose attachments.')
    }
  }, [companyId, userId])

  useEffect(() => {
    setMounted(true)
    setVoiceMime(recordingMimeType())
  }, [])

  useEffect(() => {
    let cancelled = false

    async function restore() {
      if (!companyId || !userId) {
        setHydrated(true)

        return
      }

      try {
        const stored = await readCreateDraft(companyId, userId)

        if (cancelled) return

        if (!stored) {
          setHydrated(true)

          return
        }

        if (stored.expired) {
          setDraftWarning('The previous draft expired and was discarded.')
          setHydrated(true)

          return
        }

        const attachments = []
        let droppedRecording = false

        for (const item of stored.attachments || []) {
          if (item.kind === 'audio' && item.recordingState && item.recordingState !== 'finalized') {
            droppedRecording = true
            continue
          }

          let missing = false

          if (item.attachmentId) {
            try {
              const response = await fetch(`/api/v1/files/${item.attachmentId}`, { credentials: 'include' })

              missing = !response.ok
            } catch {
              missing = true
            }
          }

          attachments.push({
            ...item,
            blob: item.blob || null,
            missing,
            error: missing ? 'This attachment is no longer available. Attach it again.' : item.error || null,
            progress: item.attachmentId && !missing ? 100 : 0
          })
        }

        const restored = {
          ...emptyCreateForm(),
          ...stored,
          attachments,
          intakeKey: stored.intakeKey || newIdempotencyKey(),
          assignmentKey: stored.assignmentKey || newIdempotencyKey()
        }

        setForm(restored)
        if (restored.destLat != null && restored.destLng != null) setShowDestination(true)
        if (droppedRecording) setDraftWarning('An unfinished voice recording was discarded. Record it again if needed.')
      } catch {
        setDraftWarning('This browser could not restore a saved draft. A refresh may lose attachments.')
      } finally {
        if (!cancelled) setHydrated(true)
      }
    }

    restore()

    return () => {
      cancelled = true
    }
  }, [companyId, userId])

  useEffect(() => {
    if (!hydrated) return

    const handle = setTimeout(() => {
      persist(form)
    }, 250)

    return () => clearTimeout(handle)
  }, [form, hydrated, persist])

  useEffect(() => {
    const address = companySettings.data?.data?.address

    if (!address) return
    geocodeCompanyAddress(address).then(found => {
      if (found) setMapCenter({ lat: found.lat, lng: found.lng })
    })
  }, [companySettings.data])

  const applyPin = useCallback(async (lat, lng, target) => {
    if (!isValidCoordinatePair(lat, lng)) {
      setError('Latitude must be between -90 and 90 and longitude between -180 and 180.')

      return
    }

    const seq = ++pinSeq.current[target]

    if (target === 'location') {
      patch({ lat, lng, driverId: '' })
      setCandidates([])
      setRecsCurrent(false)
      setFieldErrors(current => {
        if (!current.pickup) return current
        const next = { ...current }

        delete next.pickup

        return next
      })
    } else {
      patch({ destLat: lat, destLng: lng })
      setFieldErrors(current => {
        if (!current.destination) return current
        const next = { ...current }

        delete next.destination

        return next
      })
    }

    try {
      const address = await reverseGeocode(lat, lng)

      if (seq !== pinSeq.current[target] || !address) return
      if (target === 'location') patch({ address })
      else patch({ destination: address })
    } catch {
      // Coordinates stay authoritative when reverse geocoding fails.
    }
  }, [patch])

  const applyMapsText = useCallback(async (raw, target) => {
    setError('')
    setLocationNotice('')

    try {
      const found = await resolveMapsLinkInput(raw)

      await applyPin(found.lat, found.lng, target)
      setLocationNotice(target === 'location' ? 'Pickup pin updated from the Maps link.' : 'Destination pin updated from the Maps link.')
    } catch (err) {
      const message = err instanceof Error ? err.message : 'This Maps link could not be used.'

      setFieldErrors(current => ({ ...current, [target === 'location' ? 'pickup' : 'destination']: message }))
    }
  }, [applyPin])

  const searchTarget = useCallback(async target => {
    const query = target === 'location' ? formRef.current.placeQuery : formRef.current.destQuery

    if (!query.trim()) return

    if (looksLikeMapsLink(query)) {
      await applyMapsText(query, target)

      return
    }

    try {
      const found = await searchPlace(query.trim())

      if (!found) {
        setFieldErrors(current => ({ ...current, [target === 'location' ? 'pickup' : 'destination']: 'No matching place was found. Drop a pin on the map instead.' }))

        return
      }

      await applyPin(found.lat, found.lng, target)
      if (target === 'location') patch({ address: found.address })
      else patch({ destination: found.address })
    } catch {
      setFieldErrors(current => ({ ...current, [target === 'location' ? 'pickup' : 'destination']: 'Place search is unavailable. Drop a pin or paste a Maps link.' }))
    }
  }, [applyMapsText, applyPin, patch])

  const useCurrentLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setFieldErrors(current => ({ ...current, pickup: 'Current location is unavailable in this browser.' }))

      return
    }

    navigator.geolocation.getCurrentPosition(
      position => {
        applyPin(position.coords.latitude, position.coords.longitude, 'location')
      },
      () => {
        setFieldErrors(current => ({ ...current, pickup: 'Current location permission was denied. Paste a link, search, or drop a pin.' }))
      }
    )
  }, [applyPin])

  useEffect(() => {
    if (!canAssign || !pickupReady) {
      setCandidates([])
      setRecsError('')
      setRecsLoading(false)
      setRecsCurrent(false)

      return
    }

    const seq = ++recsSeq.current

    const handle = setTimeout(() => {
      setRecsLoading(true)
      setRecsError('')
      api.post('/dispatch/recommendations/preview', {
        location: { address: form.address || undefined, lat: form.lat, lng: form.lng }
      }).then(result => {
        if (seq !== recsSeq.current) return
        const rows = result.data?.candidates || []

        setCandidates(rows)
        setRecsCurrent(true)
        setForm(current => ({
          ...current,
          driverId: current.driverId && rows.some(item => item.id === current.driverId && item.eligible) ? current.driverId : ''
        }))
      }).catch(err => {
        if (seq !== recsSeq.current) return
        setCandidates([])
        setRecsCurrent(false)
        setRecsError(err instanceof Error ? err.message : 'Could not load recommendations')
      }).finally(() => {
        if (seq === recsSeq.current) setRecsLoading(false)
      })
    }, 350)

    return () => clearTimeout(handle)
  }, [canAssign, pickupReady, form.address, form.lat, form.lng, recsRetry])

  const pumpUploads = useCallback(async () => {
    if (uploadLock.current) return
    uploadLock.current = true

    try {
      while (true) {
        const next = formRef.current.attachments.find(item => !item.attachmentId && !item.error && !item.missing && item.blob && item.recordingState !== 'recording')

        if (!next) break

        const controller = new AbortController()

        abortUploads.current.set(next.localId, controller)
        setForm(current => ({
          ...current,
          attachments: current.attachments.map(item => item.localId === next.localId ? { ...item, uploading: true, progress: 0, error: null } : item)
        }))

        try {
          const uploaded = await uploadIntakeFile({
            file: next.blob,
            clientUploadId: next.clientUploadId,
            kind: next.kind,
            durationMs: next.durationMs,
            signal: controller.signal,
            onProgress: percent => {
              setForm(current => ({
                ...current,
                attachments: current.attachments.map(item => item.localId === next.localId ? { ...item, progress: percent } : item)
              }))
            }
          })

          setForm(current => ({
            ...current,
            attachments: current.attachments.map(item => item.localId === next.localId
              ? { ...item, attachmentId: uploaded.id, uploading: false, progress: 100, error: null }
              : item)
          }))
          clearFieldError('attachments')
        } catch (err) {
          if (controller.signal.aborted) break
          setForm(current => ({
            ...current,
            attachments: current.attachments.map(item => item.localId === next.localId
              ? { ...item, uploading: false, error: err instanceof Error ? err.message : 'The upload failed. Retry this file.' }
              : item)
          }))
          break
        } finally {
          abortUploads.current.delete(next.localId)
        }
      }
    } finally {
      uploadLock.current = false
    }
  }, [clearFieldError])

  useEffect(() => {
    if (!hydrated || readOnly) return
    pumpUploads()
  }, [form.attachments, hydrated, pumpUploads, readOnly])

  const addFiles = async (fileList, forcedKind) => {
    const files = Array.from(fileList || [])

    for (const original of files) {
      let file = original
      const detected = kindFromFile(file)
      const kind = forcedKind && detected === forcedKind ? forcedKind : (!forcedKind ? detected : null)

      if (!kind) {
        setFieldErrors(current => ({ ...current, attachments: 'This file type is not allowed.' }))
        continue
      }

      if (kind === 'image') file = await compressImageIfNeeded(file)

      const next = {
        localId: newLocalId(),
        clientUploadId: newLocalId(),
        kind,
        originalName: file.name,
        mime: file.type,
        byteSize: file.size,
        durationMs: null,
        recordingState: 'finalized',
        blob: file,
        attachmentId: null,
        progress: 0,
        error: null
      }

      const problem = validateAttachmentSet(formRef.current.attachments, next)

      if (problem) {
        setFieldErrors(current => ({ ...current, attachments: problem }))
        continue
      }

      setForm(current => ({ ...current, attachments: [...current.attachments, next] }))
      clearFieldError('attachments')
    }
  }

  const removeAttachment = async item => {
    abortUploads.current.get(item.localId)?.abort()
    if (item.attachmentId) await api.del(`/files/${item.attachmentId}`).catch(() => undefined)
    await deleteDraftBlob(companyId, userId, item.localId).catch(() => undefined)
    setForm(current => ({ ...current, attachments: current.attachments.filter(row => row.localId !== item.localId) }))
    clearFieldError('attachments')
  }

  const retryAttachment = localId => {
    setForm(current => ({
      ...current,
      attachments: current.attachments.map(item => item.localId === localId ? { ...item, error: null, progress: 0 } : item)
    }))
    clearFieldError('attachments')
  }

  const stopTracks = stream => {
    stream?.getTracks().forEach(track => track.stop())
  }

  const dropRecordingPlaceholder = () => {
    const localId = recordingLocalId.current

    recordingLocalId.current = null
    if (!localId) return
    setForm(current => ({
      ...current,
      attachments: current.attachments.filter(item => item.localId !== localId)
    }))
  }

  const cancelRecording = () => {
    const recorder = recorderRef.current

    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null
      recorder.stop()
    }

    recorderRef.current = null
    chunksRef.current = []
    setRecording(false)
    if (recordTimer.current) clearTimeout(recordTimer.current)
    dropRecordingPlaceholder()
  }

  const startRecording = async () => {
    if (!voiceMime) return

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = new MediaRecorder(stream, { mimeType: voiceMime })

      chunksRef.current = []
      recorderRef.current = recorder
      recordStarted.current = Date.now()

      recorder.ondataavailable = event => {
        if (event.data?.size) chunksRef.current.push(event.data)
      }

      recorder.onstop = async () => {
        stopTracks(stream)
        setRecording(false)
        if (recordTimer.current) clearTimeout(recordTimer.current)
        const durationMs = Date.now() - recordStarted.current
        const blob = new Blob(chunksRef.current, { type: 'audio/mp4' })
        const placeholderId = recordingLocalId.current

        chunksRef.current = []
        recordingLocalId.current = null
        recorderRef.current = null

        const withoutPlaceholder = formRef.current.attachments.filter(item => item.localId !== placeholderId)

        if (!blob.size) {
          setForm(current => ({ ...current, attachments: current.attachments.filter(item => item.localId !== placeholderId) }))

          return
        }

        const file = new File([blob], `voice-${Date.now()}.m4a`, { type: 'audio/mp4' })

        const next = {
          localId: newLocalId(),
          clientUploadId: newLocalId(),
          kind: 'audio',
          originalName: file.name,
          mime: 'audio/mp4',
          byteSize: file.size,
          durationMs,
          recordingState: 'finalized',
          blob: file,
          attachmentId: null,
          progress: 0,
          error: null
        }

        const problem = validateAttachmentSet(withoutPlaceholder, next)

        if (problem) {
          setFieldErrors(current => ({ ...current, attachments: problem }))
          setForm(current => ({ ...current, attachments: current.attachments.filter(item => item.localId !== placeholderId) }))

          return
        }

        setForm(current => ({
          ...current,
          attachments: [...current.attachments.filter(item => item.localId !== placeholderId), next]
        }))
      }

      const placeholderId = newLocalId()

      recordingLocalId.current = placeholderId
      setForm(current => ({
        ...current,
        attachments: [...current.attachments, {
          localId: placeholderId,
          clientUploadId: placeholderId,
          kind: 'audio',
          originalName: 'Voice note',
          mime: 'audio/mp4',
          byteSize: 0,
          durationMs: null,
          recordingState: 'recording',
          blob: null,
          attachmentId: null,
          progress: 0,
          error: null
        }]
      }))
      recorder.start()
      setRecording(true)
      recordTimer.current = setTimeout(() => {
        if (recorder.state !== 'inactive') recorder.stop()
      }, 180000)
    } catch {
      setFieldErrors(current => ({ ...current, attachments: 'Microphone permission was denied.' }))
    }
  }

  useEffect(() => {
    const onHide = () => {
      const recorder = recorderRef.current

      if (!recorder || recorder.state === 'inactive') return
      recorder.onstop = null
      recorder.stop()
      recorderRef.current = null
      chunksRef.current = []
      recordingLocalId.current = null
    }

    window.addEventListener('pagehide', onHide)

    return () => window.removeEventListener('pagehide', onHide)
  }, [])

  const discardDraft = async () => {
    for (const item of form.attachments) {
      abortUploads.current.get(item.localId)?.abort()
      if (item.attachmentId) await api.del(`/files/${item.attachmentId}`).catch(() => undefined)
    }

    await clearCreateDraft(companyId, userId).catch(() => undefined)
    setForm({ ...emptyCreateForm(), intakeKey: newIdempotencyKey(), assignmentKey: newIdempotencyKey() })
    setDraftWarning('')
    setError('')
  }

  const submit = async intent => {
    if (submitLock.current || busy || readOnly || !canCreate) return

    const checked = validateIntake(formRef.current, intent, selectedDriver)

    setFieldErrors(checked.fieldErrors)

    if (checked.message) {
      setError(checked.message)

      return
    }

    submitLock.current = true
    setBusy(true)
    setError('')

    try {
      await pumpUploads()
      const current = formRef.current
      const afterUpload = validateIntake(current, intent, selectedDriver)
      const pendingUpload = intent !== 'draft' && (current.attachments || []).some(item => !item.attachmentId || item.error || item.missing)

      if (afterUpload.message || pendingUpload) {
        setFieldErrors({
          ...afterUpload.fieldErrors,
          ...(pendingUpload ? { attachments: 'Wait for attachments to finish uploading, or retry failed files.' } : {})
        })
        setError(afterUpload.message || 'Wait for attachments to finish uploading, or retry failed files.')

        return
      }

      const intakeKey = current.intakeKey || newIdempotencyKey()
      const assignmentKey = current.assignmentKey || newIdempotencyKey()

      if (!current.intakeKey || !current.assignmentKey) patch({ intakeKey, assignmentKey })

      const body = buildIntakeBody(current, intent, selectedDriver?.id)
      const headers = intent === 'assign' ? { 'Assignment-Idempotency-Key': assignmentKey } : {}
      const result = await api.post('/services/intake', body, { idempotencyKey: intakeKey, headers })
      const data = result.data || {}

      await clearCreateDraft(companyId, userId).catch(() => undefined)

      if (data.assignmentResult === 'draft') {
        router.push(`/services?notice=${encodeURIComponent(`Draft ${data.reference} created.`)}`)

        return
      }

      const notice = data.assignmentResult === 'driver_unavailable'
        ? `${data.reference} was created, but the driver is no longer available. ${data.unavailableReason || ''}`.trim()
        : data.assignmentResult === 'offer_sent'
          ? `Offer sent for ${data.reference}.`
          : `${data.reference} is waiting for assignment.`

      router.push(`/services?created=${encodeURIComponent(data.serviceId)}&notice=${encodeURIComponent(notice)}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The service could not be created.')
    } finally {
      submitLock.current = false
      setBusy(false)
    }
  }

  if (!canCreate) {
    return <Alert severity='warning'>You do not have permission to create services.</Alert>
  }

  const uploadedBytes = form.attachments.reduce((sum, item) => sum + (item.attachmentId ? item.byteSize || 0 : Math.round(((item.progress || 0) / 100) * (item.byteSize || 0))), 0)
  const totalBytes = form.attachments.reduce((sum, item) => sum + (item.byteSize || 0), 0)
  const actionsDisabled = busy || readOnly

  const actionBar = (
    <div className='flex flex-col gap-3'>
      {error ? <Alert severity='error'>{error}</Alert> : null}
      {readOnly ? <Alert severity='info'>Support access is read-only. Creating a service is blocked.</Alert> : null}
      {canAssign ? (
        <Button variant='contained' disabled={actionsDisabled || !selectedDriver || !recsCurrent} onClick={() => submit('assign')}>
          {busy ? 'Creating…' : selectedDriver?.name ? `Create and offer ${selectedDriver.name}` : 'Create and offer'}
        </Button>
      ) : <Typography variant='body2' color='text.secondary'>You can create the service. Assignment needs dispatch permission.</Typography>}
      <Button variant='outlined' disabled={actionsDisabled} onClick={() => submit('queue')}>
        {busy ? 'Creating…' : 'Create without assigning'}
      </Button>
      <Button variant='text' disabled={actionsDisabled} onClick={() => submit('draft')}>
        {busy ? 'Saving…' : 'Save draft'}
      </Button>
      <Button variant='text' color='secondary' disabled={busy} onClick={discardDraft}>Discard draft</Button>
    </div>
  )

  const locationCard = (target) => {
    const isPickup = target === 'location'
    const address = isPickup ? form.address : form.destination
    const lat = isPickup ? form.lat : form.destLat
    const lng = isPickup ? form.lng : form.destLng
    const link = isPickup ? form.placeLink : form.destLink
    const query = isPickup ? form.placeQuery : form.destQuery
    const errorKey = isPickup ? 'pickup' : 'destination'

    return (
      <div className='flex flex-col gap-3'>
        <CustomTextField
          fullWidth
          label={isPickup ? 'Paste Google Maps / WhatsApp location link' : 'Paste destination Maps link'}
          value={link}
          onChange={event => patch(isPickup ? { placeLink: event.target.value } : { destLink: event.target.value })}
          error={Boolean(fieldErrors[errorKey])}
        />
        <div className='flex flex-wrap gap-2'>
          <Button variant='outlined' onClick={async () => {
            try {
              const text = await navigator.clipboard.readText()

              patch(isPickup ? { placeLink: text } : { destLink: text })
              await applyMapsText(text, target)
            } catch {
              setFieldErrors(current => ({ ...current, [errorKey]: 'The clipboard could not be read. Paste the link into the field instead.' }))
            }
          }}>Paste link</Button>
          <Button variant='outlined' disabled={!link.trim()} onClick={() => applyMapsText(link, target)}>Use pasted link</Button>
        </div>
        <div className='flex items-end gap-2'>
          <CustomTextField
            fullWidth
            label={isPickup ? 'Search place' : 'Search destination'}
            value={query}
            onChange={event => patch(isPickup ? { placeQuery: event.target.value } : { destQuery: event.target.value })}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                searchTarget(target)
              }
            }}
          />
          <Button
            variant='outlined'
            onClick={() => searchTarget(target)}
            sx={{ height: 38, minHeight: 38, flexShrink: 0 }}
          >
            Search
          </Button>
        </div>
        <LocationMap
          center={lat != null && lng != null ? { lat, lng } : mapCenter}
          pin={lat != null && lng != null ? { lat, lng } : null}
          onPick={(nextLat, nextLng) => applyPin(nextLat, nextLng, target)}
          disabled={readOnly}
          height={isPickup ? 280 : 220}
        />
        <Typography variant='body2' color='text.secondary'>
          {placeSummary(address, lat, lng, isPickup ? 'Click the map, search, or paste a Maps link to set the pin.' : 'Destination is optional.')}
        </Typography>
        {isPickup ? <Button variant='outlined' onClick={useCurrentLocation}>Use current location</Button> : null}
        {fieldErrors[errorKey] ? <Typography color='error' variant='caption'>{fieldErrors[errorKey]}</Typography> : null}
      </div>
    )
  }

  return (
    <Grid container spacing={4}>
      <Grid size={{ xs: 12 }}>
        <PageHeader
          title='Create service'
          subtitle='Title, pickup pin, and agreed price are required to submit. A draft can be saved earlier.'
          action={<Button onClick={() => router.push('/services')}>Back to services</Button>}
        />
        {draftWarning ? <Alert severity='warning' className='mbe-4'>{draftWarning}</Alert> : null}
        {locationNotice ? <Alert severity='success' className='mbe-4' onClose={() => setLocationNotice('')}>{locationNotice}</Alert> : null}
      </Grid>
      <Grid size={{ xs: 12, lg: 7 }}>
        <Card>
          <CardContent className='flex flex-col gap-4'>
            <CustomTextField
              fullWidth
              label='Title'
              value={form.title}
              onChange={event => {
                patch({ title: event.target.value })
                clearFieldError('title')
              }}
              error={Boolean(fieldErrors.title)}
              helperText={fieldErrors.title}
              disabled={readOnly}
            />
            <DescriptionEditor
              html={form.notesHtml}
              disabled={readOnly}
              error={fieldErrors.notes}
              onChange={(notesHtml, notesPlain) => patch({ notesHtml, notesPlain })}
            />
            <div>
              <Typography variant='body2' className='mbe-2'>Attachments</Typography>
              <div className='flex flex-wrap gap-2 mbe-3'>
                <Button component='label' variant='outlined' disabled={readOnly}>
                  Photos
                  <input hidden type='file' accept={acceptedTypes('image')} multiple onChange={event => { addFiles(event.target.files, 'image'); event.target.value = '' }} />
                </Button>
                <Button component='label' variant='outlined' disabled={readOnly}>
                  Videos
                  <input hidden type='file' accept={acceptedTypes('video')} multiple onChange={event => { addFiles(event.target.files, 'video'); event.target.value = '' }} />
                </Button>
                <Button component='label' variant='outlined' disabled={readOnly}>
                  Documents
                  <input hidden type='file' accept={acceptedTypes('document')} multiple onChange={event => { addFiles(event.target.files, 'document'); event.target.value = '' }} />
                </Button>
                <Button component='label' variant='outlined' disabled={readOnly}>
                  Audio file
                  <input hidden type='file' accept={acceptedTypes('audio')} onChange={event => { addFiles(event.target.files, 'audio'); event.target.value = '' }} />
                </Button>
                {voiceMime ? (
                  recording
                    ? <Button variant='contained' color='warning' onClick={() => recorderRef.current?.stop()}>Stop recording</Button>
                    : <Button variant='outlined' disabled={readOnly} onClick={startRecording}>Record voice note</Button>
                ) : (
                  <Typography variant='body2' color='text.secondary'>This browser cannot record an audio format the service accepts. Attach an .m4a or .mp4 audio file.</Typography>
                )}
                {recording ? <Button onClick={cancelRecording}>Cancel recording</Button> : null}
              </div>
              {totalBytes ? (
                <>
                  <LinearProgress variant='determinate' value={totalBytes ? Math.round((uploadedBytes / totalBytes) * 100) : 0} />
                  <Typography variant='caption'>{formatBytes(uploadedBytes)} / {formatBytes(totalBytes)}</Typography>
                </>
              ) : null}
              {form.attachments.map(item => (
                <div key={item.localId} className='flex items-start justify-between gap-3 mbs-3'>
                  <div className='flex flex-col gap-1'>
                    <AttachmentPreview item={item} blob={item.blob} fileId={item.attachmentId} />
                  </div>
                  <div className='flex-auto'>
                    <Typography variant='body2'>{item.originalName} · {item.kind} · {formatBytes(item.byteSize)}</Typography>
                    <Typography variant='caption' color='text.secondary'>{item.error ? 'Upload failed' : item.uploading ? 'Uploading' : item.attachmentId ? 'Upload completed' : 'Selected locally'}</Typography>
                    {item.uploading || item.progress ? <LinearProgress variant='determinate' value={item.progress || 0} /> : null}
                    {item.error ? <Typography color='error' variant='caption'>{item.error}</Typography> : null}
                  </div>
                  {item.error ? <Button size='small' onClick={() => retryAttachment(item.localId)}>Retry</Button> : null}
                  <Button size='small' onClick={() => removeAttachment(item)}>Remove</Button>
                </div>
              ))}
              {fieldErrors.attachments ? <Typography color='error' variant='caption'>{fieldErrors.attachments}</Typography> : null}
            </div>
            <CustomTextField
              fullWidth
              label='Customer'
              value={form.customerName}
              onChange={event => patch({ customerName: event.target.value })}
              disabled={readOnly}
            />
            <CustomTextField
              fullWidth
              label='Customer phone number'
              value={form.contactPhone}
              onChange={event => patch({ contactPhone: event.target.value })}
              disabled={readOnly}
            />
          </CardContent>
        </Card>
      </Grid>
      <Grid size={{ xs: 12, lg: 5 }}>
        <div style={laptop ? { position: 'sticky', top: 88 } : undefined} className='flex flex-col gap-4'>
          <Card>
            <CardContent className='flex flex-col gap-4'>
              <Typography variant='h6'>Pickup</Typography>
              {locationCard('location')}
              <Button variant='text' onClick={() => setShowDestination(value => !value)}>
                {showDestination ? 'Hide destination' : 'Destination optional'}
              </Button>
              {showDestination ? locationCard('destination') : null}
              <CustomTextField
                fullWidth
                label={currency ? `Agreed price (${currency})` : 'Agreed price'}
                value={form.price}
                onChange={event => {
                  patch({ price: event.target.value })
                  clearFieldError('price')
                }}
                error={Boolean(fieldErrors.price)}
                helperText={fieldErrors.price || (priceMinor != null ? money(priceMinor, currency) : 'Use at most 2 decimal places.')}
                disabled={readOnly}
              />
            </CardContent>
          </Card>
          <Card>
            <CardContent className='flex flex-col gap-3'>
              <Typography variant='h6'>Recommended driver</Typography>
              {!canAssign ? <Typography variant='body2' color='text.secondary'>Assignment needs dispatch permission.</Typography> : null}
              {canAssign && !pickupReady ? <Typography variant='body2' color='text.secondary'>Set a pickup pin to load recommendations.</Typography> : null}
              {recsLoading ? <Typography variant='body2'>Finding a driver…</Typography> : null}
              {recsError ? (
                <>
                  <Alert severity='error'>{recsError}</Alert>
                  <Button onClick={() => setRecsRetry(value => value + 1)}>Retry</Button>
                </>
              ) : null}
              {canAssign && pickupReady && !recsLoading && !recsError && !recommended ? (
                <Typography variant='body2'>No eligible driver is available right now.</Typography>
              ) : null}
              {recommended ? (
                <Button
                  variant={form.driverId === recommended.id ? 'contained' : 'outlined'}
                  onClick={() => patch({ driverId: recommended.id })}
                  disabled={readOnly}
                >
                  <EmployeeAvatar name={recommended.name} photoAttachmentId={recommended.photoAttachmentId} size={24} /> {recommended.name || recommended.id} · recommended
                </Button>
              ) : null}
              {recommended ? <Typography variant='body2' color='text.secondary'>{recommended.explanation}</Typography> : null}
              {eligible.filter(item => item.id !== recommended?.id).map(item => (
                <Button
                  key={item.id}
                  variant={form.driverId === item.id ? 'contained' : 'outlined'}
                  onClick={() => patch({ driverId: item.id })}
                  disabled={readOnly}
                >
                  <EmployeeAvatar name={item.name} photoAttachmentId={item.photoAttachmentId} size={24} /> {item.name || item.id}
                </Button>
              ))}
              {ineligible.length ? (
                <Button variant='text' onClick={() => setShowIneligible(value => !value)}>
                  {showIneligible ? 'Hide unavailable drivers' : 'Unavailable drivers'}
                </Button>
              ) : null}
              {showIneligible ? ineligible.map(item => (
                <Typography key={item.id} variant='body2' color='text.secondary'>{item.name || item.id} · {item.excludedReason}</Typography>
              )) : null}
              {fieldErrors.driver ? <Typography color='error' variant='caption'>{fieldErrors.driver}</Typography> : null}
            </CardContent>
          </Card>
          {laptop ? <Card><CardContent>{actionBar}</CardContent></Card> : null}
        </div>
      </Grid>
      {!laptop ? (
        <Grid size={{ xs: 12 }}>
          <Card sx={{ position: 'sticky', bottom: 0, zIndex: 2 }}>
            <CardContent>{actionBar}</CardContent>
          </Card>
        </Grid>
      ) : null}
    </Grid>
  )
}
