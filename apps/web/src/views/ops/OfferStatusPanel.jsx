'use client'

import { useEffect, useState } from 'react'

import { useQuery } from '@tanstack/react-query'
import { READINESS_REASONS } from '@vsp/shared'
import Alert from '@mui/material/Alert'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'

import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useSession } from '@/contexts/SessionContext'
import { useRealtime } from '@/providers/RealtimeProvider'
import { ErrorAlert } from '@views/access/AccessChrome'
import { StatusChip } from '@views/shared/ListChrome'

const READINESS = {
  ready: { label: 'Phone ready', color: 'success' },
  limited: { label: 'Phone limited', color: 'warning' },
  stale: { label: 'Phone not seen lately', color: 'warning' },
  unavailable: { label: 'Phone unreachable', color: 'error' }
}

export function ReadinessChip({ readiness }) {
  if (!readiness) return '—'
  const { label, color } = READINESS[readiness.state]
  const reasons = readiness.reasons.map(reason => READINESS_REASONS[reason]).join('. ')

  return (
    <Tooltip title={reasons}>
      <span tabIndex={reasons ? 0 : undefined} aria-label={reasons ? `${label}. ${reasons}` : label}><StatusChip label={label} color={color} /></span>
    </Tooltip>
  )
}

const CLOSED = {
  accepted: { severity: 'success', text: 'The driver accepted.' },
  rejected: { severity: 'warning', text: 'The driver rejected the offer.' },
  expired: { severity: 'warning', text: 'The offer expired without an answer.' },
  cancelled: { severity: 'info', text: 'The offer was withdrawn.' },
  reassigned: { severity: 'info', text: 'The service was given to another driver.' }
}

/** Only states the strongest thing that is actually known. Accepted by Apple or Google is not shown on the phone. */
function deviceProgress(device) {
  if (device.openedAt) return 'Opened by the driver'
  if (device.receivedByPhoneAt) return device.shownByPhone ? 'The phone reported showing the alert' : 'The phone received the alert but could not show it'
  if (device.errorCode) return `Could not be delivered (${device.errorCode})`
  if (device.acceptedByProviderAt) return 'Handed to Apple or Google. Display is not confirmed'
  if (device.acceptedByExpoAt) return 'Sent. Waiting for a delivery result'

  return 'Not sent yet'
}

export default function OfferStatusPanel({ serviceId }) {
  const session = useSession()
  const { status } = useRealtime()
  const [now, setNow] = useState(() => Date.now())

  const offer = useQuery({
    queryKey: ['offer', serviceId],
    queryFn: async () => {
      const { data } = await api.get(`/services/${serviceId}/offer`)

      return data ? { ...data, clockOffset: new Date(data.serverTime).getTime() - Date.now() } : null
    },
    refetchInterval: query => (query.state.data?.state === 'offered' ? (status === 'live' ? 15_000 : 5_000) : false)
  })

  const waiting = offer.data?.state === 'offered'

  useEffect(() => {
    if (!waiting) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)

    return () => clearInterval(timer)
  }, [waiting])

  if (offer.error) return <ErrorAlert error={offer.error} />
  if (!offer.data) return null
  const { data } = offer
  const left = Math.max(0, Math.ceil((new Date(data.expiresAt).getTime() - (now + data.clockOffset)) / 1000))
  const closed = CLOSED[data.closeReason] || CLOSED[data.state]

  return (
    <div className='flex flex-col gap-2'>
      <Typography variant='subtitle2'>Latest offer</Typography>
      {waiting ? (
        <Alert severity='info'>
          {left > 0 ? `Waiting for the driver. ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left.` : 'The time is over. The offer is being closed.'}
        </Alert>
      ) : closed ? (
        <Alert severity={closed.severity}>
          {closed.text}{data.rejectReason ? ` Reason: ${data.rejectReason}.` : ''} {formatWhen(data.respondedAt || data.expiresAt, session?.company?.timezone)}
        </Alert>
      ) : null}
      {waiting && data.unreachable ? <Alert severity='warning'>No phone could be reached. Call the driver or reassign the service.</Alert> : null}
      {!data.alertsEnabled ? <Typography variant='body2' color='text.secondary'>Phone alerts are switched off on this server. The driver sees the offer in the app.</Typography> : null}
      {data.alertsEnabled && data.devices.length === 0 ? <Typography variant='body2' color='text.secondary'>No phone is registered for this driver.</Typography> : null}
      {data.devices.map((device, index) => (
        <Typography key={index} variant='body2'>
          {device.name || (device.platform === 'ios' ? 'iPhone' : 'Android phone')}: {deviceProgress(device)}
        </Typography>
      ))}
    </div>
  )
}
