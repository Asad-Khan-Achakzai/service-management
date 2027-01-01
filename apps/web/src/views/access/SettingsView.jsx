'use client'

import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import MenuItem from '@mui/material/MenuItem'
import Typography from '@mui/material/Typography'
import CustomTextField from '@core/components/mui/TextField'
import TimezoneField from '@/components/TimezoneField'
import { api } from '@/libs/apiClient'
import { ErrorAlert, PageHeader } from './AccessChrome'
import { RecordPhotoEditor } from '@views/shared/RecordMedia'

export default function SettingsView() {
  const queryClient = useQueryClient()
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get('/company/settings') })
  const [form, setForm] = useState(null)
  useEffect(() => {
    if (settings.data?.data && !form) {
      const company = settings.data.data
      setForm({
        tradingName: company.tradingName || '',
        timezone: company.timezone || '',
        locale: company.settings?.locale || 'en',
        managerCreation: company.settings?.managerCreation || 'not_allowed'
      })
    }
  }, [settings.data, form])
  const save = useMutation({
    mutationFn: () => api.patch('/company/settings', form),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['settings'] })
  })

  return (
    <div>
      <PageHeader title='Company settings' subtitle='Manager creation stays off until an owner turns it on.' />
      <ErrorAlert error={settings.error || save.error} />
      {form ? (
        <Card>
          <CardContent className='flex flex-col gap-4 max-is-[480px]'>
            <CustomTextField label='Trading name' value={form.tradingName} onChange={event => setForm({ ...form, tradingName: event.target.value })} />
            <TimezoneField value={form.timezone} onChange={timezone => setForm({ ...form, timezone })} />
            <CustomTextField label='Locale' value={form.locale} onChange={event => setForm({ ...form, locale: event.target.value })} />
            <CustomTextField
              select
              label='Managers creating managers'
              value={form.managerCreation}
              onChange={event => setForm({ ...form, managerCreation: event.target.value })}
            >
              <MenuItem value='not_allowed'>Not allowed</MenuItem>
              <MenuItem value='owner_approval'>Company Admin approval</MenuItem>
              <MenuItem value='allowed'>Allowed</MenuItem>
            </CustomTextField>
            <Button variant='contained' disabled={save.isPending} onClick={() => save.mutate()}>
              Save company
            </Button>
          </CardContent>
        </Card>
      ) : null}
      {settings.data?.data ? (
        <Card className='mts-6'>
          <CardContent>
            <StorageUsage />
            <RecordPhotoEditor
              label='Company logo'
              photoAttachmentId={settings.data.data.logoAttachmentId}
              category='logo'
              savePath='/company/logo'
              deletePath='/company/logo'
              canEdit
              onChanged={() => queryClient.invalidateQueries({ queryKey: ['settings'] })}
            />
          </CardContent>
        </Card>
      ) : null}
      <PolicyCard />
    </div>
  )
}

function StorageUsage() {
  const usage = useQuery({ queryKey: ['storage-usage'], queryFn: () => api.get('/company/storage') })
  if (usage.error) return <Typography color='error'>{usage.error.message}</Typography>
  if (!usage.data?.data) return <Typography color='text.secondary'>Storage usage is loading.</Typography>
  const bytes = usage.data.data.totalBytes || 0
  const label = bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return <Typography className='mbe-3'>Stored files: {usage.data.data.fileCount} · {label}</Typography>
}

