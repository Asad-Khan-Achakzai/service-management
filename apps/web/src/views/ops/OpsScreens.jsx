'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { useRouter } from 'next/navigation'

import { looksLikeMapsLink, parseMapsLink } from '@vsp/shared'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import CardHeader from '@mui/material/CardHeader'
import FormControlLabel from '@mui/material/FormControlLabel'
import Grid from '@mui/material/Grid'
import MenuItem from '@mui/material/MenuItem'
import Switch from '@mui/material/Switch'
import Typography from '@mui/material/Typography'

import PasswordField from '@components/PasswordField'
import CustomTextField from '@core/components/mui/TextField'
import { api, newIdempotencyKey } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useSession, useSupportReadOnly } from '@/contexts/SessionContext'
import { ErrorAlert, PageHeader } from '@views/access/AccessChrome'
import { useOpenRecord } from '@/hooks/useOpenRecord'
import AttachmentPreview from './create/AttachmentPreview'
import OfferStatusPanel, { ReadinessChip } from './OfferStatusPanel'
import {
  AddButton,
  DataTable,
  DetailItem,
  DetailsDialog,
  FormDialog,
  ListCard,
  RowActions,
  StatusChip,
  money,
  textMatch,
  useClientTable,
  useDebouncedValue
} from '@views/shared/ListChrome'
import { EmployeeAvatar, EmployeePhotoEditor } from '@views/shared/EmployeeAvatar'
import { RecordDocuments, RecordPhotoEditor, RecordPhotoThumb } from '@views/shared/RecordMedia'
import { applyPendingDocuments, applyPendingPhoto, PendingDocumentsField, PendingFilesField, PendingPhotoField } from '@views/shared/PendingMedia'

function statusColor(status) {
  if (['completed', 'verified', 'posted', 'approved', 'operational', 'active', 'live'].includes(status)) return 'success'
  if (['cancelled', 'rejected', 'disposed', 'suspended'].includes(status)) return 'error'
  if (['draft', 'submitted', 'pending_assignment', 'assigned', 'in_store'].includes(status)) return 'warning'
  
return 'secondary'
}

export function DashboardView() {
  const session = useSession()
  const permissions = new Set(session?.permissions || [])
  const finance = permissions.has('finance.reports.view')
  const operational = finance || permissions.has('services.view') || permissions.has('services.create') || permissions.has('dispatch.assign')
  const dashboard = useQuery({ queryKey: ['dashboard', finance], queryFn: () => api.get('/dashboard'), enabled: operational })
  const data = dashboard.data?.data

  if (session?.user?.realm === 'platform' && !session?.support) {
    return (
      <Card>
        <CardContent>
          <Typography variant='h4'>Platform console</Typography>
          <Typography color='text.secondary'>Create and manage companies from the platform menu.</Typography>
        </CardContent>
      </Card>
    )
  }

  if (!operational) return <DriverView />
  
return (
    <Grid container spacing={4}>
      <Grid size={{ xs: 12 }}>
        <PageHeader title='Operations dashboard' subtitle='Figures come from the ledger and service records.' />
        <ErrorAlert error={dashboard.error} />
      </Grid>
      {[
        ['Dispatchable drivers', data?.dispatchableDrivers ?? 0],
        ['Expenses awaiting approval', data?.expensesAwaitingApproval ?? 0],
        ...(finance
          ? [
              ['Company owes drivers', money(data?.driverBalances?.companyOwesMinor, session?.company?.currency)],
              ['Drivers owe company', money(data?.driverBalances?.driverOwesMinor, session?.company?.currency)]
            ]
          : [])
      ].map(([label, value]) => (
        <Grid key={label} size={{ xs: 12, md: 3 }}>
          <Card>
            <CardContent>
              <Typography color='text.secondary'>{label}</Typography>
              <Typography variant='h4'>{dashboard.isLoading ? '…' : value}</Typography>
            </CardContent>
          </Card>
        </Grid>
      ))}
      <Grid size={{ xs: 12 }}>
        <Card>
          <CardContent>
            <Typography variant='h6'>Services by status</Typography>
            <Typography>{data ? JSON.stringify(data.servicesByStatus || {}) : 'No services yet.'}</Typography>
            <Typography color='text.secondary'>
              {!finance
                ? 'Ledger totals are limited to people who can view financial reports.'
                : dashboard.isLoading || !data
                  ? 'Loading trial balance…'
                  : `Trial balance ${data.trialBalance?.balanced ? 'is balanced' : 'is not balanced'} (${money(data.trialBalance?.debits)} debits).`}
            </Typography>
          </CardContent>
        </Card>
      </Grid>
    </Grid>
  )
}

export function ServicesView() {
  const readOnly = useSupportReadOnly()
  const session = useSession()
  const router = useRouter()
  const client = useQueryClient()
  const currency = session?.company?.currency
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState({ serviceTypeId: '', customerId: '', customerVehicleId: '', address: '', lat: null, lng: null })
  const [pickupError, setPickupError] = useState('')
  const [pickupBusy, setPickupBusy] = useState(false)
  const pickupSeq = useRef(0)
  const [viewId, setViewId] = useState(null)

  useOpenRecord(setViewId)
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [notice, setNotice] = useState('')
  const catalogue = useQuery({ queryKey: ['catalogue'], queryFn: () => api.get('/catalogue') })
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api.get('/customers') })
  const customerDetail = useQuery({ queryKey: ['customer', form.customerId], queryFn: () => api.get(`/customers/${form.customerId}`), enabled: Boolean(form.customerId) })
  const services = useQuery({ queryKey: ['services'], queryFn: () => api.get('/services') })
  const detail = useQuery({ queryKey: ['service', viewId], queryFn: () => api.get(`/services/${viewId}`), enabled: Boolean(viewId) })

  const create = useMutation({
    mutationFn: () => api.post('/services', {
      serviceTypeId: form.serviceTypeId,
      customerId: form.customerId || undefined,
      customerVehicleId: form.customerVehicleId || undefined,
      location: form.lat != null && form.lng != null
        ? { address: form.address || undefined, lat: form.lat, lng: form.lng }
        : (form.address ? { address: form.address } : undefined)
    }, { idempotencyKey: true }),
    onSuccess: result => {
      setNotice(`Draft ${result.data.reference} created.`)
      setFormOpen(false)
      setForm({ serviceTypeId: '', customerId: '', customerVehicleId: '', address: '', lat: null, lng: null })
      setPickupError('')
      client.invalidateQueries({ queryKey: ['services'] })
    }
  })

  const applyPickupText = useCallback(async address => {
    const seq = ++pickupSeq.current
    const parsed = parseMapsLink(address)

    if (parsed.kind === 'not_maps') {
      setPickupError('')
      setForm(current => ({ ...current, address, lat: null, lng: null }))

      return
    }

    if (parsed.kind === 'invalid') {
      setPickupError(parsed.reason)
      setForm(current => ({ ...current, address, lat: null, lng: null }))

      return
    }

    if (parsed.kind === 'coordinates') {
      setPickupError('')
      setForm(current => ({ ...current, address, lat: parsed.lat, lng: parsed.lng }))

      return
    }

    setPickupBusy(true)
    setPickupError('')
    setForm(current => ({ ...current, address, lat: null, lng: null }))
    await new Promise(resolve => setTimeout(resolve, 350))
    if (seq !== pickupSeq.current) return

    try {
      const resolved = await api.post('/maps/resolve-link', { url: parsed.url })

      if (seq !== pickupSeq.current) return
      setForm(current => ({ ...current, address, lat: resolved.data.lat, lng: resolved.data.lng }))
    } catch (error) {
      if (seq !== pickupSeq.current) return
      setPickupError(error instanceof Error ? error.message : 'This Maps link could not be resolved.')
    } finally {
      if (seq === pickupSeq.current) setPickupBusy(false)
    }
  }, [])

  useEffect(() => {
    if (!formOpen) {
      setPickupError('')
      setPickupBusy(false)
    }
  }, [formOpen])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const created = params.get('created')
    const nextNotice = params.get('notice')

    if (nextNotice) setNotice(nextNotice)
    if (created) setViewId(created)
  }, [])

  const matcher = useCallback((row, q) => textMatch(row, q, ['reference', 'status', row => row.customer?.name, row => row.location?.address]), [])
  const table = useClientTable(services.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Services'
        action={readOnly ? null : (
          <div className='flex flex-wrap gap-2'>
            <Button variant='outlined' onClick={() => { create.reset(); setPickupError(''); setFormOpen(true) }}>Catalogue draft</Button>
            <AddButton label='Add Service' onClick={() => router.push('/services/new')} />
          </div>
        )}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search services (reference, status, …)'
        notice={notice}
        onNotice={() => setNotice('')}
        error={services.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={services.isLoading}
          empty='No services yet.'
          rows={table.pageRows}
          columns={[
            { key: 'reference', label: 'Reference', render: row => <Typography fontWeight={500} color='text.primary'>{row.reference}</Typography> },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            { key: 'customer', label: 'Customer', render: row => row.customer?.name || '—' },
            { key: 'net', label: 'Net', render: row => money(row.pricing?.netMinor, currency) },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.reference} onView={() => setViewId(row.id)} /> }
          ]}
        />
      </ListCard>
      <FormDialog
        open={formOpen}
        title='Catalogue draft'
        onClose={() => setFormOpen(false)}
        onSave={() => {
          if (looksLikeMapsLink(form.address) && (form.lat == null || form.lng == null)) {
            setPickupError(pickupError || 'This Maps link is not valid. Paste a Google Maps location link.')

            return
          }

          create.mutate()
        }}
        saveDisabled={!form.serviceTypeId || Boolean(pickupError) || pickupBusy || (looksLikeMapsLink(form.address) && (form.lat == null || form.lng == null))}
        saving={create.isPending}
        error={create.error}
      >
        <Grid size={{ xs: 12, sm: 6 }}>
          <CustomTextField select fullWidth label='Service type' value={form.serviceTypeId} onChange={e => setForm({ ...form, serviceTypeId: e.target.value })}>
            {(catalogue.data?.data?.types || []).map(type => (
              <MenuItem key={type.id} value={type.id}>{type.name}</MenuItem>
            ))}
          </CustomTextField>
        </Grid>
        <Grid size={{ xs: 12, sm: 6 }}>
          <CustomTextField select fullWidth label='Customer' value={form.customerId} onChange={e => setForm({ ...form, customerId: e.target.value, customerVehicleId: '' })}>
            <MenuItem value=''>None</MenuItem>
            {(customers.data?.data || []).map(customer => (
              <MenuItem key={customer.id} value={customer.id}>{customer.name}</MenuItem>
            ))}
          </CustomTextField>
        </Grid>
        <Grid size={{ xs: 12, sm: 6 }}>
          <CustomTextField select fullWidth label='Vehicle' value={form.customerVehicleId} onChange={e => setForm({ ...form, customerVehicleId: e.target.value })}>
            <MenuItem value=''>None</MenuItem>
            {(customerDetail.data?.data?.vehicles || []).map(vehicle => (
              <MenuItem key={vehicle.id} value={vehicle.id}>{vehicle.plate}</MenuItem>
            ))}
          </CustomTextField>
        </Grid>
        <Grid size={{ xs: 12 }}>
          <CustomTextField
            fullWidth
            label='Pickup address or Google Maps / WhatsApp location link'
            value={form.address}
            onChange={e => { void applyPickupText(e.target.value) }}
            error={Boolean(pickupError)}
            helperText={pickupError || (form.lat != null && form.lng != null ? `${form.lat.toFixed(5)}, ${form.lng.toFixed(5)}` : 'Paste a Maps link to store coordinates with the pickup.')}
          />
        </Grid>
        <Grid size={{ xs: 12 }}>
          <Button
            variant='outlined'
            disabled={pickupBusy}
            onClick={async () => {
              try {
                const text = await navigator.clipboard.readText()

                await applyPickupText(text)
              } catch {
                setPickupError('The clipboard could not be read. Paste the link into the pickup field instead.')
              }
            }}
          >
            {pickupBusy ? 'Resolving Maps link…' : 'Paste Maps link'}
          </Button>
        </Grid>
      </FormDialog>
      <DetailsDialog open={Boolean(viewId)} title='Service Details' onClose={() => setViewId(null)} loading={detail.isLoading} error={detail.error} maxWidth='md'>
        {detail.data?.data ? (
          <>
            <DetailItem label='Reference' value={detail.data.data.reference} />
            <DetailItem label='Title' value={detail.data.data.title} />
            <DetailItem label='Status' value={<StatusChip label={detail.data.data.status} color={statusColor(detail.data.data.status)} />} />
            <DetailItem label='Customer' value={detail.data.data.customer?.name} />
            <DetailItem label='Customer phone number' value={detail.data.data.contactPhone?.raw} />
            <DetailItem label='Net' value={money(detail.data.data.pricing?.netMinor, currency)} />
            <DetailItem
              label='Pickup'
              value={[
                detail.data.data.location?.address,
                detail.data.data.location?.coordinates?.length === 2
                  ? `${detail.data.data.location.coordinates[1]}, ${detail.data.data.location.coordinates[0]}`
                  : null
              ].filter(Boolean).join(' · ') || '—'}
              size={{ xs: 12 }}
            />
            {detail.data.data.destination ? (
              <DetailItem
                label='Destination'
                value={[
                  detail.data.data.destination?.address,
                  detail.data.data.destination?.coordinates?.length === 2
                    ? `${detail.data.data.destination.coordinates[1]}, ${detail.data.data.destination.coordinates[0]}`
                    : null
                ].filter(Boolean).join(' · ') || '—'}
                size={{ xs: 12 }}
              />
            ) : null}
            {['assigned', 'pending_assignment'].includes(detail.data.data.status) && session?.permissions?.includes('dispatch.assign') ? (
              <Grid size={{ xs: 12 }}><OfferStatusPanel serviceId={viewId} /></Grid>
            ) : null}
            <DetailItem label='Payment' value={detail.data.data.paymentStatus} />
            <DetailItem label='Date' value={detail.data.data.civilDate} />
            <DetailItem
              label='Notes'
              size={{ xs: 12 }}
              value={detail.data.data.notesFormat === 'html'
                ? <div dangerouslySetInnerHTML={{ __html: String(detail.data.data.notes || '')
                  .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
                  .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
                  .replace(/javascript:/gi, '') }} />
                : (detail.data.data.notesPlain || detail.data.data.notes)}
            />
            {(detail.data.data.intakeAttachments || []).length ? (
              <DetailItem
                label='Intake attachments'
                size={{ xs: 12 }}
                value={(
                  <div>
                    {detail.data.data.intakeAttachments.map(item => (
                      <div key={item.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginBottom: 12 }}>
                        {item.missing ? null : (
                          <div className='flex flex-col gap-1'>
                            <AttachmentPreview item={item} fileId={item.id} />
                          </div>
                        )}
                        <Typography variant='body2'>{item.originalName || item.kind || 'Attachment'} · Retrievable · {item.size ? (item.size < 1024 ? `${item.size} B` : `${Math.round(item.size / 1024)} KB`) : ''}</Typography>
                      </div>
                    ))}
                  </div>
                )}
              />
            ) : null}
            {(detail.data.data.completionAttachments || []).length ? (
              <DetailItem
                label='Completion photos'
                size={{ xs: 12 }}
                value={(
                  <div>
                    {detail.data.data.completionAttachments.map(item => (
                      <div key={item.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginBottom: 12 }}>
                        {item.missing ? null : <AttachmentPreview item={{ ...item, kind: item.kind || 'image' }} fileId={item.id} />}
                        <Typography variant='body2'>{item.originalName || 'Completion photo'} · Retrievable</Typography>
                      </div>
                    ))}
                  </div>
                )}
              />
            ) : detail.data.data.photoAttachmentIds?.length ? (
              <DetailItem label='Completion photos' value='Completion photos are stored but could not be listed.' />
            ) : (
              <DetailItem label='Completion photos' value='No completion photos.' />
            )}
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

