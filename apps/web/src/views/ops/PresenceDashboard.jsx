'use client'

import { useEffect, useMemo, useState } from 'react'

import dynamic from 'next/dynamic'

import { useQuery } from '@tanstack/react-query'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import Chip from '@mui/material/Chip'
import Grid from '@mui/material/Grid'
import MenuItem from '@mui/material/MenuItem'
import Skeleton from '@mui/material/Skeleton'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import { useSession } from '@/contexts/SessionContext'
import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useRealtime } from '@/providers/RealtimeProvider'
import { ErrorAlert, PageHeader } from '@views/access/AccessChrome'
import { EmployeeAvatar } from '@views/shared/EmployeeAvatar'
import { StatusChip, useDebouncedValue } from '@views/shared/ListChrome'

const PresenceMap = dynamic(() => import('./PresenceMap'), { ssr: false, loading: () => <Skeleton variant='rectangular' height={480} /> })

function ageLabel(value, now) {
  if (!value) return 'No update yet'
  if (!now) return 'Updating'
  const seconds = Math.max(0, Math.round((now - new Date(value).getTime()) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  return `${Math.round(seconds / 60)}m ago`
}

function haversineKm(from, to) {
  if (!from || !to) return null
  const radius = 6371
  const dLat = ((to.lat - from.lat) * Math.PI) / 180
  const dLng = ((to.lng - from.lng) * Math.PI) / 180
  const a = Math.sin(dLat / 2) ** 2 + Math.cos((from.lat * Math.PI) / 180) * Math.cos((to.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)))
}

function servicePoint(place) {
  const coords = place?.coordinates
  if (!Array.isArray(coords) || coords.length < 2) return null
  return { lat: coords[1], lng: coords[0] }
}

export default function PresenceDashboard() {
  const session = useSession()
  const canHistory = Boolean(session?.permissions?.includes('tracking.history'))
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [statusFilter, setStatusFilter] = useState('all')
  const [freshnessFilter, setFreshnessFilter] = useState('all')
  const [selectedId, setSelectedId] = useState(null)
  const [historyServiceId, setHistoryServiceId] = useState('')
  const { status: connection, subscribe } = useRealtime()
  const [now, setNow] = useState(null)

  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(timer)
  }, [])

  const presence = useQuery({
    queryKey: ['presence'],
    queryFn: async () => (await api.get('/presence')).data,
    refetchInterval: connection === 'live' ? 30_000 : 10_000
  })

  const { refetch } = presence

  useEffect(() => {
    const stopLocation = subscribe('driver.location.updated', () => refetch())
    const stopTracking = subscribe('driver.tracking.updated', () => refetch())

    return () => {
      stopLocation()
      stopTracking()
    }
  }, [subscribe, refetch])

  const rows = presence.data ?? []
  const filtered = useMemo(() => rows.filter(row => {
    const haystack = [row.name, row.phone, row.vehicle?.registration, ...(row.activeServices ?? []).map(service => service.reference)]
    if (search && !haystack.some(value => String(value || '').toLowerCase().includes(search.toLowerCase()))) return false
    if (statusFilter !== 'all' && row.workState !== statusFilter) return false
    if (freshnessFilter !== 'all' && row.freshness !== freshnessFilter) return false
    return true
  }), [rows, search, statusFilter, freshnessFilter])

  const selected = filtered.find(row => row.driverId === selectedId) || rows.find(row => row.driverId === selectedId) || null

  useEffect(() => {
    if (selectedId && !rows.some(row => row.driverId === selectedId)) setSelectedId(null)
  }, [rows, selectedId])

  useEffect(() => {
    const first = selected?.activeServices?.[0]?.id || ''
    setHistoryServiceId(first)
  }, [selected?.driverId])

  const history = useQuery({
    queryKey: ['driver-locations', selected?.driverId, historyServiceId],
    enabled: Boolean(canHistory && selected?.driverId && historyServiceId),
    queryFn: async () => (await api.get(`/drivers/${selected.driverId}/locations?serviceId=${encodeURIComponent(historyServiceId)}`)).data
  })

  const historyPoints = history.data ?? []
  const trailSegments = []
  let currentSegment = []
  for (const point of historyPoints) {
    const lat = point.coordinates?.[1]
    const lng = point.coordinates?.[0]
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const previous = currentSegment[currentSegment.length - 1]
    if (previous && new Date(point.recordedAt).getTime() - new Date(previous.recordedAt).getTime() > 120_000) {
      if (currentSegment.length > 1) trailSegments.push(currentSegment.map(item => [item.lat, item.lng]))
      currentSegment = []
    }
    currentSegment.push({ lat, lng, recordedAt: point.recordedAt })
  }
  if (currentSegment.length > 1) trailSegments.push(currentSegment.map(item => [item.lat, item.lng]))
  const mapFitKey = `${selectedId || 'all'}:${filtered.map(row => row.driverId).join(',')}:${historyServiceId}`

  const servicePins = (selected?.activeServices ?? []).flatMap(service => {
    const pins = []
    const pickup = servicePoint(service.location)
    const destination = servicePoint(service.destination)
    if (pickup) pins.push({ id: `${service.id}-pickup`, kind: 'pickup', lat: pickup.lat, lng: pickup.lng, label: `${service.reference} pickup` })
    if (destination) pins.push({ id: `${service.id}-destination`, kind: 'destination', lat: destination.lat, lng: destination.lng, label: `${service.reference} destination` })
    return pins
  })

  const summary = {
    active: rows.length,
    enRoute: rows.filter(row => row.workState === 'en_route').length,
    arrived: rows.filter(row => row.workState === 'arrived').length,
    working: rows.filter(row => row.workState === 'busy').length,
    stale: rows.filter(row => row.freshness === 'stale' || row.freshness === 'offline' || row.interrupted).length
  }

  const connectionLabel = connection === 'live' ? 'Live stream' : connection === 'reconnecting' ? 'Reconnecting' : 'Polling'

  return (
    <Box sx={{ overflowX: 'hidden' }}>
      <PageHeader title='Live tracking' subtitle='Drivers currently performing an accepted service. Idle and offered jobs are not tracked.' />
      <ErrorAlert error={presence.error} />
      {presence.error ? <Button className='mbe-4' variant='outlined' onClick={() => presence.refetch()}>Retry</Button> : null}

      <Grid container spacing={4} className='mbe-4'>
        {[
          ['Active drivers', summary.active],
          ['En route', summary.enRoute],
          ['Arrived', summary.arrived],
          ['In progress', summary.working],
          ['Stale or interrupted', summary.stale]
        ].map(([label, value]) => (
          <Grid key={label} size={{ xs: 6, md: 4, lg: 2 }}>
            <Card>
              <CardContent>
                <Typography color='text.secondary'>{label}</Typography>
                {presence.isLoading ? <Skeleton width={48} height={36} /> : <Typography variant='h4'>{value}</Typography>}
              </CardContent>
            </Card>
          </Grid>
        ))}
        <Grid size={{ xs: 12, md: 4, lg: 2 }}>
          <Card>
            <CardContent>
              <Typography color='text.secondary'>Connection</Typography>
              <Chip className='mts-2' color={connection === 'live' ? 'success' : connection === 'reconnecting' ? 'warning' : 'default'} label={connectionLabel} />
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {connection === 'reconnecting' ? <Alert severity='warning' className='mbe-4'>The live stream dropped. The dashboard is reconnecting and polling until it recovers.</Alert> : null}

      <Grid container spacing={4}>
        <Grid size={{ xs: 12, lg: 8 }}>
          <Card sx={{ height: { xs: 420, md: 560, lg: 640 } }}>
            {presence.isLoading ? <Skeleton variant='rectangular' height='100%' /> : (
              <PresenceMap
                drivers={filtered}
                selectedId={selectedId}
                onSelect={setSelectedId}
                trailSegments={trailSegments}
                servicePins={servicePins}
                fitKey={mapFitKey}
              />
            )}
          </Card>
        </Grid>
        <Grid size={{ xs: 12, lg: 4 }}>
          <Card className='mbe-4'>
            <CardContent className='flex flex-col gap-3'>
              <CustomTextField fullWidth label='Search drivers or services' value={searchInput} onChange={event => setSearchInput(event.target.value)} />
              <CustomTextField select fullWidth label='Service status' value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
                <MenuItem value='all'>All active statuses</MenuItem>
                <MenuItem value='assigned'>Accepted</MenuItem>
                <MenuItem value='en_route'>En route</MenuItem>
                <MenuItem value='arrived'>Arrived</MenuItem>
                <MenuItem value='busy'>In progress</MenuItem>
              </CustomTextField>
              <CustomTextField select fullWidth label='Location freshness' value={freshnessFilter} onChange={event => setFreshnessFilter(event.target.value)}>
                <MenuItem value='all'>All freshness</MenuItem>
                <MenuItem value='live'>Live</MenuItem>
                <MenuItem value='stale'>Stale</MenuItem>
                <MenuItem value='offline'>Offline</MenuItem>
                <MenuItem value='no_location'>No location</MenuItem>
              </CustomTextField>
            </CardContent>
          </Card>

          <Card>
            <CardContent>
              <Typography variant='h6' className='mbe-3'>Active drivers</Typography>
              {presence.isLoading ? <Skeleton height={120} /> : null}
              {!presence.isLoading && filtered.length === 0 ? (
                <Alert severity='info'>{rows.length === 0 ? 'No drivers currently on an active service.' : 'No drivers match the current search or filters.'}</Alert>
              ) : null}
              <Box className='flex flex-col gap-2' sx={{ maxHeight: 360, overflow: 'auto' }}>
                {filtered.map(row => (
                  <Box
                    key={row.driverId}
                    onClick={() => setSelectedId(row.driverId)}
                    sx={{
                      p: 2,
                      borderRadius: 1,
                      cursor: 'pointer',
                      border: theme => `1px solid ${selectedId === row.driverId ? theme.palette.primary.main : theme.palette.divider}`
                    }}
                  >
                    <Box className='flex items-center gap-2'>
                      <EmployeeAvatar name={row.name} photoAttachmentId={row.photoAttachmentId} size={32} />
                      <Box>
                        <Typography>{row.name}</Typography>
                        <Typography variant='body2' color='text.secondary'>{row.activeServices?.[0]?.reference || 'Active service'} · {ageLabel(row.lastHeartbeatAt, now)}</Typography>
                      </Box>
                    </Box>
                    <Box className='flex gap-2 mts-2 flex-wrap'>
                      <StatusChip label={row.workState} />
                      <Chip size='small' color={row.freshness === 'live' ? 'success' : row.freshness === 'stale' ? 'warning' : 'error'} label={row.interrupted ? 'Interrupted' : row.freshness} />
                    </Box>
                  </Box>
                ))}
              </Box>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {selected ? (
        <Card className='mbs-4'>
          <CardContent>
            <Box className='flex items-start justify-between gap-4 flex-wrap'>
              <Box className='flex items-center gap-3'>
                <EmployeeAvatar name={selected.name} photoAttachmentId={selected.photoAttachmentId} size={48} />
                <Box>
                  <Typography variant='h5'>{selected.name}</Typography>
                  <Typography color='text.secondary'>{selected.phone || 'No phone recorded'}</Typography>
                  <Typography color='text.secondary'>{selected.vehicle ? `${selected.vehicle.name} · ${selected.vehicle.registration}` : 'No vehicle assigned'}</Typography>
                </Box>
              </Box>
              <Button variant='outlined' onClick={() => setSelectedId(null)}>Clear selection</Button>
            </Box>

            <Grid container spacing={3} className='mbs-4'>
              <Grid size={{ xs: 12, md: 4 }}>
                <Typography color='text.secondary'>Last update</Typography>
                <Typography>{ageLabel(selected.lastHeartbeatAt, now)}</Typography>
                <Typography color='text.secondary' className='mts-2'>GPS accuracy</Typography>
                <Typography>{selected.location?.accuracy != null ? `${Math.round(selected.location.accuracy)} m` : 'Not reported'}</Typography>
              </Grid>
              <Grid size={{ xs: 12, md: 4 }}>
                <Typography color='text.secondary'>Health</Typography>
                <Typography>Device: {selected.deviceHealth || 'Not reported'}</Typography>
                <Typography>Server: {selected.serverHealth || 'ok'}</Typography>
                <Typography>Freshness: {selected.freshness}</Typography>
              </Grid>
              <Grid size={{ xs: 12, md: 4 }}>
                <Typography color='text.secondary'>Straight-line distance</Typography>
                {(selected.activeServices ?? []).map(service => {
                  const pickup = servicePoint(service.location)
                  const here = selected.location ? { lat: selected.location.lat, lng: selected.location.lng } : null
                  const km = haversineKm(here, pickup)
                  return <Typography key={service.id}>{service.reference}: {km == null ? 'Unknown' : `${km.toFixed(1)} km to pickup`}</Typography>
                })}
              </Grid>
            </Grid>

            <Typography variant='h6' className='mbs-4 mbe-2'>Active services</Typography>
            {(selected.activeServices ?? []).map(service => (
              <Box key={service.id} className='flex items-center gap-2 mbe-2'>
                <StatusChip label={service.status} />
                <Typography>{service.reference}</Typography>
              </Box>
            ))}

            {canHistory ? (
              <>
                <CustomTextField
                  select
                  className='mbs-3'
                  label='Service route history'
                  value={historyServiceId}
                  onChange={event => setHistoryServiceId(event.target.value)}
                >
                  {(selected.activeServices ?? []).map(service => (
                    <MenuItem key={service.id} value={service.id}>{service.reference}</MenuItem>
                  ))}
                </CustomTextField>
                {history.isLoading ? <Skeleton height={48} /> : null}
                {history.error ? <ErrorAlert error={history.error} /> : null}
                {!history.isLoading && historyServiceId ? (
                  <Typography className='mts-2' color='text.secondary'>
                    {historyPoints.length} recorded points for this service
                    {historyPoints[0] ? ` · started ${formatWhen(historyPoints[0].recordedAt)}` : ''}
                    {historyPoints.length > 1 ? '. Gaps stay visible on the map as missing segments.' : '.'}
                  </Typography>
                ) : null}
              </>
            ) : (
              <Typography className='mbs-3' color='text.secondary'>Route history requires tracking.history.</Typography>
            )}
          </CardContent>
        </Card>
      ) : null}
    </Box>
  )
}