function PolicyCard() {
  const queryClient = useQueryClient()
  const current = useQuery({ queryKey: ['policies'], queryFn: () => api.get('/company/settings') })
  const [policies, setPolicies] = useState(null)
  useEffect(() => {
    const value = current.data?.data?.policies
    if (value && !policies) setPolicies(value)
  }, [current.data, policies])
  const save = useMutation({
    mutationFn: () => api.patch('/company/policies', policies),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['policies'] })
  })
  if (!policies) return null
  return (
    <Card className='mts-6'>
      <CardContent className='flex flex-col gap-4 max-is-[480px]'>
        <Typography variant='h5'>Operating policies</Typography>
        <Typography color='text.secondary'>
          VAT stays off until you set a rate. Revenue is recognised when a manager verifies completion. Partner share is 2% of operating profit, not gross revenue.
        </Typography>
        <CustomTextField select label='Tax' value={policies.taxMode || 'none'} onChange={event => setPolicies({ ...policies, taxMode: event.target.value })}>
          <MenuItem value='none'>No tax</MenuItem>
          <MenuItem value='exclusive'>Tax added on top</MenuItem>
        </CustomTextField>
        <CustomTextField label='Tax rate (basis points, 500 = 5%)' value={policies.taxRateBps ?? 0} onChange={event => setPolicies({ ...policies, taxRateBps: Number(event.target.value) })} />
        <CustomTextField select label='Recognise revenue' value={policies.recogniseOn || 'verified_completion'} onChange={event => setPolicies({ ...policies, recogniseOn: event.target.value })}>
          <MenuItem value='verified_completion'>When a manager verifies completion</MenuItem>
          <MenuItem value='driver_completion'>When the driver submits completion</MenuItem>
        </CustomTextField>
        <CustomTextField select label='Selfie at check-in' value={policies.requireSelfie === false ? 'no' : 'yes'} onChange={event => setPolicies({ ...policies, requireSelfie: event.target.value === 'yes' })}>
          <MenuItem value='yes'>Required</MenuItem>
          <MenuItem value='no'>Not required</MenuItem>
        </CustomTextField>
        <CustomTextField select label='Require attendance before dispatch' value={policies.requireAttendance === false ? 'no' : 'yes'} onChange={event => setPolicies({ ...policies, requireAttendance: event.target.value === 'yes' })}>
          <MenuItem value='yes'>Required</MenuItem>
          <MenuItem value='no'>Not required</MenuItem>
        </CustomTextField>
        <CustomTextField select label='GPS at check-in' value={policies.requireGps ? 'yes' : 'no'} onChange={event => setPolicies({ ...policies, requireGps: event.target.value === 'yes' })}>
          <MenuItem value='no'>Not required</MenuItem>
          <MenuItem value='yes'>Required</MenuItem>
        </CustomTextField>
        <CustomTextField label='Maximum GPS accuracy (metres)' value={policies.maxGpsAccuracyMeters ?? 100} onChange={event => setPolicies({ ...policies, maxGpsAccuracyMeters: Number(event.target.value) })} />
        <CustomTextField type='number' label='Driver has to answer an offer within (minutes, 1 to 60)' value={policies.offerTimeoutMinutes ?? 5} onChange={event => setPolicies({ ...policies, offerTimeoutMinutes: Number(event.target.value) })} slotProps={{ htmlInput: { min: 1, max: 60 } }} />
        <CustomTextField select label='When a driver phone cannot receive alerts' value={policies.driverAlertPolicy || 'warn'} onChange={event => setPolicies({ ...policies, driverAlertPolicy: event.target.value })}>
          <MenuItem value='warn'>Warn, but allow the offer</MenuItem>
          <MenuItem value='block'>Block the offer unless a manager gives a reason</MenuItem>
        </CustomTextField>
        <CustomTextField label='Default live services per driver' value={policies.defaultMaxLiveServices ?? 1} onChange={event => setPolicies({ ...policies, defaultMaxLiveServices: Number(event.target.value) })} />
        <CustomTextField select label='Default tip custody' value={policies.defaultTipCustody || 'driver_retained'} onChange={event => setPolicies({ ...policies, defaultTipCustody: event.target.value })}>
          <MenuItem value='driver_retained'>Driver keeps the tip</MenuItem>
          <MenuItem value='company_held'>Company holds the tip</MenuItem>
        </CustomTextField>
        <CustomTextField label='Location freshness (seconds)' value={policies.freshnessSeconds ?? 120} onChange={event => setPolicies({ ...policies, freshnessSeconds: Number(event.target.value) })} />
        <CustomTextField label='Offline after (seconds)' value={policies.offlineAfterSeconds ?? 180} onChange={event => setPolicies({ ...policies, offlineAfterSeconds: Number(event.target.value) })} />
        <CustomTextField label='Location retention (days)' value={policies.locationRetentionDays ?? 30} onChange={event => setPolicies({ ...policies, locationRetentionDays: Number(event.target.value) })} />
        <CustomTextField label='Check-in opens (minutes before start)' value={policies.checkInOpensMinutesBefore ?? 60} onChange={event => setPolicies({ ...policies, checkInOpensMinutesBefore: Number(event.target.value) })} />
        <CustomTextField label='Missing check-out after (minutes)' value={policies.missingCheckoutAfterMinutes ?? 30} onChange={event => setPolicies({ ...policies, missingCheckoutAfterMinutes: Number(event.target.value) })} />
        <CustomTextField label='Auto-close after (minutes)' value={policies.autoCloseAfterMinutes ?? 240} onChange={event => setPolicies({ ...policies, autoCloseAfterMinutes: Number(event.target.value) })} />
        <Button variant='contained' disabled={save.isPending} onClick={() => save.mutate()}>Save policies</Button>
        <ErrorAlert error={save.error} />
      </CardContent>
    </Card>
  )
}