const DISPATCH_STATUSES = ['pending_assignment', 'assigned', 'accepted']

export function DispatchView() {
  const readOnly = useSupportReadOnly()
  const session = useSession()
  const client = useQueryClient()
  const canOverride = Boolean(session?.permissions?.includes('dispatch.override'))

  const services = useQuery({
    queryKey: ['services', 'dispatch'],
    queryFn: async () => (await Promise.all(DISPATCH_STATUSES.map(status => api.get(`/services?status=${status}`)))).flatMap(result => result.data)
  })

  const [selected, setSelected] = useState('')
  const [driverId, setDriverId] = useState('')
  const [reason, setReason] = useState('')
  const [overrideReason, setOverrideReason] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const recommendations = useQuery({ queryKey: ['recommendations', selected], queryFn: () => api.get(`/services/${selected}/recommendations`), enabled: Boolean(selected) })
  const selectedService = useQuery({ queryKey: ['service', selected], queryFn: () => api.get(`/services/${selected}`), enabled: Boolean(selected) })
  const service = selectedService.data?.data
  const moving = Boolean(service && ['assigned', 'accepted'].includes(service.status))
  const assignable = Boolean(service && DISPATCH_STATUSES.includes(service.status))
  const driver = (recommendations.data?.data || []).find(row => row.id === driverId)
  const needsOverride = Boolean(driver?.alertBlocked)

  const assign = useMutation({
    mutationFn: () => api.post(`/services/${selected}/${moving ? 'reassign' : 'assign'}`, {
      driverId,
      version: service.version,
      ...(moving ? { reason: reason.trim() } : {}),
      ...(needsOverride ? { overrideReason: overrideReason.trim() } : {})
    }, { idempotencyKey: true }),
    onSuccess: () => {
      setDriverId('')
      setReason('')
      setOverrideReason('')
    },
    onSettled: () => {
      for (const key of ['services', 'service', 'recommendations', 'offer']) client.invalidateQueries({ queryKey: [key] })
    }
  })

  const select = id => {
    setSelected(id)
    setDriverId('')
    setReason('')
    setOverrideReason('')
    assign.reset()
  }

  useOpenRecord(select)

  const matcher = useCallback((row, q) => textMatch(row, q, ['reference', 'status']), [])
  const table = useClientTable(services.data, search, matcher)
  const drivers = (recommendations.data?.data || []).filter(row => row.id !== service?.currentDriverId)

  return (
    <Grid container spacing={4}>
      <Grid size={{ xs: 12 }}>
        <ListCard
          title='Dispatch'
          search={searchInput}
          onSearch={setSearchInput}
          searchPlaceholder='Search services to dispatch'
          error={services.error}
          count={table.filtered.length}
          page={table.page}
          rowsPerPage={table.rowsPerPage}
          onPageChange={table.setPage}
          onRowsPerPageChange={table.setRowsPerPage}
        >
          <DataTable
            loading={services.isLoading}
            empty='Nothing is waiting for a driver.'
            rows={table.pageRows}
            columns={[
              { key: 'reference', label: 'Service', render: row => <Typography fontWeight={row.id === selected ? 700 : 500} color='text.primary'>{row.reference}</Typography> },
              { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
              { key: 'actions', label: 'Actions', render: row => <Button size='small' onClick={() => select(row.id)}>{row.status === 'pending_assignment' ? 'Recommend' : 'View or reassign'}</Button> }
            ]}
          />
        </ListCard>
      </Grid>
      <Grid size={{ xs: 12 }}>
        <ListCard title={service ? `Drivers for ${service.reference}` : 'Recommended drivers'} error={assign.error || recommendations.error || selectedService.error}>
          {selected ? <div className='pli-6 pbe-4'><OfferStatusPanel serviceId={selected} /></div> : null}
          {service && !assignable ? <Alert severity='info' className='mli-6 mbe-4'>This service is {service.status.replaceAll('_', ' ')} and can no longer be given to another driver here.</Alert> : null}
          <DataTable
            loading={Boolean(selected) && recommendations.isLoading}
            empty={selected ? 'No other driver is available.' : 'Select a service to see drivers.'}
            rows={drivers}
            rowKey={row => row.id}
            columns={[
              { key: 'name', label: 'Driver', render: row => <span className='flex items-center gap-2'><EmployeeAvatar name={row.name} photoAttachmentId={row.photoAttachmentId} size={28} />{row.name}</span> },
              { key: 'eligible', label: 'Eligible', render: row => row.eligible ? 'Yes' : row.excludedReason },
              { key: 'alert', label: 'Phone alert', render: row => <ReadinessChip readiness={row.alert} /> },
              { key: 'score', label: 'Score', render: row => row.eligible ? Number(row.score).toFixed(2) : '—' },
              { key: 'use', label: 'Actions', render: row => <Button size='small' variant={row.id === driverId ? 'contained' : 'text'} disabled={!row.eligible || !assignable || (row.alertBlocked && !canOverride)} onClick={() => setDriverId(row.id)}>{row.id === driverId ? 'Selected' : 'Select'}</Button> }
            ]}
          />
          <div className='pli-6 pbs-4 pbe-4 flex flex-col gap-3'>
            {(service?.intakeAttachments || []).length ? (
              <div>
                <Typography variant='subtitle2'>Intake attachments</Typography>
                {service.intakeAttachments.map(item => (
                  <div key={item.id} className='flex items-start gap-2 mbe-2'>
                    {item.missing ? null : <AttachmentPreview item={item} fileId={item.id} />}
                    <Typography variant='body2'>{item.originalName || item.kind || 'Attachment'} · Retrievable</Typography>
                  </div>
                ))}
              </div>
            ) : selected ? <Typography variant='body2' color='text.secondary'>No intake attachments.</Typography> : null}
            {moving && driverId ? <CustomTextField required label='Reason for reassigning' value={reason} onChange={event => setReason(event.target.value)} helperText='The current driver loses this service immediately.' slotProps={{ htmlInput: { maxLength: 300 } }} /> : null}
            {needsOverride ? <CustomTextField required label='This phone cannot receive alerts. Reason for offering anyway' value={overrideReason} onChange={event => setOverrideReason(event.target.value)} slotProps={{ htmlInput: { maxLength: 300 } }} /> : null}
            {readOnly || !assignable ? null : (
              <Button
                variant='contained'
                disabled={!driverId || assign.isPending || selectedService.isFetching || (moving && !reason.trim()) || (needsOverride && !overrideReason.trim())}
                onClick={() => assign.mutate()}
              >
                {moving ? 'Reassign to selected driver' : 'Assign selected driver'}
              </Button>
            )}
            {assign.isSuccess ? <Alert severity='success'>The offer was created. The driver has to accept it.</Alert> : null}
          </div>
        </ListCard>
      </Grid>
    </Grid>
  )
}

async function selfieToJpeg(file) {
  const bitmap = await createImageBitmap(file)
  const longest = Math.max(bitmap.width, bitmap.height)
  const scale = longest > 1280 ? 1280 / longest : 1
  const canvas = document.createElement('canvas')

  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')

  if (!context) throw new Error('The selfie could not be read.')
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const encoded = canvas.toDataURL('image/jpeg', 0.7).split(',')[1]

  if (!encoded) throw new Error('The selfie could not be read.')

  return encoded
}

export function DriverView() {
  const client = useQueryClient()
  const selfieRef = useRef(null)
  const [selfie, setSelfie] = useState(null)
  const [preview, setPreview] = useState('')
  const jobs = useQuery({ queryKey: ['my-jobs'], queryFn: () => api.get('/driver/services'), retry: false })
  const offers = useQuery({ queryKey: ['my-offers'], queryFn: () => api.get('/driver/offers/current'), retry: false, refetchInterval: 15_000 })
  const [rejectReason, setRejectReason] = useState('Too far')
  const workspace = useQuery({ queryKey: ['workspace'], queryFn: () => api.get('/auth/workspace'), retry: false })
  const shift = useQuery({ queryKey: ['driver-shift'], queryFn: () => api.get('/driver/shift'), retry: false })
  const history = useQuery({ queryKey: ['driver-attendance'], queryFn: () => api.get('/driver/attendance'), retry: false })
  const myLeave = useQuery({ queryKey: ['leave-mine'], queryFn: () => api.get('/leave/mine'), retry: false })
  const [leaveForm, setLeaveForm] = useState({ type: 'annual', from: '', to: '', reason: '' })
  const [leaveFiles, setLeaveFiles] = useState([])
  const [correctionFiles, setCorrectionFiles] = useState([])
  const checkedIn = Boolean(workspace.data?.data?.checkedIn || shift.data?.data?.openSession)
  const requireGps = Boolean(workspace.data?.data?.policies?.requireGps)
  const requireSelfie = workspace.data?.data?.policies?.requireSelfie !== false

  useEffect(() => {
    if (!selfie) {
      setPreview('')
      return undefined
    }
    const url = URL.createObjectURL(selfie)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [selfie])

  const checkIn = useMutation({
    mutationFn: async () => {
      if (requireSelfie && !selfie) throw new Error('A selfie is required at check-in.')
      let point = null
      if (requireGps) {
        point = await new Promise((resolve, reject) => {
          if (!navigator.geolocation) reject(new Error('This browser cannot read GPS.'))
          navigator.geolocation.getCurrentPosition(
            position => resolve({ lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy }),
            () => reject(new Error('A GPS fix is required at check-in.')),
            { enableHighAccuracy: true, timeout: 15000 }
          )
        })
      }

      const uploaded = selfie ? await api.post('/files', {
        mime: 'image/jpeg',
        dataBase64: await selfieToJpeg(selfie),
        category: 'selfie'
      }) : null

      return api.post('/driver/check-in', { ...(uploaded ? { selfieAttachmentId: uploaded.data.id } : {}), ...(point || {}) }, { idempotencyKey: true })
    },
    onSuccess: () => {
      setSelfie(null)
      client.invalidateQueries({ queryKey: ['my-jobs'] })
      client.invalidateQueries({ queryKey: ['workspace'] })
      client.invalidateQueries({ queryKey: ['driver-shift'] })
      client.invalidateQueries({ queryKey: ['driver-attendance'] })
    }
  })
  const checkOut = useMutation({
    mutationFn: () => api.post('/driver/check-out', {}, { idempotencyKey: true }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['workspace'] })
      client.invalidateQueries({ queryKey: ['driver-shift'] })
      client.invalidateQueries({ queryKey: ['driver-attendance'] })
    }
  })
  const [exceptionReason, setExceptionReason] = useState('')
  const [correction, setCorrection] = useState({ sessionId: '', requestedCheckOutAt: '', reason: '' })
  const requestException = useMutation({
    mutationFn: async () => {
      if (!selfie) throw new Error('A selfie is required at check-in.')
      if (!exceptionReason.trim()) throw new Error('A reason is required for an exceptional check-in.')
      let point = null
      if (requireGps) {
        point = await new Promise((resolve, reject) => {
          if (!navigator.geolocation) reject(new Error('This browser cannot read GPS.'))
          navigator.geolocation.getCurrentPosition(
            position => resolve({ lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy }),
            () => reject(new Error('A GPS fix is required at check-in.')),
            { enableHighAccuracy: true, timeout: 15000 }
          )
        })
      }
      const uploaded = await api.post('/files', {
        mime: 'image/jpeg',
        dataBase64: await selfieToJpeg(selfie),
        category: 'selfie'
      })
      return api.post('/attendance/exceptions', { reason: exceptionReason, selfieAttachmentId: uploaded.data.id, ...(point || {}) })
    },
    onSuccess: () => {
      setSelfie(null)
      setExceptionReason('')
    }
  })
  async function uploadWorkforceFiles(files) {
    const attachmentIds = []
    for (const item of files) {
      const file = item.file || item
      const body = new FormData()
      body.append('file', file)
      body.append('clientUploadId', item.localId || `workforce-${Date.now()}-${attachmentIds.length}`)
      body.append('category', 'workforce')
      const uploaded = await api.post('/files/upload', body)
      attachmentIds.push(uploaded.data.id)
    }
    return attachmentIds
  }
  const requestCorrection = useMutation({
    mutationFn: async () => api.post(`/attendance/${correction.sessionId}/corrections`, { requestedCheckOutAt: new Date(correction.requestedCheckOutAt).toISOString(), reason: correction.reason, attachmentIds: await uploadWorkforceFiles(correctionFiles) }),
    onSuccess: () => {
      setCorrection({ sessionId: '', requestedCheckOutAt: '', reason: '' })
      setCorrectionFiles([])
    }
  })
  const requestLeave = useMutation({
    mutationFn: async () => api.post('/leave', { type: leaveForm.type, from: leaveForm.from, to: leaveForm.to, reason: leaveForm.reason || undefined, attachmentIds: await uploadWorkforceFiles(leaveFiles) }),
    onSuccess: () => {
      setLeaveForm({ type: 'annual', from: '', to: '', reason: '' })
      setLeaveFiles([])
      client.invalidateQueries({ queryKey: ['leave-mine'] })
    }
  })

  const refresh = () => client.invalidateQueries({ queryKey: ['my-jobs'] })

  const respond = useMutation({
    mutationFn: ({ id, decision }) => api.post(`/driver/assignments/${id}/respond`, { decision, reason: decision === 'rejected' ? rejectReason : undefined }),
    onSuccess: () => {
      refresh()
      client.invalidateQueries({ queryKey: ['my-offers'] })
    }
  })

  const advance = useMutation({
    mutationFn: ({ id, to, version }) => api.post(`/driver/services/${id}/advance`, { to, version }),
    onSuccess: refresh
  })

  const [completeJob, setCompleteJob] = useState(null)
  const [completionPhotos, setCompletionPhotos] = useState([])
  const [viewJobId, setViewJobId] = useState('')

  useOpenRecord(setViewJobId)
  const viewJob = useQuery({ queryKey: ['driver-job', viewJobId], queryFn: () => api.get(`/driver/services/${viewJobId}`), enabled: Boolean(viewJobId) })
  const complete = useMutation({
    mutationFn: async row => {
      const photoAttachmentIds = []
      const nextPhotos = []
      for (const photo of completionPhotos) {
        if (photo.id) {
          photoAttachmentIds.push(photo.id)
          nextPhotos.push(photo)
          continue
        }
        const uploaded = await api.post('/files', { mime: 'image/jpeg', dataBase64: photo.dataBase64, category: 'service' })
        photoAttachmentIds.push(uploaded.data.id)
        nextPhotos.push({ ...photo, id: uploaded.data.id })
      }
      setCompletionPhotos(nextPhotos)
      if (row.type?.requirements?.photos && photoAttachmentIds.length === 0) throw new Error('This service requires at least one photo before completion.')
      return api.post(`/driver/services/${row.id}/complete`, {
        version: row.version,
        payments: row.pricing?.netMinor
          ? [{ sourceKey: `cash-${row.id}`, amountMinor: row.pricing.netMinor, method: 'cash', receiverType: 'driver' }]
          : [],
        photoAttachmentIds
      }, { idempotencyKey: true })
    },
    onSuccess: () => {
      setCompleteJob(null)
      setCompletionPhotos([])
      refresh()
    }
  })

  const next = { accepted: 'en_route', en_route: 'arrived', arrived: 'in_progress' }
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const matcher = useCallback((row, q) => textMatch(row, q, ['reference', 'status', row => row.location?.address]), [])
  const table = useClientTable(jobs.data?.data, search, matcher)

  const currentShift = shift.data?.data?.current
  const timeZone = shift.data?.data?.timeZone || workspace.data?.data?.timezone || workspace.data?.data?.company?.timezone || 'Asia/Dubai'
  const minutesLabel = value => `${String(Math.floor(Number(value || 0) / 60)).padStart(2, '0')}:${String(Number(value || 0) % 60).padStart(2, '0')}`
  const openSession = shift.data?.data?.openSession
  const punctualityLabel = value => ({ early: 'Early', on_time: 'On time', late: 'Late', exceptional: 'Exceptional', unscheduled: 'Unscheduled' }[value] || value)
  const punctualityOffset = openSession?.punctuality === 'early'
    ? `${openSession.earlyMinutes ?? 0} min before scheduled start`
    : openSession?.punctuality === 'late'
      ? `${openSession.lateMinutes ?? 0} min after scheduled start`
      : 'at scheduled start'

  return (
    <Grid container spacing={4}>
      <Grid size={{ xs: 12 }}>
        <Card>
          <CardHeader title='Attendance' subheader={checkedIn ? 'Checked in' : 'Not checked in'} />
          <CardContent className='flex flex-col gap-3'>
            <Typography>{currentShift ? `${currentShift.name} · ${minutesLabel(currentShift.startMinutes)}–${minutesLabel(currentShift.endMinutes)} · grace ${currentShift.graceMinutes} min` : 'No shift is assigned for today.'}</Typography>
            {openSession ? <Typography>Checked in at {formatWhen(openSession.checkInAt, timeZone)} · scheduled start {formatWhen(openSession.shiftSnapshot?.scheduledStartAt, timeZone)} · {punctualityLabel(openSession.punctuality)} · {punctualityOffset}</Typography> : null}
            {requireGps ? <Typography color='text.secondary'>A GPS fix is required at check-in.</Typography> : null}
            {!checkedIn ? (
              <div className='flex flex-wrap items-center gap-3'>
                <input ref={selfieRef} type='file' accept='image/*' capture='user' hidden onChange={event => setSelfie(event.target.files?.[0] || null)} />
                <Button variant='outlined' onClick={() => selfieRef.current?.click()}>{selfie ? 'Retake selfie' : 'Take selfie'}</Button>
                <Button variant='contained' onClick={() => checkIn.mutate()} disabled={checkIn.isPending || (requireSelfie && !selfie)}>Check in</Button>
              </div>
            ) : (
              <Button variant='contained' onClick={() => checkOut.mutate()} disabled={checkOut.isPending}>Check out</Button>
            )}
            {preview ? <img src={preview} alt='Selfie preview' style={{ maxWidth: 240, borderRadius: 12 }} /> : <Typography color='text.secondary'>{checkedIn ? 'Attendance is online only.' : requireSelfie ? 'A selfie is required before check-in.' : 'A selfie is optional for check-in.'}</Typography>}
            {!checkedIn ? (
              <div className='flex flex-col gap-3'>
                <CustomTextField label='Exceptional check-in reason' value={exceptionReason} onChange={event => setExceptionReason(event.target.value)} />
                <Button variant='outlined' onClick={() => requestException.mutate()} disabled={requestException.isPending || !selfie || !exceptionReason.trim()}>Request exceptional check-in</Button>
              </div>
            ) : null}
            <ErrorAlert error={checkIn.error || checkOut.error || shift.error || requestException.error || requestCorrection.error || requestLeave.error || myLeave.error} />
            {requestException.isSuccess ? <Typography color='success.main'>Exceptional check-in requested. A manager must approve it before attendance starts.</Typography> : null}
            <Typography variant='h6'>Attendance history</Typography>
            {(history.data?.data || []).slice(0, 8).map(row => (
              <div key={row.id} className='flex flex-col gap-2'>
                <Typography>{row.date} · checked in {formatWhen(row.checkInAt, row.timeZone || timeZone)} · scheduled start {formatWhen(row.shiftSnapshot?.scheduledStartAt, row.timeZone || timeZone)} · {punctualityLabel(row.punctuality) || row.lifecycle} · {row.punctuality === 'early' ? `${row.earlyMinutes ?? 0} min before scheduled start` : `${row.lateMinutes ?? 0} min after scheduled start`} · hours {row.hoursStatus === 'confirmed' ? `${row.workedMinutes ?? 0} min` : 'Unconfirmed'}</Typography>
                {row.hoursStatus !== 'confirmed' ? <Button size='small' onClick={() => setCorrection({ sessionId: row.id, requestedCheckOutAt: '', reason: '' })}>Request check-out correction</Button> : null}
              </div>
            ))}
            {correction.sessionId ? (
              <div className='flex flex-col gap-3'>
                <CustomTextField type='datetime-local' label='Requested check-out' value={correction.requestedCheckOutAt} onChange={event => setCorrection({ ...correction, requestedCheckOutAt: event.target.value })} />
                <CustomTextField label='Correction reason' value={correction.reason} onChange={event => setCorrection({ ...correction, reason: event.target.value })} />
                <PendingFilesField files={correctionFiles} onChange={setCorrectionFiles} max={2} label='Correction attachments are optional. Maximum 2.' />
                <Button variant='contained' onClick={() => requestCorrection.mutate()} disabled={!correction.requestedCheckOutAt || !correction.reason.trim() || requestCorrection.isPending}>Submit correction</Button>
              </div>
            ) : null}
            <Typography variant='h6'>Leave</Typography>
            <CustomTextField select label='Leave type' value={leaveForm.type} onChange={event => setLeaveForm({ ...leaveForm, type: event.target.value })} SelectProps={{ native: true }}>
              <option value='annual'>Annual</option>
              <option value='sick'>Sick</option>
              <option value='unpaid'>Unpaid</option>
            </CustomTextField>
            <CustomTextField type='date' label='From' value={leaveForm.from} onChange={event => setLeaveForm({ ...leaveForm, from: event.target.value })} />
            <CustomTextField type='date' label='To' value={leaveForm.to} onChange={event => setLeaveForm({ ...leaveForm, to: event.target.value })} />
            <CustomTextField label='Leave reason' value={leaveForm.reason} onChange={event => setLeaveForm({ ...leaveForm, reason: event.target.value })} />
            <PendingFilesField files={leaveFiles} onChange={setLeaveFiles} max={2} label='Leave attachments are optional. Maximum 2.' />
            <Button variant='outlined' onClick={() => requestLeave.mutate()} disabled={!leaveForm.from || !leaveForm.to || requestLeave.isPending}>Request leave</Button>
            {(myLeave.data?.data || []).map(row => (
              <div key={row.id}>
                <Typography>{row.type} · {row.from} to {row.to} · {row.status}{row.reason ? ` · ${row.reason}` : ''}</Typography>
                {(row.attachments || []).map(item => <AttachmentPreview key={item.id} item={item} fileId={item.id} />)}
              </div>
            ))}
          </CardContent>
        </Card>
      </Grid>
      {(offers.data?.data?.offers || []).length ? (
        <Grid size={{ xs: 12 }}>
          <Card>
            <CardHeader title='Open offers' subheader='Answers are sent immediately. They are never queued.' />
            <CardContent className='flex flex-col gap-3'>
              <CustomTextField select label='Reason if you reject' value={rejectReason} onChange={event => setRejectReason(event.target.value)}>
                {['Too far', 'Vehicle problem', 'On another job', 'Unwell', 'Other'].map(reason => <MenuItem key={reason} value={reason}>{reason}</MenuItem>)}
              </CustomTextField>
              {offers.data.data.offers.map(offer => (
                <div key={offer.id} className='flex flex-wrap items-center gap-2'>
                  <Typography>{offer.service?.reference} · {offer.service?.type || offer.service?.title} · expires {formatWhen(offer.expiresAt)}</Typography>
                  <Button size='small' variant='contained' disabled={respond.isPending} onClick={() => respond.mutate({ id: offer.id, decision: 'accepted' })}>Accept</Button>
                  <Button size='small' color='warning' disabled={respond.isPending} onClick={() => respond.mutate({ id: offer.id, decision: 'rejected' })}>Reject</Button>
                </div>
              ))}
            </CardContent>
          </Card>
        </Grid>
      ) : null}
      <Grid size={{ xs: 12 }}>
    <ListCard
      title='My jobs'
      search={searchInput}
      onSearch={setSearchInput}
      searchPlaceholder='Search jobs'
      error={jobs.error || advance.error || respond.error || complete.error}
      count={table.filtered.length}
      page={table.page}
      rowsPerPage={table.rowsPerPage}
      onPageChange={table.setPage}
      onRowsPerPageChange={table.setRowsPerPage}
    >
      <DataTable
        loading={jobs.isLoading}
        empty='No jobs are assigned to you.'
        rows={table.pageRows}
        columns={[
          { key: 'reference', label: 'Job', render: row => <Typography fontWeight={500} color='text.primary'>{row.reference}</Typography> },
          { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
          { key: 'where', label: 'Where', render: row => row.location?.address || '—' },
          {
            key: 'go',
            label: 'Actions',
            render: row => (
              <div className='flex gap-2 flex-wrap'>
                {row.status === 'assigned' && row.currentAssignmentId ? (
                  <>
                    <Button size='small' variant='contained' onClick={() => respond.mutate({ id: row.currentAssignmentId, decision: 'accepted' })}>Accept</Button>
                    <Button size='small' color='warning' onClick={() => respond.mutate({ id: row.currentAssignmentId, decision: 'rejected' })}>Reject</Button>
                  </>
                ) : null}
                {next[row.status] ? <Button size='small' onClick={() => advance.mutate({ id: row.id, to: next[row.status], version: row.version })}>Mark {next[row.status].replaceAll('_', ' ')}</Button> : null}
                {row.status === 'in_progress' ? <Button size='small' variant='contained' onClick={() => { setCompleteJob(row); setCompletionPhotos([]) }}>Complete</Button> : null}
                <Button size='small' onClick={() => setViewJobId(row.id)}>View media</Button>
                {row.location?.coordinates ? (
                  <Button size='small' component='a' href={`https://www.google.com/maps?q=${row.location.coordinates[1]},${row.location.coordinates[0]}`} target='_blank' rel='noreferrer'>Navigate</Button>
                ) : null}
              </div>
            )
          }
        ]}
      />
    </ListCard>
      </Grid>
      {completeJob ? (
        <Grid size={{ xs: 12 }}>
          <Card>
            <CardContent className='flex flex-col gap-3'>
              <Typography variant='h6'>Complete {completeJob.reference}</Typography>
              <Typography variant='body2'>{completeJob.type?.requirements?.photos ? 'This service requires at least one completion photo.' : 'Completion photos are optional. Maximum 6.'}</Typography>
              {completionPhotos.map((photo, index) => (
                <div key={photo.localId} className='flex items-center gap-2'>
                  <AttachmentPreview item={{ kind: 'image' }} blob={photo.blob} fileId={photo.id} />
                  <Button size='small' component='label'>
                    Retake
                    <input hidden type='file' accept='image/*' capture='environment' onChange={async event => {
                      const file = event.target.files?.[0]
                      event.target.value = ''
                      if (!file) return
                      const dataBase64 = await selfieToJpeg(file)
                      setCompletionPhotos(current => current.map((item, itemIndex) => itemIndex === index ? { localId: `${Date.now()}`, blob: file, dataBase64 } : item))
                    }} />
                  </Button>
                  <Button size='small' onClick={() => setCompletionPhotos(current => current.filter((_, itemIndex) => itemIndex !== index))}>Remove</Button>
                </div>
              ))}
              {completionPhotos.length < 6 ? (
                <Button component='label' variant='outlined'>
                  Add completion photo
                  <input hidden type='file' accept='image/*' capture='environment' onChange={async event => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (!file) return
                    const dataBase64 = await selfieToJpeg(file)
                    setCompletionPhotos(current => [...current, { localId: `${Date.now()}`, blob: file, dataBase64 }])
                  }} />
                </Button>
              ) : null}
              {complete.error ? <Alert severity='error'>{complete.error.message}</Alert> : null}
              <div className='flex gap-2'>
                <Button variant='contained' disabled={complete.isPending} onClick={() => complete.mutate(completeJob)}>Submit completion</Button>
                <Button onClick={() => { setCompleteJob(null); setCompletionPhotos([]) }}>Cancel</Button>
              </div>
            </CardContent>
          </Card>
        </Grid>
      ) : null}
      {viewJobId ? (
        <Grid size={{ xs: 12 }}>
          <Card>
            <CardContent className='flex flex-col gap-3'>
              <Typography variant='h6'>{viewJob.data?.data?.reference || 'Job media'}</Typography>
              {(viewJob.data?.data?.intakeAttachments || []).length ? viewJob.data.data.intakeAttachments.map(item => (
                <div key={item.id} className='flex items-start gap-2'>
                  {item.missing ? null : <AttachmentPreview item={item} fileId={item.id} />}
                  <Typography variant='body2'>{item.originalName || item.kind || 'Intake attachment'} · Retrievable</Typography>
                </div>
              )) : <Typography variant='body2'>No intake attachments.</Typography>}
              {(viewJob.data?.data?.completionAttachments || []).length ? viewJob.data.data.completionAttachments.map(item => (
                <div key={item.id} className='flex items-start gap-2'>
                  {item.missing ? null : <AttachmentPreview item={{ ...item, kind: item.kind || 'image' }} fileId={item.id} />}
                  <Typography variant='body2'>{item.originalName || 'Completion photo'} · Retrievable</Typography>
                </div>
              )) : <Typography variant='body2'>No completion photos.</Typography>}
              <Button onClick={() => setViewJobId('')}>Close</Button>
            </CardContent>
          </Card>
        </Grid>
      ) : null}
    </Grid>
  )
}

