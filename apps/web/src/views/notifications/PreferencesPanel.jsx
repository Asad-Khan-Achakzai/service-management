'use client'

import { useEffect, useState } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORY_LABELS } from '@vsp/shared'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import CircularProgress from '@mui/material/CircularProgress'
import FormControlLabel from '@mui/material/FormControlLabel'
import Switch from '@mui/material/Switch'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import tableStyles from '@core/styles/table.module.css'
import TimezoneField from '@components/TimezoneField'
import { api } from '@/libs/apiClient'
import { useSession, useSupportReadOnly } from '@/contexts/SessionContext'
import { ErrorAlert } from '@views/access/AccessChrome'

const toTime = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

const toMinutes = value => {
  const [hours, minutes] = value.split(':').map(Number)

  return hours * 60 + minutes
}

export default function PreferencesPanel() {
  const client = useQueryClient()
  const session = useSession()
  const readOnly = useSupportReadOnly()
  const stored = useQuery({ queryKey: ['notification-preferences'], queryFn: async () => (await api.get('/notifications/preferences')).data })
  const [form, setForm] = useState(null)

  useEffect(() => {
    if (stored.data) setForm(stored.data)
  }, [stored.data])

  const save = useMutation({
    mutationFn: () => api.patch('/notifications/preferences', form),
    onSuccess: result => {
      client.setQueryData(['notification-preferences'], result.data)
      client.invalidateQueries({ queryKey: ['notifications'] })
    }
  })

  if (stored.isError) return <><ErrorAlert error={stored.error} /><Button onClick={() => stored.refetch()}>Try again</Button></>
  if (!form) return <div className='flex justify-center p-8'><CircularProgress size={32} /></div>

  const change = next => {
    save.reset()
    setForm({ ...form, ...next })
  }

  const setCategory = (key, channel, value) => change({ categories: { ...form.categories, [key]: { ...form.categories[key], [channel]: value } } })
  const { quietHours } = form

  return (
    <Card>
      <CardContent className='flex flex-col gap-5'>
        <Typography color='text.secondary'>
          New service offers, cancellations, assignment changes and account security always appear in your inbox. An incoming service alert cannot be turned off here.
        </Typography>
        <FormControlLabel control={<Switch checked={form.pushEnabled} disabled={readOnly} onChange={event => change({ pushEnabled: event.target.checked })} />} label='Send notifications to my phone' />
        <div className='overflow-x-auto'>
          <table className={tableStyles.table}>
            <thead>
              <tr><th>Category</th><th>Inbox</th><th>Phone</th></tr>
            </thead>
            <tbody>
              {NOTIFICATION_CATEGORIES.map(key => (
                <tr key={key}>
                  <td>{NOTIFICATION_CATEGORY_LABELS[key]}</td>
                  <td><Switch checked={form.categories[key].inApp} disabled={readOnly} onChange={event => setCategory(key, 'inApp', event.target.checked)} slotProps={{ input: { 'aria-label': `${NOTIFICATION_CATEGORY_LABELS[key]} in inbox` } }} /></td>
                  <td><Switch checked={form.categories[key].push} disabled={readOnly || !form.pushEnabled} onChange={event => setCategory(key, 'push', event.target.checked)} slotProps={{ input: { 'aria-label': `${NOTIFICATION_CATEGORY_LABELS[key]} on phone` } }} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className='flex flex-col gap-3'>
          <FormControlLabel control={<Switch checked={quietHours.enabled} disabled={readOnly} onChange={event => change({ quietHours: { ...quietHours, enabled: event.target.checked } })} />} label='Quiet hours for ordinary phone notifications' />
          {quietHours.enabled ? (
            <div className='flex flex-wrap gap-4'>
              <CustomTextField type='time' label='From' value={toTime(quietHours.startMinutes)} disabled={readOnly} onChange={event => event.target.value && change({ quietHours: { ...quietHours, startMinutes: toMinutes(event.target.value) } })} />
              <CustomTextField type='time' label='To' value={toTime(quietHours.endMinutes)} disabled={readOnly} onChange={event => event.target.value && change({ quietHours: { ...quietHours, endMinutes: toMinutes(event.target.value) } })} />
              <div className='min-is-[260px]'>
                <TimezoneField label='Timezone' helperText='Quiet hours use this clock.' value={form.timezone || session?.company?.timezone || ''} onChange={value => change({ timezone: value || null })} />
              </div>
            </div>
          ) : null}
          <Typography variant='body2' color='text.secondary'>Held notifications arrive when quiet hours end, if you have not read them. Urgent changes to a service are sent at once.</Typography>
        </div>
        {save.error ? <ErrorAlert error={save.error} /> : null}
        {save.isSuccess ? <Alert severity='success'>Preferences saved.</Alert> : null}
        {readOnly ? null : <Button variant='contained' className='self-start' disabled={save.isPending || form === stored.data} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save preferences'}</Button>}
      </CardContent>
    </Card>
  )
}
