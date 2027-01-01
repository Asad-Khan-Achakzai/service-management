'use client'

import { useQuery } from '@tanstack/react-query'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import Typography from '@mui/material/Typography'

import { api } from '@/libs/apiClient'
import { ErrorAlert } from '@views/access/AccessChrome'

function Metric({ label, value }) {
  return (
    <div className='flex justify-between gap-4 pbe-2'>
      <Typography color='text.secondary'>{label}</Typography>
      <Typography>{value ?? '—'}</Typography>
    </div>
  )
}

export default function HealthPanel() {
  const health = useQuery({
    queryKey: ['notifications', 'health'],
    queryFn: async () => (await api.get('/notifications/health')).data
  })

  if (health.isLoading) return <Typography>Loading delivery health…</Typography>
  if (health.error) return <ErrorAlert error={health.error} />

  const data = health.data || {}

  return (
    <Card>
      <CardContent>
        <Typography variant='h6' className='mbe-2'>
          Inbox
        </Typography>
        <Metric label='Created' value={data.inbox?.created} />
        <Metric label='Read' value={data.inbox?.read} />
        <Metric label='Opened from push' value={data.inbox?.openedFromPush} />
        <Typography variant='h6' className='mbs-4 mbe-2'>
          Push
        </Typography>
        <Metric label='Waiting to send' value={data.push?.queued} />
        <Metric label='Attempted' value={data.push?.attempted} />
        <Metric label='Accepted by Expo' value={data.push?.ticketAccepted} />
        <Metric label='Confirmed by Apple or Google' value={data.push?.receiptOk} />
        <Metric label='Failed' value={data.push?.failed} />
        <Metric label='Skipped' value={data.push?.skipped} />
        <Metric label='Expired' value={data.push?.expired} />
        <Metric label='Cancelled' value={data.push?.cancelled} />
        <Typography variant='body2' color='text.secondary' className='mbs-2'>
          Expo acceptance and provider confirmation do not prove the phone displayed the notification.
        </Typography>
        <Typography variant='h6' className='mbs-4 mbe-2'>
          Incoming offers
        </Typography>
        <Metric label='Phones alerted' value={data.offers?.phonesAlerted} />
        <Metric label='Received on the phone' value={data.offers?.received} />
        <Metric label='Opened' value={data.offers?.opened} />
        <Metric label='Median response (ms)' value={data.offers?.medianResponseMs} />
        <Metric label='Expired unanswered' value={data.offers?.expiredUnanswered} />
      </CardContent>
    </Card>
  )
}
