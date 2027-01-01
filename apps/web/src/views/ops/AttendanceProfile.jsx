'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Grid from '@mui/material/Grid'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useSession, useSupportReadOnly } from '@/contexts/SessionContext'
import { ErrorAlert, PageHeader } from '@views/access/AccessChrome'
import { DataTable, DetailItem, DetailsDialog, ListCard, StatusChip } from '@views/shared/ListChrome'
import { EmployeeAvatar } from '@views/shared/EmployeeAvatar'

const STATUS_LABEL = {
  present: 'Present',
  not_started: 'Not started',
  not_checked_in: 'Not checked in',
  absent: 'Absent',
  approved_leave: 'On leave',
  day_off: 'Day off',
  unassigned: 'Unassigned',
  early: 'Early',
  on_time: 'On time',
  late: 'Late'
}

function monthBounds(timeZone) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  return { from: `${today.slice(0, 8)}01`, to: today }
}

export function AttendanceProfile() {
  const params = useParams()
  const session = useSession()
  const readOnly = useSupportReadOnly()
  const canDecide = Boolean(session?.permissions?.includes('attendance.decide')) && !readOnly
  const timeZone = session?.company?.timezone || 'Asia/Dubai'
  const initial = monthBounds(timeZone)
  const [from, setFrom] = useState(initial.from)
  const [to, setTo] = useState(initial.to)
  const [selected, setSelected] = useState(null)
  const [forceReason, setForceReason] = useState('')
  const client = useQueryClient()
  const history = useQuery({
    queryKey: ['attendance-history', params.id, from, to],
    queryFn: () => api.get(`/attendance/employees/${params.id}/history?from=${from}&to=${to}`),
    enabled: Boolean(params.id && from && to)
  })
  const detail = useQuery({ queryKey: ['attendance-detail', selected], queryFn: () => api.get(`/attendance/${selected}`), enabled: Boolean(selected) })
  const forceClose = useMutation({
    mutationFn: () => api.post(`/attendance/${selected}/force-close`, { reason: forceReason }),
    onSuccess: () => {
      setForceReason('')
      client.invalidateQueries({ queryKey: ['attendance-history', params.id] })
      client.invalidateQueries({ queryKey: ['attendance-detail', selected] })
    }
  })
  const data = history.data?.data
  const zone = data?.timeZone || timeZone
  const gps = detail.data?.data?.checkInLocation?.coordinates
  const totals = data?.totals || {}

  const dayRows = useMemo(() => data?.days || [], [data])

  return (
    <>
      <div className='flex items-center gap-3 mbe-2'>
        <EmployeeAvatar name={data?.employee?.name} photoAttachmentId={data?.employee?.photoAttachmentId} size={48} />
        <PageHeader title={data?.employee?.name || 'Employee attendance'} subtitle={data?.employee ? `${data.employee.code} · ${data.employee.employmentStatus}` : 'Daily status, sessions, leave, and corrections'} />
      </div>
      <ErrorAlert error={history.error} />
      <Button component={Link} href='/attendance' className='mbe-4'>Back to roster</Button>
      <Grid container spacing={3} className='mbe-4'>
        <Grid size={{ xs: 12, sm: 3 }}><CustomTextField fullWidth type='date' label='From' value={from} onChange={event => setFrom(event.target.value)} /></Grid>
        <Grid size={{ xs: 12, sm: 3 }}><CustomTextField fullWidth type='date' label='To' value={to} onChange={event => setTo(event.target.value)} /></Grid>
      </Grid>
      <Grid container spacing={4} className='mbe-4'>
        {[
          ['Present', totals.present],
          ['Late', totals.late],
          ['Absent', totals.absent],
          ['Leave', totals.leave],
          ['Confirmed hours', totals.confirmedHoursMinutes],
          ['Unconfirmed hours', totals.unconfirmedHours]
        ].map(([label, value]) => (
          <Grid key={label} size={{ xs: 12, sm: 4, md: 2 }}>
            <Typography color='text.secondary'>{label}</Typography>
            <Typography variant='h5'>{value ?? 0}</Typography>
          </Grid>
        ))}
      </Grid>
      <ListCard title='Daily status'>
        <DataTable
          loading={history.isLoading}
          empty='No days in this range.'
          rows={dayRows}
          rowKey={row => row.date}
          columns={[
            { key: 'date', label: 'Date' },
            { key: 'dayStatus', label: 'Status', render: row => <StatusChip label={STATUS_LABEL[row.dayStatus] || row.dayStatus} /> },
            { key: 'shiftName', label: 'Shift' },
            { key: 'punctuality', label: 'Arrival', render: row => STATUS_LABEL[row.punctuality] || row.punctuality || '—' },
            { key: 'checkInAt', label: 'Check-in', render: row => formatWhen(row.checkInAt, zone) },
            { key: 'checkOutAt', label: 'Check-out', render: row => formatWhen(row.checkOutAt, zone) },
            { key: 'workedMinutes', label: 'Hours', render: row => row.hoursStatus === 'confirmed' ? `${row.workedMinutes ?? 0} min` : row.hoursStatus ? 'Unconfirmed' : '—' },
            { key: 'actions', label: '', render: row => row.sessionId ? <Button size='small' onClick={() => setSelected(row.sessionId)}>View</Button> : null }
          ]}
        />
      </ListCard>
      <ListCard title='Sessions'>
        <DataTable
          empty='No sessions in this range.'
          rows={data?.sessions || []}
          columns={[
            { key: 'date', label: 'Date' },
            { key: 'shiftName', label: 'Shift' },
            { key: 'checkInAt', label: 'Check-in', render: row => formatWhen(row.checkInAt, zone) },
            { key: 'checkOutAt', label: 'Check-out', render: row => formatWhen(row.checkOutAt, zone) },
            { key: 'punctuality', label: 'Arrival', render: row => STATUS_LABEL[row.punctuality] || row.punctuality || '—' },
            { key: 'hoursStatus', label: 'Hours', render: row => row.hoursStatus === 'confirmed' ? `${row.workedMinutes ?? 0} min` : 'Unconfirmed' },
            { key: 'actions', label: '', render: row => <Button size='small' onClick={() => setSelected(row.id)}>View</Button> }
          ]}
        />
      </ListCard>
      <ListCard title='Leave'>
        <DataTable empty='No leave in this range.' rows={data?.leave || []} columns={[
          { key: 'type', label: 'Type' },
          { key: 'from', label: 'From' },
          { key: 'to', label: 'To' },
          { key: 'status', label: 'Status' },
          { key: 'reason', label: 'Reason' }
        ]} />
      </ListCard>
      <ListCard title='Corrections'>
        <DataTable empty='No corrections in this range.' rows={data?.corrections || []} columns={[
          { key: 'reason', label: 'Reason' },
          { key: 'status', label: 'Status' },
          { key: 'requestedCheckOutAt', label: 'Requested check-out', render: row => formatWhen(row.requestedCheckOutAt, zone) }
        ]} />
      </ListCard>
      <DetailsDialog open={Boolean(selected)} title={detail.data?.data?.employeeName || 'Attendance'} onClose={() => setSelected(null)} loading={detail.isLoading} error={detail.error} extraActions={detail.data?.data?.open && canDecide ? <Button color='error' onClick={() => forceClose.mutate()} disabled={!forceReason.trim() || forceClose.isPending}>Force close</Button> : null}>
        <DetailItem label='Date' value={detail.data?.data?.date} />
        <DetailItem label='Shift' value={detail.data?.data?.shiftSnapshot?.name} />
        <DetailItem label='Scheduled start' value={formatWhen(detail.data?.data?.shiftSnapshot?.scheduledStartAt, detail.data?.data?.timeZone || zone)} />
        <DetailItem label='Scheduled end' value={formatWhen(detail.data?.data?.scheduledEndAt || detail.data?.data?.shiftSnapshot?.scheduledEndAt, detail.data?.data?.timeZone || zone)} />
        <DetailItem label='Check-in' value={formatWhen(detail.data?.data?.checkInAt, detail.data?.data?.timeZone || zone)} />
        <DetailItem label='Check-out' value={formatWhen(detail.data?.data?.checkOutAt, detail.data?.data?.timeZone || zone)} />
        <DetailItem label='Arrival' value={`${STATUS_LABEL[detail.data?.data?.punctuality] || detail.data?.data?.punctuality || '—'} · ${detail.data?.data?.punctuality === 'early' ? `${detail.data?.data?.earlyMinutes ?? 0} min before scheduled start` : `${detail.data?.data?.lateMinutes ?? 0} min after scheduled start`}`} />
        <DetailItem label='Departure' value={detail.data?.data?.departure || '—'} />
        <DetailItem label='Worked duration' value={detail.data?.data?.hoursStatus === 'confirmed' ? `${detail.data?.data?.workedMinutes ?? 0} min` : 'Unconfirmed'} />
        <DetailItem label='Hours status' value={detail.data?.data?.hoursStatus} />
        <DetailItem label='Close reason' value={detail.data?.data?.closeReason} />
        <DetailItem label='GPS' value={gps ? `${gps[1]}, ${gps[0]}` : '—'} />
        <DetailItem label='GPS accuracy' value={detail.data?.data?.checkInAccuracy != null ? `${detail.data.data.checkInAccuracy} m` : '—'} />
        {detail.data?.data?.open && canDecide ? (
          <Grid size={{ xs: 12 }}>
            <CustomTextField fullWidth label='Force-close reason' value={forceReason} onChange={event => setForceReason(event.target.value)} />
          </Grid>
        ) : null}
        {detail.data?.data?.selfieAttachmentId ? (
          <Grid size={{ xs: 12 }}>
            <Typography color='text.secondary'>Selfie</Typography>
            <img src={`/api/v1/files/${detail.data.data.selfieAttachmentId}`} alt='Check-in selfie' style={{ width: '100%', maxWidth: 480, borderRadius: 12 }} />
          </Grid>
        ) : null}
        <Grid size={{ xs: 12 }}>
          <Typography color='text.secondary'>Timeline</Typography>
          {(detail.data?.data?.events || []).length ? (detail.data.data.events.map(event => (
            <Typography key={event.id}>{formatWhen(event.at, detail.data?.data?.timeZone || zone)} · {event.type}</Typography>
          ))) : <Typography>No recorded events for this session.</Typography>}
        </Grid>
      </DetailsDialog>
    </>
  )
}