export function CatalogueView() {
  const readOnly = useSupportReadOnly()
  const client = useQueryClient()
  const catalogue = useQuery({ queryKey: ['catalogue'], queryFn: () => api.get('/catalogue') })

  const seed = useMutation({
    mutationFn: () => api.post('/catalogue/seed', {}),
    onSuccess: () => {
      setNotice('Default vehicle services loaded.')
      client.invalidateQueries({ queryKey: ['catalogue'] })
    }
  })

  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [viewItem, setViewItem] = useState(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [form, setForm] = useState({ categoryName: '', name: '', code: '', method: 'flat', defaultCharge: '', perKm: '' })
  const [notice, setNotice] = useState('')

  const save = useMutation({
    mutationFn: async () => {
      const categories = catalogue.data?.data?.categories || []
      let category = categories.find(item => item.name.toLowerCase() === form.categoryName.trim().toLowerCase())

      if (!category) {
        const created = await api.post('/catalogue/categories', { name: form.categoryName.trim() })

        category = created.data
      }

      
return api.post('/catalogue/types', {
        categoryId: category.id,
        name: form.name.trim(),
        code: form.code.trim(),
        pricing: {
          method: form.method,
          defaultChargeMinor: Math.round(Number(form.defaultCharge || 0) * 100),
          perKmMinor: Math.round(Number(form.perKm || 0) * 100)
        }
      })
    },
    onSuccess: () => {
      setNotice(editItem ? 'Service type published as a new version.' : 'Service type created.')
      setFormOpen(false)
      client.invalidateQueries({ queryKey: ['catalogue'] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['name', 'code']), [])
  const table = useClientTable(catalogue.data?.data?.types, search, matcher)

  const openForm = item => {
    setEditItem(item || null)
    setForm(item ? {
      categoryName: (catalogue.data?.data?.categories || []).find(category => category.id === item.categoryId)?.name || '',
      name: item.name || '',
      code: item.code || '',
      method: item.currentVersion?.pricing?.method || 'flat',
      defaultCharge: item.currentVersion?.pricing?.defaultChargeMinor != null ? String(item.currentVersion.pricing.defaultChargeMinor / 100) : '',
      perKm: item.currentVersion?.pricing?.perKmMinor != null ? String(item.currentVersion.pricing.perKmMinor / 100) : ''
    } : { categoryName: '', name: '', code: '', method: 'flat', defaultCharge: '', perKm: '' })
    save.reset()
    setFormOpen(true)
  }

  return (
    <>
      <ListCard
        title='Service catalogue'
        action={
          readOnly ? null : (
            <div className='flex flex-wrap gap-2'>
              <Button variant='outlined' onClick={() => seed.mutate()} disabled={seed.isPending}>Load default vehicle services</Button>
              <AddButton label='Add Type' onClick={() => openForm()} />
            </div>
          )
        }
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search catalogue (name, code, …)'
        notice={notice}
        onNotice={() => setNotice('')}
        error={catalogue.error || seed.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={catalogue.isLoading}
          empty='No service types yet.'
          rows={table.pageRows}
          columns={[
            { key: 'name', label: 'Type', render: row => <Typography fontWeight={500} color='text.primary'>{row.name}</Typography> },
            { key: 'code', label: 'Code' },
            { key: 'version', label: 'Version', render: row => row.currentVersion?.version ?? '—' },
            { key: 'price', label: 'Default', render: row => money(row.currentVersion?.pricing?.defaultChargeMinor) },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.name} onView={() => setViewItem(row)} onEdit={readOnly ? undefined : () => openForm(row)} /> }
          ]}
        />
      </ListCard>
      <FormDialog
        open={formOpen}
        title={editItem ? 'Publish new version' : 'Add Type'}
        onClose={() => setFormOpen(false)}
        onSave={() => save.mutate()}
        saveDisabled={!form.categoryName.trim() || !form.name.trim() || !form.code.trim()}
        saving={save.isPending}
        error={save.error}
      >
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Category' value={form.categoryName} onChange={e => setForm({ ...form, categoryName: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Name' value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Code' value={form.code} disabled={Boolean(editItem)} onChange={e => setForm({ ...form, code: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}>
          <CustomTextField select fullWidth label='Pricing' value={form.method} onChange={e => setForm({ ...form, method: e.target.value })}>
            <MenuItem value='flat'>Flat</MenuItem>
            <MenuItem value='per_km'>Per km</MenuItem>
            <MenuItem value='callout_plus_distance'>Callout plus distance</MenuItem>
          </CustomTextField>
        </Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Default charge (AED)' value={form.defaultCharge} onChange={e => setForm({ ...form, defaultCharge: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Per km (AED)' value={form.perKm} onChange={e => setForm({ ...form, perKm: e.target.value })} /></Grid>
      </FormDialog>
      <DetailsDialog open={Boolean(viewItem)} title='Service Type Details' onClose={() => setViewItem(null)} onEdit={!readOnly && viewItem ? () => { const item = viewItem;

 setViewItem(null); openForm(item) } : undefined}>
        {viewItem ? (
          <>
            <DetailItem label='Name' value={viewItem.name} />
            <DetailItem label='Code' value={viewItem.code} />
            <DetailItem label='Version' value={viewItem.currentVersion?.version} />
            <DetailItem label='Method' value={viewItem.currentVersion?.pricing?.method} />
            <DetailItem label='Default charge' value={money(viewItem.currentVersion?.pricing?.defaultChargeMinor)} />
            <DetailItem label='Per km' value={money(viewItem.currentVersion?.pricing?.perKmMinor)} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function PeopleView() {
  const readOnly = useSupportReadOnly()
  const session = useSession()
  const client = useQueryClient()
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: () => api.get('/drivers') })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewId, setViewId] = useState(null)

  useOpenRecord(setViewId)
  const [form, setForm] = useState({ name: '', email: '', password: '', phone: '', licenceNumber: '', joiningDate: '', leavingDate: '' })
  const [photo, setPhoto] = useState({ file: null, remove: false })
  const [pendingDocs, setPendingDocs] = useState([])
  const savedRef = useRef(null)
  const createKeyRef = useRef(null)
  const createFailedDefinitiveRef = useRef(false)
  const [notice, setNotice] = useState('')
  const canManageDocuments = Boolean(session?.permissions?.includes('documents.manage'))
  const detail = useQuery({ queryKey: ['driver', viewId], queryFn: () => api.get(`/drivers/${viewId}`), enabled: Boolean(viewId) })

  const updateForm = next => {
    setForm(next)

    if (!editItem && !savedRef.current && createFailedDefinitiveRef.current) {
      createKeyRef.current = newIdempotencyKey()
      createFailedDefinitiveRef.current = false
    }
  }

  const save = useMutation({
    mutationFn: async () => {
      const existing = editItem || savedRef.current
      let record = existing

      if (existing) {
        const patch = {
          name: form.name.trim(),
          phone: form.phone.trim(),
          licenceNumber: form.licenceNumber.trim(),
          joiningDate: form.joiningDate || null,
          leavingDate: form.leavingDate || null
        }

        if (!existing.userId) patch.email = form.email.trim()
        await api.patch(`/drivers/${existing.id}`, patch)
      } else {
        if (form.password && form.password.length < 10) {
          throw new Error('Password must be at least 10 characters.')
        }

        if (!createKeyRef.current) createKeyRef.current = newIdempotencyKey()

        try {
          const created = await api.post('/drivers', {
            name: form.name.trim(),
            email: form.email.trim() || undefined,
            password: form.password || undefined,
            phone: form.phone.trim() || undefined,
            licenceNumber: form.licenceNumber.trim() || undefined,
            joiningDate: form.joiningDate || undefined,
            leavingDate: form.leavingDate || undefined
          }, { idempotencyKey: createKeyRef.current })

          record = { ...created.data, userId: created.data.user?.id ?? created.data.userId ?? null }
          savedRef.current = record
          createFailedDefinitiveRef.current = false
        } catch (err) {
          const status = err?.status

          if (status && status >= 400 && status < 500) createFailedDefinitiveRef.current = true
          throw err
        }
      }

      try {
        await applyPendingPhoto({
          file: photo.file,
          remove: photo.remove,
          existingId: existing?.photoAttachmentId || null,
          category: 'profile',
          savePath: `/employees/${record.employeeId}/photo`,
          deletePath: `/employees/${record.employeeId}/photo`,
          square: true
        })
        if (canManageDocuments && pendingDocs.length) {
          await applyPendingDocuments('employee', record.employeeId, pendingDocs)
        }
      } catch (err) {
        throw new Error(`${existing ? 'Driver saved' : 'Driver created'}, but media could not be saved. ${err instanceof Error ? err.message : ''}`.trim())
      }

      return record
    },
    onSuccess: () => {
      setNotice(editItem ? 'Driver updated.' : 'Driver created.')
      savedRef.current = null
      createKeyRef.current = null
      createFailedDefinitiveRef.current = false
      setFormOpen(false)
      setSearchInput('')
      client.invalidateQueries({ queryKey: ['drivers'] })
      if (viewId) client.invalidateQueries({ queryKey: ['driver', viewId] })
    }
  })

  const dispatchable = useMutation({
    mutationFn: ({ id, value }) => api.patch(`/drivers/${id}/dispatchable`, { dispatchable: value }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['drivers'] })
      if (viewId) client.invalidateQueries({ queryKey: ['driver', viewId] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['name', 'code', 'phone', 'email', 'licenceNumber']), [])
  const table = useClientTable(drivers.data?.data, search, matcher)

  const openForm = item => {
    setEditItem(item || null)
    savedRef.current = null
    createKeyRef.current = item ? null : newIdempotencyKey()
    createFailedDefinitiveRef.current = false
    setPhoto({ file: null, remove: false })
    setPendingDocs([])
    setForm(item ? {
      name: item.name || '',
      email: item.email || '',
      password: '',
      phone: item.phone || '',
      licenceNumber: item.licenceNumber || '',
      joiningDate: item.joiningDate || '',
      leavingDate: item.leavingDate || ''
    } : { name: '', email: '', password: '', phone: '', licenceNumber: '', joiningDate: '', leavingDate: '' })
    save.reset()
    setFormOpen(true)
  }

  return (
    <>
      <ListCard
        title='Drivers'
        action={readOnly ? null : <AddButton label='Add Driver' onClick={() => openForm()} />}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search drivers (name, phone, …)'
        notice={notice}
        onNotice={() => setNotice('')}
        error={drivers.error || dispatchable.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={drivers.isLoading}
          empty='No drivers yet.'
          rows={table.pageRows}
          columns={[
            { key: 'name', label: 'Name', render: row => <span className='flex items-center gap-2'><EmployeeAvatar name={row.name} photoAttachmentId={row.photoAttachmentId} /><Typography fontWeight={500} color='text.primary'>{row.name}</Typography></span> },
            { key: 'code', label: 'Employee' },
            { key: 'phone', label: 'Phone' },
            { key: 'dispatchable', label: 'Dispatchable', render: row => <StatusChip label={row.dispatchable ? 'Yes' : 'No'} color={row.dispatchable ? 'success' : 'warning'} /> },
            { key: 'liveServiceCount', label: 'Live jobs' },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.name} onView={() => setViewId(row.id)} onEdit={readOnly ? undefined : () => openForm(row)} /> }
          ]}
        />
      </ListCard>
      <FormDialog
        open={formOpen}
        title={editItem ? 'Edit Driver' : 'Add Driver'}
        onClose={() => {
          setFormOpen(false)
          createKeyRef.current = null
          createFailedDefinitiveRef.current = false
        }}
        onSave={() => save.mutate()}
        saveDisabled={!form.name.trim()}
        saving={save.isPending}
        error={save.error}
      >
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Name' autoComplete='name' value={form.name} onChange={e => updateForm({ ...form, name: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Phone' autoComplete='tel' value={form.phone} onChange={e => updateForm({ ...form, phone: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Email' autoComplete='off' value={form.email} disabled={Boolean(editItem?.userId)} helperText={editItem?.userId ? 'Login email changes use the verified email-change flow on Users.' : undefined} onChange={e => updateForm({ ...form, email: e.target.value })} /></Grid>
        {!editItem ? <Grid size={{ xs: 12, sm: 6 }}><PasswordField fullWidth label='Password' autoComplete='new-password' value={form.password} onChange={e => updateForm({ ...form, password: e.target.value })} helperText='At least 10 characters' /></Grid> : null}
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Licence number' autoComplete='off' value={form.licenceNumber} onChange={e => updateForm({ ...form, licenceNumber: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth type='date' label='Joining date' value={form.joiningDate} onChange={e => updateForm({ ...form, joiningDate: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth type='date' label='Leaving date' value={form.leavingDate} onChange={e => updateForm({ ...form, leavingDate: e.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}>
          <PendingPhotoField
            label='Driver photo'
            name={form.name}
            existingId={editItem?.photoAttachmentId}
            file={photo.file}
            removeExisting={photo.remove}
            onFile={file => setPhoto({ file, remove: false })}
            onClear={() => setPhoto({ file: null, remove: Boolean(editItem?.photoAttachmentId) })}
            variant='avatar'
            disabled={save.isPending}
          />
        </Grid>
        {canManageDocuments && !editItem ? (
          <Grid size={{ xs: 12 }}>
            <PendingDocumentsField docs={pendingDocs} onChange={setPendingDocs} disabled={save.isPending} />
          </Grid>
        ) : null}
        {canManageDocuments && editItem?.employeeId ? (
          <Grid size={{ xs: 12 }}>
            <RecordDocuments ownerType='employee' ownerId={editItem.employeeId} canView canManage />
          </Grid>
        ) : null}
      </FormDialog>
      <DetailsDialog
        open={Boolean(viewId)}
        title='Driver Details'
        onClose={() => setViewId(null)}
        loading={detail.isLoading}
        error={detail.error}
        onEdit={!readOnly && detail.data?.data ? () => { const item = detail.data.data;

 setViewId(null); openForm(item) } : undefined}
      >
        {detail.data?.data ? (
          <>
            <Grid size={{ xs: 12 }}>
              <EmployeePhotoEditor
                employeeId={detail.data.data.employeeId}
                name={detail.data.data.name}
                photoAttachmentId={detail.data.data.photoAttachmentId}
                canEdit={!readOnly}
                onChanged={() => {
                  client.invalidateQueries({ queryKey: ['drivers'] })
                  client.invalidateQueries({ queryKey: ['driver', viewId] })
                }}
              />
            </Grid>
            <DetailItem label='Name' value={detail.data.data.name} />
            <DetailItem label='Employee' value={detail.data.data.code} />
            <DetailItem label='Phone' value={detail.data.data.phone} />
            <DetailItem label='Email' value={detail.data.data.email} />
            <DetailItem label='Licence' value={detail.data.data.licenceNumber} />
            <Grid size={{ xs: 12 }}>
              <RecordDocuments ownerType='employee' ownerId={detail.data.data.employeeId} canView={Boolean(session?.permissions?.includes('documents.view'))} canManage={!readOnly && Boolean(session?.permissions?.includes('documents.manage'))} />
            </Grid>
            <DetailItem label='Joining date' value={detail.data.data.joiningDate} />
            <DetailItem label='Leaving date' value={detail.data.data.leavingDate} />
            <DetailItem label='Live jobs' value={detail.data.data.liveServiceCount} />
            {readOnly ? (
              <DetailItem label='Dispatchable' value={detail.data.data.dispatchable ? 'Yes' : 'No'} />
            ) : (
              <Grid size={{ xs: 12 }}>
                <FormControlLabel
                  control={<Switch checked={Boolean(detail.data.data.dispatchable)} onChange={event => dispatchable.mutate({ id: detail.data.data.id, value: event.target.checked })} />}
                  label='Dispatchable'
                />
              </Grid>
            )}
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function SimpleList({ title, path, columns, empty }) {
  const query = useQuery({ queryKey: [path], queryFn: () => api.get(path) })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const matcher = useCallback((row, q) => textMatch(row, q, columns.map(column => column.key)), [columns])
  const table = useClientTable(query.data?.data, search, matcher)

  
return (
    <ListCard
      title={title}
      search={searchInput}
      onSearch={setSearchInput}
      searchPlaceholder={`Search ${title.toLowerCase()}`}
      error={query.error}
      count={table.filtered.length}
      page={table.page}
      rowsPerPage={table.rowsPerPage}
      onPageChange={table.setPage}
      onRowsPerPageChange={table.setRowsPerPage}
    >
      <DataTable loading={query.isLoading} empty={empty} rows={table.pageRows} columns={columns} />
    </ListCard>
  )
}

export function FinanceView() {
  const session = useSession()
  const permissions = new Set(session?.permissions || [])
  const canView = permissions.has('finance.reports.view')
  const canPost = permissions.has('finance.journal.post')
  const queryClient = useQueryClient()

  const trial = useQuery({
    queryKey: ['trial'],
    queryFn: () => api.get('/ledger/trial-balance'),
    enabled: canView,
    retry: false
  })

  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState({ amountMinor: '', description: '' })

  const post = useMutation({
    mutationFn: () => api.post('/ledger/journals', {
      postingKey: `manual:${crypto.randomUUID()}`,
      date: new Date().toISOString().slice(0, 10),
      description: form.description,
      lines: [
        { accountCode: '1000', direction: 'debit', amountMinor: Number(form.amountMinor) },
        { accountCode: '4900', direction: 'credit', amountMinor: Number(form.amountMinor) }
      ]
    }, { idempotencyKey: true }),
    onSuccess: () => {
      setFormOpen(false)
      queryClient.invalidateQueries({ queryKey: ['trial'] })
    }
  })

  if (!canView && !canPost) {
    return (
      <Grid container spacing={4}>
        <Grid size={{ xs: 12 }}>
          <PageHeader title='Finance' subtitle='Posted journals are insert-only. Corrections are reversals.' />
          <Alert severity='warning'>Financial reports and journals are limited to people with finance access.</Alert>
        </Grid>
      </Grid>
    )
  }

  
return (
    <>
      <Card>
        <CardHeader
          title='Finance'
          action={canPost ? <AddButton label='Post journal' onClick={() => { post.reset(); setFormOpen(true) }} /> : null}
        />
        <CardContent className='flex flex-col gap-3'>
          <Typography color='text.secondary'>Posted journals are insert-only. Corrections are reversals. Tax stays off until a company policy sets it.</Typography>
          <ErrorAlert error={trial.error || post.error} />
          {canView ? (
            <Typography>
              {trial.isLoading
                ? 'Loading trial balance…'
                : trial.isError
                  ? 'Trial balance is unavailable.'
                  : `Debits ${money(trial.data?.data?.debits)} · Credits ${money(trial.data?.data?.credits)} · ${trial.data?.data?.balanced ? 'Balanced' : 'Not balanced'}`}
            </Typography>
          ) : null}
          {canView ? <Button href='/api/v1/reports/services.csv'>Download service report</Button> : null}
          {post.isSuccess ? <Alert severity='success'>Posted {post.data.data.number}.</Alert> : null}
        </CardContent>
      </Card>
      <FormDialog
        open={formOpen}
        title='Post journal'
        onClose={() => setFormOpen(false)}
        onSave={() => post.mutate()}
        saveDisabled={!form.amountMinor || !form.description}
        saving={post.isPending}
        error={post.error}
      >
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Other income, minor units' value={form.amountMinor} onChange={e => setForm({ ...form, amountMinor: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Description' value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></Grid>
      </FormDialog>
    </>
  )
}

export function ExpensesView() {
  const readOnly = useSupportReadOnly()
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState({ name: 'Fuel', ledgerCode: '5200', amountMinor: '', description: '' })
  const [receipts, setReceipts] = useState([])
  const [viewItem, setViewItem] = useState(null)
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [notice, setNotice] = useState('')
  const expenses = useQuery({ queryKey: ['expenses'], queryFn: () => api.get('/expenses') })
  const [openId, setOpenId] = useState(null)

  useOpenRecord(setOpenId)

  useEffect(() => {
    const row = openId ? expenses.data?.data?.find(item => item.id === openId) : null

    if (row) {
      setViewItem(row)
      setOpenId(null)
    }
  }, [openId, expenses.data])

  const client = useQueryClient()

  const create = useMutation({
    mutationFn: async () => {
      const receiptAttachmentIds = []
      for (const receipt of receipts) {
        if (receipt.id) {
          receiptAttachmentIds.push(receipt.id)
          continue
        }
        if (receipt.file.type === 'application/pdf' || receipt.file.name.toLowerCase().endsWith('.pdf')) {
          const body = new FormData()
          body.append('file', receipt.file)
          body.append('clientUploadId', receipt.localId)
          body.append('category', 'expense')
          const uploaded = await api.post('/files/upload', body)
          receiptAttachmentIds.push(uploaded.data.id)
        } else {
          const uploaded = await api.post('/files', { mime: 'image/jpeg', dataBase64: await selfieToJpeg(receipt.file), category: 'expense' })
          receiptAttachmentIds.push(uploaded.data.id)
        }
      }
      const category = await api.post('/expense-categories', { name: form.name, ledgerCode: form.ledgerCode })
      return api.post('/expenses', { categoryId: category.data.id, amountMinor: Number(form.amountMinor), description: form.description, receiptAttachmentIds })
    },
    onSuccess: () => {
      setNotice('Expense submitted.')
      setFormOpen(false)
      setReceipts([])
      client.invalidateQueries({ queryKey: ['expenses'] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['number', 'description', 'status']), [])
  const table = useClientTable(expenses.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Expenses'
        action={readOnly ? null : <AddButton label='Add Expense' onClick={() => { create.reset(); setReceipts([]); setFormOpen(true) }} />}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search expenses (number, description, …)'
        notice={notice}
        onNotice={() => setNotice('')}
        error={expenses.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={expenses.isLoading}
          empty='No expenses yet.'
          rows={table.pageRows}
          columns={[
            { key: 'number', label: 'Number', render: row => <Typography fontWeight={500} color='text.primary'>{row.number}</Typography> },
            { key: 'description', label: 'Description' },
            { key: 'amountMinor', label: 'Amount', render: row => money(row.amountMinor) },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.number} onView={() => setViewItem(row)} /> }
          ]}
        />
      </ListCard>
      <FormDialog
        open={formOpen}
        title='Add Expense'
        onClose={() => setFormOpen(false)}
        onSave={() => create.mutate()}
        saveDisabled={!form.amountMinor || !form.description}
        saving={create.isPending}
        error={create.error}
      >
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Category' value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Ledger code' value={form.ledgerCode} onChange={e => setForm({ ...form, ledgerCode: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Amount minor' value={form.amountMinor} onChange={e => setForm({ ...form, amountMinor: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Description' value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}>
          <PendingFilesField files={receipts} onChange={setReceipts} max={6} label='Receipts are optional. Maximum 6 photos or PDFs.' disabled={create.isPending} />
        </Grid>
      </FormDialog>
      <DetailsDialog open={Boolean(viewItem)} title='Expense Details' onClose={() => setViewItem(null)}>
        {viewItem ? (
          <>
            <DetailItem label='Number' value={viewItem.number} />
            <DetailItem label='Status' value={<StatusChip label={viewItem.status} color={statusColor(viewItem.status)} />} />
            <DetailItem label='Amount' value={money(viewItem.amountMinor)} />
            <DetailItem label='Date' value={viewItem.date} />
            <DetailItem label='Description' value={viewItem.description} size={{ xs: 12 }} />
            <DetailItem
              label='Receipts'
              size={{ xs: 12 }}
              value={(viewItem.receipts || []).length ? (
                <div>
                  {viewItem.receipts.map(item => (
                    <div key={item.id} className='flex items-start gap-2 mbe-2'>
                      {item.missing ? null : <AttachmentPreview item={item} fileId={item.id} />}
                      <Typography variant='body2'>{item.originalName || item.kind || 'Receipt'}</Typography>
                    </div>
                  ))}
                </div>
              ) : 'No receipts.'}
            />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function AttendanceView() {
  return <SimpleList title='Attendance' path='/attendance' empty='No attendance records.' columns={[
    { key: 'date', label: 'Date' },
    { key: 'employeeId', label: 'Employee' },
    { key: 'result', label: 'Result' },
    { key: 'lateMinutes', label: 'Late minutes' }
  ]} />
}

export { default as PresenceView } from './PresenceDashboard'

export function FleetView() {
  const readOnly = useSupportReadOnly()
  const session = useSession()
  const client = useQueryClient()
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: () => api.get('/drivers') })
  const vehicles = useQuery({ queryKey: ['/fleet/vehicles'], queryFn: () => api.get('/fleet/vehicles') })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewId, setViewId] = useState(null)

  useOpenRecord(setViewId)
  const [form, setForm] = useState({ name: '', registration: '', make: '', model: '' })
  const [photo, setPhoto] = useState({ file: null, remove: false })
  const [pendingDocs, setPendingDocs] = useState([])
  const savedRef = useRef(null)
  const [incident, setIncident] = useState({ description: '', severity: 'low' })
  const [notice, setNotice] = useState('')
  const canManageDocuments = Boolean(session?.permissions?.includes('documents.manage'))
  const detail = useQuery({ queryKey: ['fleet-vehicle', viewId], queryFn: () => api.get(`/fleet/vehicles/${viewId}`), enabled: Boolean(viewId) })
  const incidents = useQuery({ queryKey: ['fleet-incidents', viewId], queryFn: () => api.get(`/fleet/vehicles/${viewId}/incidents`), enabled: Boolean(viewId) })

  const save = useMutation({
    mutationFn: async () => {
      const existing = editItem || savedRef.current
      let record = existing
      if (existing) {
        await api.patch(`/fleet/vehicles/${existing.id}`, { name: form.name.trim(), registration: form.registration.trim(), make: form.make.trim(), model: form.model.trim() })
      } else {
        const created = await api.post('/fleet/vehicles', { name: form.name.trim(), registration: form.registration.trim(), make: form.make.trim() || undefined, model: form.model.trim() || undefined }, { idempotencyKey: true })
        record = created.data
        savedRef.current = record
      }
      try {
        await applyPendingPhoto({
          file: photo.file,
          remove: photo.remove,
          existingId: existing?.photoAttachmentId || null,
          category: 'vehicle_photo',
          savePath: `/fleet/vehicles/${record.id}/photo`,
          deletePath: `/fleet/vehicles/${record.id}/photo`
        })
        if (canManageDocuments && pendingDocs.length) {
          await applyPendingDocuments('vehicle', record.id, pendingDocs)
        }
      } catch (err) {
        throw new Error(`${existing ? 'Vehicle saved' : 'Vehicle added'}, but media could not be saved. ${err instanceof Error ? err.message : ''}`.trim())
      }
      return record
    },
    onSuccess: () => {
      setNotice(editItem ? 'Vehicle updated.' : 'Vehicle added.')
      savedRef.current = null
      setFormOpen(false)
      client.invalidateQueries({ queryKey: ['/fleet/vehicles'] })
      if (viewId) client.invalidateQueries({ queryKey: ['fleet-vehicle', viewId] })
    }
  })

  const report = useMutation({
    mutationFn: () => api.post(`/fleet/vehicles/${viewId}/incidents`, { description: incident.description, severity: incident.severity }),
    onSuccess: () => {
      setIncident({ description: '', severity: 'low' })
      setNotice('Incident recorded.')
      client.invalidateQueries({ queryKey: ['fleet-incidents', viewId] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['name', 'registration', 'status', 'make', 'model']), [])
  const table = useClientTable(vehicles.data?.data, search, matcher)

  const openForm = item => {
    setEditItem(item || null)
    savedRef.current = null
    setPhoto({ file: null, remove: false })
    setPendingDocs([])
    setForm(item ? { name: item.name || '', registration: item.registration || '', make: item.make || '', model: item.model || '' } : { name: '', registration: '', make: '', model: '' })
    save.reset()
    setFormOpen(true)
  }

  return (
    <>
      <ListCard
        title='Fleet'
        action={readOnly ? null : <AddButton label='Add Vehicle' onClick={() => openForm()} />}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search fleet (registration, name, …)'
        notice={notice}
        onNotice={() => setNotice('')}
        error={vehicles.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={vehicles.isLoading}
          empty='No fleet vehicles.'
          rows={table.pageRows}
          columns={[
            { key: 'registration', label: 'Registration', render: row => <span className='flex items-center gap-2'><RecordPhotoThumb photoAttachmentId={row.photoAttachmentId} label={row.registration} /><Typography fontWeight={500} color='text.primary'>{row.registration}</Typography></span> },
            { key: 'name', label: 'Name' },
            { key: 'make', label: 'Make' },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.registration} onView={() => { setViewId(row.id); setIncident({ description: '', severity: 'low' }); report.reset() }} onEdit={readOnly ? undefined : () => openForm(row)} /> }
          ]}
        />
      </ListCard>
      <FormDialog
        open={formOpen}
        title={editItem ? 'Edit Vehicle' : 'Add Vehicle'}
        onClose={() => setFormOpen(false)}
        onSave={() => save.mutate()}
        saveDisabled={!form.registration.trim()}
        saving={save.isPending}
        error={save.error}
      >
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Name' value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Registration' value={form.registration} onChange={e => setForm({ ...form, registration: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Make' value={form.make} onChange={e => setForm({ ...form, make: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Model' value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}>
          <PendingPhotoField
            label='Vehicle photo'
            name={form.registration || form.name}
            existingId={editItem?.photoAttachmentId}
            file={photo.file}
            removeExisting={photo.remove}
            onFile={file => setPhoto({ file, remove: false })}
            onClear={() => setPhoto({ file: null, remove: Boolean(editItem?.photoAttachmentId) })}
            disabled={save.isPending}
          />
        </Grid>
        {canManageDocuments && !editItem ? (
          <Grid size={{ xs: 12 }}>
            <PendingDocumentsField docs={pendingDocs} onChange={setPendingDocs} disabled={save.isPending} />
          </Grid>
        ) : null}
        {canManageDocuments && editItem?.id ? (
          <Grid size={{ xs: 12 }}>
            <RecordDocuments ownerType='vehicle' ownerId={editItem.id} canView canManage />
          </Grid>
        ) : null}
      </FormDialog>
      <DetailsDialog
        open={Boolean(viewId)}
        title='Vehicle Details'
        onClose={() => setViewId(null)}
        loading={detail.isLoading}
        error={detail.error || incidents.error}
        onEdit={!readOnly && detail.data?.data ? () => { const item = detail.data.data;

 setViewId(null); openForm(item) } : undefined}
      >
        {detail.data?.data ? (
          <>
            <Grid size={{ xs: 12 }}>
              <RecordPhotoEditor label='Vehicle photo' photoAttachmentId={detail.data.data.photoAttachmentId} category='vehicle_photo' savePath={`/fleet/vehicles/${detail.data.data.id}/photo`} deletePath={`/fleet/vehicles/${detail.data.data.id}/photo`} canEdit={!readOnly} onChanged={() => { client.invalidateQueries({ queryKey: ['/fleet/vehicles'] }); client.invalidateQueries({ queryKey: ['fleet-vehicle', viewId] }) }} />
            </Grid>
            <Grid size={{ xs: 12 }}>
              <RecordDocuments ownerType='vehicle' ownerId={detail.data.data.id} canView={Boolean(session?.permissions?.includes('documents.view'))} canManage={!readOnly && Boolean(session?.permissions?.includes('documents.manage'))} />
            </Grid>
            <Grid size={{ xs: 12 }}>
              <CustomTextField select fullWidth label='Assigned driver' value={detail.data.data.assignedDriverId || ''} disabled={readOnly} onChange={event => api.patch(`/fleet/vehicles/${detail.data.data.id}`, { assignedDriverId: event.target.value || null }).then(() => { client.invalidateQueries({ queryKey: ['fleet-vehicle', viewId] }); client.invalidateQueries({ queryKey: ['/fleet/vehicles'] }) })} SelectProps={{ native: true }}>
                <option value=''>Unassigned</option>
                {(drivers.data?.data || []).map(driver => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
              </CustomTextField>
            </Grid>
            <DetailItem label='Registration' value={detail.data.data.registration} />
            <DetailItem label='Name' value={detail.data.data.name} />
            <DetailItem label='Make' value={detail.data.data.make} />
            <DetailItem label='Model' value={detail.data.data.model} />
            <DetailItem label='Status' value={<StatusChip label={detail.data.data.status} color={statusColor(detail.data.data.status)} />} />
            <Grid size={{ xs: 12 }}>
              <Typography variant='body2' color='text.secondary' className='mbe-2'>Incidents</Typography>
              {(incidents.data?.data || []).length ? (incidents.data.data.map(item => (
                <Typography key={item.id}>{item.severity}: {item.description}</Typography>
              ))) : <Typography>No incidents on file.</Typography>}
            </Grid>
            {readOnly ? null : (
              <>
                <Grid size={{ xs: 12, sm: 8 }}><CustomTextField fullWidth label='Incident' value={incident.description} onChange={e => setIncident({ ...incident, description: e.target.value })} /></Grid>
                <Grid size={{ xs: 12, sm: 4 }}>
                  <CustomTextField select fullWidth label='Severity' value={incident.severity} onChange={e => setIncident({ ...incident, severity: e.target.value })}>
                    <MenuItem value='low'>Low</MenuItem>
                    <MenuItem value='medium'>Medium</MenuItem>
                    <MenuItem value='high'>High</MenuItem>
                  </CustomTextField>
                </Grid>
                <Grid size={{ xs: 12 }}>
                  <Button variant='outlined' disabled={!incident.description.trim() || report.isPending} onClick={() => report.mutate()}>Record incident</Button>
                  <ErrorAlert error={report.error} />
                </Grid>
              </>
            )}
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function PartnersView() {
  const readOnly = useSupportReadOnly()
  const client = useQueryClient()
  const partners = useQuery({ queryKey: ['/partners'], queryFn: () => api.get('/partners') })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewId, setViewId] = useState(null)
  const [form, setForm] = useState({ name: '', basisPoints: '200' })
  const [notice, setNotice] = useState('')
  const detail = useQuery({ queryKey: ['partner', viewId], queryFn: () => api.get(`/partners/${viewId}`), enabled: Boolean(viewId) })

  const save = useMutation({
    mutationFn: () => editItem
      ? api.patch(`/partners/${editItem.id}`, { name: form.name.trim(), basisPoints: Number(form.basisPoints) })
      : api.post('/partners', { name: form.name.trim(), basisPoints: Number(form.basisPoints) || 200 }, { idempotencyKey: true }),
    onSuccess: () => {
      setNotice(editItem ? 'Partner updated.' : 'Partner added.')
      setFormOpen(false)
      client.invalidateQueries({ queryKey: ['/partners'] })
      if (viewId) client.invalidateQueries({ queryKey: ['partner', viewId] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['name']), [])
  const table = useClientTable(partners.data?.data, search, matcher)

  const openForm = item => {
    setEditItem(item || null)
    setForm(item ? { name: item.name || '', basisPoints: String(item.basisPoints ?? 200) } : { name: '', basisPoints: '200' })
    save.reset()
    setFormOpen(true)
  }

  return (
    <>
      <ListCard
        title='Partners'
        action={readOnly ? null : <AddButton label='Add Partner' onClick={() => openForm()} />}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search partners'
        notice={notice}
        onNotice={() => setNotice('')}
        error={partners.error}
        extra={<Typography color='text.secondary'>The default share is 2% of operating profit after carried losses, and only for a locked period.</Typography>}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={partners.isLoading}
          empty='No partners.'
          rows={table.pageRows}
          columns={[
            { key: 'name', label: 'Name', render: row => <Typography fontWeight={500} color='text.primary'>{row.name}</Typography> },
            { key: 'basisPoints', label: 'Basis points' },
            { key: 'carriedLossMinor', label: 'Carried loss', render: row => money(row.carriedLossMinor) },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.name} onView={() => setViewId(row.id)} onEdit={readOnly ? undefined : () => openForm(row)} /> }
          ]}
        />
      </ListCard>
      <FormDialog
        open={formOpen}
        title={editItem ? 'Edit Partner' : 'Add Partner'}
        onClose={() => setFormOpen(false)}
        onSave={() => save.mutate()}
        saveDisabled={!form.name.trim()}
        saving={save.isPending}
        error={save.error}
      >
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Name' value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Basis points' value={form.basisPoints} onChange={e => setForm({ ...form, basisPoints: e.target.value })} /></Grid>
      </FormDialog>
      <DetailsDialog open={Boolean(viewId)} title='Partner Details' onClose={() => setViewId(null)} loading={detail.isLoading} error={detail.error} onEdit={!readOnly && detail.data?.data ? () => { const item = detail.data.data;

 setViewId(null); openForm(item) } : undefined}>
        {detail.data?.data ? (
          <>
            <DetailItem label='Name' value={detail.data.data.name} />
            <DetailItem label='Basis points' value={detail.data.data.basisPoints} />
            <DetailItem label='Carried loss' value={money(detail.data.data.carriedLossMinor)} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function AssetsView() {
  const readOnly = useSupportReadOnly()
  const session = useSession()
  const client = useQueryClient()
  const assets = useQuery({ queryKey: ['/assets'], queryFn: () => api.get('/assets') })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewId, setViewId] = useState(null)
  const [form, setForm] = useState({ categoryName: 'Tools', tag: '', name: '' })
  const [photo, setPhoto] = useState({ file: null, remove: false })
  const [pendingDocs, setPendingDocs] = useState([])
  const savedRef = useRef(null)
  const [notice, setNotice] = useState('')
  const canManageDocuments = Boolean(session?.permissions?.includes('documents.manage'))
  const detail = useQuery({ queryKey: ['asset', viewId], queryFn: () => api.get(`/assets/${viewId}`), enabled: Boolean(viewId) })

  const save = useMutation({
    mutationFn: async () => {
      const existing = editItem || savedRef.current
      let record = existing
      if (existing) {
        await api.patch(`/assets/${existing.id}`, { tag: form.tag.trim(), name: form.name.trim() })
      } else {
        const created = await api.post('/assets', { categoryName: form.categoryName.trim() || 'Tools', tag: form.tag.trim(), name: form.name.trim() }, { idempotencyKey: true })
        record = created.data
        savedRef.current = record
      }
      try {
        await applyPendingPhoto({
          file: photo.file,
          remove: photo.remove,
          existingId: existing?.photoAttachmentId || null,
          category: 'asset_photo',
          savePath: `/assets/${record.id}/photo`,
          deletePath: `/assets/${record.id}/photo`
        })
        if (canManageDocuments && pendingDocs.length) {
          await applyPendingDocuments('asset', record.id, pendingDocs)
        }
      } catch (err) {
        throw new Error(`${existing ? 'Asset saved' : 'Asset added'}, but media could not be saved. ${err instanceof Error ? err.message : ''}`.trim())
      }
      return record
    },
    onSuccess: () => {
      setNotice(editItem ? 'Asset updated.' : 'Asset added.')
      savedRef.current = null
      setFormOpen(false)
      client.invalidateQueries({ queryKey: ['/assets'] })
      if (viewId) client.invalidateQueries({ queryKey: ['asset', viewId] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['tag', 'name', 'status']), [])
  const table = useClientTable(assets.data?.data, search, matcher)

  const openForm = item => {
    setEditItem(item || null)
    savedRef.current = null
    setPhoto({ file: null, remove: false })
    setPendingDocs([])
    setForm(item ? { categoryName: 'Tools', tag: item.tag || '', name: item.name || '' } : { categoryName: 'Tools', tag: '', name: '' })
    save.reset()
    setFormOpen(true)
  }

  return (
    <>
      <ListCard
        title='Assets'
        action={readOnly ? null : <AddButton label='Add Asset' onClick={() => openForm()} />}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search assets (tag, name, …)'
        notice={notice}
        onNotice={() => setNotice('')}
        error={assets.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={assets.isLoading}
          empty='No assets.'
          rows={table.pageRows}
          columns={[
            { key: 'tag', label: 'Tag', render: row => <span className='flex items-center gap-2'><RecordPhotoThumb photoAttachmentId={row.photoAttachmentId} label={row.tag} /><Typography fontWeight={500} color='text.primary'>{row.tag}</Typography></span> },
            { key: 'name', label: 'Name' },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.tag} onView={() => setViewId(row.id)} onEdit={readOnly ? undefined : () => openForm(row)} /> }
          ]}
        />
      </ListCard>
      <FormDialog
        open={formOpen}
        title={editItem ? 'Edit Asset' : 'Add Asset'}
        onClose={() => setFormOpen(false)}
        onSave={() => save.mutate()}
        saveDisabled={!form.tag.trim()}
        saving={save.isPending}
        error={save.error}
      >
        {!editItem ? <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Category' value={form.categoryName} onChange={e => setForm({ ...form, categoryName: e.target.value })} /></Grid> : null}
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Tag' value={form.tag} onChange={e => setForm({ ...form, tag: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Name' value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}>
          <PendingPhotoField
            label='Asset photo'
            name={form.tag || form.name}
            existingId={editItem?.photoAttachmentId}
            file={photo.file}
            removeExisting={photo.remove}
            onFile={file => setPhoto({ file, remove: false })}
            onClear={() => setPhoto({ file: null, remove: Boolean(editItem?.photoAttachmentId) })}
            disabled={save.isPending}
          />
        </Grid>
        {canManageDocuments && !editItem ? (
          <Grid size={{ xs: 12 }}>
            <PendingDocumentsField docs={pendingDocs} onChange={setPendingDocs} disabled={save.isPending} />
          </Grid>
        ) : null}
        {canManageDocuments && editItem?.id ? (
          <Grid size={{ xs: 12 }}>
            <RecordDocuments ownerType='asset' ownerId={editItem.id} canView canManage />
          </Grid>
        ) : null}
      </FormDialog>
      <DetailsDialog open={Boolean(viewId)} title='Asset Details' onClose={() => setViewId(null)} loading={detail.isLoading} error={detail.error} onEdit={!readOnly && detail.data?.data ? () => { const item = detail.data.data;

 setViewId(null); openForm(item) } : undefined}>
        {detail.data?.data ? (
          <>
            <Grid size={{ xs: 12 }}>
              <RecordPhotoEditor label='Asset photo' photoAttachmentId={detail.data.data.photoAttachmentId} category='asset_photo' savePath={`/assets/${detail.data.data.id}/photo`} deletePath={`/assets/${detail.data.data.id}/photo`} canEdit={!readOnly} onChanged={() => { client.invalidateQueries({ queryKey: ['/assets'] }); client.invalidateQueries({ queryKey: ['asset', viewId] }) }} />
            </Grid>
            <Grid size={{ xs: 12 }}>
              <RecordDocuments ownerType='asset' ownerId={detail.data.data.id} canView={Boolean(session?.permissions?.includes('documents.view'))} canManage={!readOnly && Boolean(session?.permissions?.includes('documents.manage'))} />
            </Grid>
            <DetailItem label='Tag' value={detail.data.data.tag} />
            <DetailItem label='Name' value={detail.data.data.name} />
            <DetailItem label='Status' value={<StatusChip label={detail.data.data.status} color={statusColor(detail.data.data.status)} />} />
            <DetailItem label='Holder' value={detail.data.data.holderId} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function SettlementsView() {
  const readOnly = useSupportReadOnly()
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: () => api.get('/drivers') })
  const [driverId, setDriverId] = useState('')

  const account = useQuery({
    queryKey: ['driver-account', driverId],
    queryFn: () => api.get(`/drivers/${driverId}/account`),
    enabled: driverId.length >= 12
  })

  const create = useMutation({
    mutationFn: () => api.post('/settlements', {
      driverId,
      openItemIds: (account.data?.data?.items || []).filter(item => item.status === 'open').map(item => item.id)
    })
  })

  
return (
    <Card>
      <CardHeader title='Driver settlements' />
      <CardContent className='flex flex-col gap-4'>
        <Typography color='text.secondary'>Open items are reserved when a settlement is created and released if it is rejected.</Typography>
        {(drivers.data?.data || []).length ? (
          <CustomTextField select label='Driver' value={driverId} onChange={e => setDriverId(e.target.value)} className='max-is-[360px]'>
            <MenuItem value=''>Select a driver</MenuItem>
            {(drivers.data?.data || []).map(driver => (
              <MenuItem key={driver.id} value={driver.id}><span className='flex items-center gap-2'><EmployeeAvatar name={driver.name} photoAttachmentId={driver.photoAttachmentId} size={24} />{driver.name} ({driver.code})</span></MenuItem>
            ))}
          </CustomTextField>
        ) : (
          <CustomTextField label='Driver id' value={driverId} onChange={e => setDriverId(e.target.value)} className='max-is-[360px]' />
        )}
        <ErrorAlert error={account.error || create.error} />
        {account.data ? <Typography>Net {money(account.data.data.netMinor)}. Open items {account.data.data.items.length}.</Typography> : null}
        {readOnly ? null : <Button variant='contained' disabled={!account.data?.data?.items?.length || create.isPending} onClick={() => create.mutate()}>Create settlement for open items</Button>}
        {create.isSuccess ? <Alert severity='success'>Settlement {create.data.data.number} is {create.data.data.status}.</Alert> : null}
      </CardContent>
    </Card>
  )
}
