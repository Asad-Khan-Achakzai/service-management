'use client'

import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import MenuItem from '@mui/material/MenuItem'
import Typography from '@mui/material/Typography'
import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import { ErrorAlert, PageHeader } from './AccessChrome'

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
            <CustomTextField label='Timezone' value={form.timezone} onChange={event => setForm({ ...form, timezone: event.target.value })} />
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
      <PolicyCard />
    </div>
  )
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
        <CustomTextField select label='Attendance selfie' value={policies.requireSelfie ? 'yes' : 'no'} onChange={event => setPolicies({ ...policies, requireSelfie: event.target.value === 'yes' })}>
          <MenuItem value='no'>Not required</MenuItem>
          <MenuItem value='yes'>Required</MenuItem>
        </CustomTextField>
        <Button variant='contained' disabled={save.isPending} onClick={() => save.mutate()}>Save policies</Button>
        <ErrorAlert error={save.error} />
      </CardContent>
    </Card>
  )
}
