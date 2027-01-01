'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardActionArea from '@mui/material/CardActionArea'
import CardContent from '@mui/material/CardContent'
import Grid from '@mui/material/Grid'
import Tab from '@mui/material/Tab'
import Tabs from '@mui/material/Tabs'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useSession, useSupportReadOnly } from '@/contexts/SessionContext'
import { useOpenRecord } from '@/hooks/useOpenRecord'
import { ErrorAlert, PageHeader } from '@views/access/AccessChrome'
import { DataTable, DetailItem, DetailsDialog, FormDialog, ListCard, RowActions, StatusChip, textMatch, useClientTable, useDebouncedValue } from '@views/shared/ListChrome'
import { EmployeeAvatar } from '@views/shared/EmployeeAvatar'

function todayIso(timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

function addDaysIso(date, days) {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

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
  late: 'Late',
  missing_checkout: 'Missing check-out',
  open_from_previous_day: 'Open from previous day',
  unconfirmed_hours: 'Unconfirmed hours',
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  active: 'Active',
  revoked: 'Revoked'
}

const STATUS_COLOR = {
  present: 'success',
  not_started: 'info',
  not_checked_in: 'warning',
  absent: 'error',
  approved_leave: 'secondary',
  day_off: 'secondary',
  unassigned: 'secondary',
  early: 'info',
  on_time: 'success',
  late: 'warning'
}

const PRIMARY_CARDS = [
  ['present', 'Present', 'Checked in for this date, including an overnight session still inside its window.'],
  ['not_started', 'Not started', 'Assigned today, and the shift has not started yet.'],
  ['not_checked_in', 'Not checked in', 'The shift has started and the employee has not checked in.'],
  ['absent', 'Absent', 'The shift ended and the employee never checked in.'],
  ['approved_leave', 'On leave', 'Approved leave covers this date and there is no session.'],
  ['day_off', 'Day off', 'Assigned, but this weekday is not a working day.'],
  ['unassigned', 'Unassigned', 'No shift is assigned. These employees stay out of the scheduled percentage.']
]

const FLAG_CARDS = [
  ['late', 'Late', 'Present employees who arrived after grace. Late is a subset of Present.'],
  ['missing_checkout', 'Missing check-out', 'A session is still open after the shift ended.'],
  ['open_from_previous_day', 'Open from previous day', 'An earlier session is still open. A leftover day session does not count as Present today.'],
  ['unconfirmed_hours', 'Unconfirmed hours', 'Hours stay unconfirmed until a real check-out or an approved correction.']
]

function punctualityDetail(row, timeZone) {
  if (!row?.punctuality) return '—'
  const status = STATUS_LABEL[row.punctuality] || row.punctuality
  const offset = row.punctuality === 'early'
    ? `${row.earlyMinutes ?? 0} min before scheduled start`
    : row.punctuality === 'late'
      ? `${row.lateMinutes ?? 0} min after scheduled start`
      : 'at scheduled start'
  return `${status} · ${offset}`
}

export function AttendanceBoard() {
  const session = useSession()
  const readOnly = useSupportReadOnly()
  const canDecide = Boolean(session?.permissions?.includes('attendance.decide')) && !readOnly
  const canOverride = Boolean(session?.permissions?.includes('dispatch.override')) && !readOnly
  const client = useQueryClient()
  const timeZone = session?.company?.timezone || 'Asia/Dubai'
  const today = todayIso(timeZone)
  const linkedTab = useSearchParams().get('tab')
  const [tab, setTab] = useState('today')

  useEffect(() => {
    if (['today', 'history', 'approvals', 'reports'].includes(linkedTab)) setTab(linkedTab)
  }, [linkedTab])

  const [date, setDate] = useState(today)
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [shiftId, setShiftId] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [historyFrom, setHistoryFrom] = useState(today)
  const [historyTo, setHistoryTo] = useState(today)
  const [historyEmployeeId, setHistoryEmployeeId] = useState('')
  const [historyHours, setHistoryHours] = useState('')
  const [historyShiftId, setHistoryShiftId] = useState('')
  const summary = useQuery({
    queryKey: ['attendance-summary', date, shiftId],
    queryFn: () => api.get(`/attendance/summary?date=${date}${shiftId ? `&shiftId=${shiftId}` : ''}`)
  })
  const shifts = useQuery({ queryKey: ['shifts'], queryFn: () => api.get('/shifts') })
  const historyList = useQuery({
    queryKey: ['attendance-history-list', historyFrom, historyTo, historyEmployeeId, historyHours, historyShiftId],
    queryFn: () => api.get(`/attendance?from=${historyFrom}&to=${historyTo}${historyEmployeeId ? `&employeeId=${historyEmployeeId}` : ''}${historyHours ? `&hoursStatus=${historyHours}` : ''}${historyShiftId ? `&shiftId=${historyShiftId}` : ''}`),
    enabled: tab === 'history' && Boolean(historyFrom && historyTo)
  })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const rosterRows = useMemo(() => {
    const rows = summary.data?.data?.rows || []
    if (!statusFilter) return rows
    return rows.filter(row => row.dayStatus === statusFilter || row.punctuality === statusFilter || (row.flags || []).includes(statusFilter))
  }, [summary.data, statusFilter])
  const table = useClientTable(rosterRows, search, (row, q) => textMatch(row, q, ['employeeName', 'employeeCode', 'shiftName', 'dayStatus', 'punctuality']))
  const [selected, setSelected] = useState(null)

  useOpenRecord(setSelected)
  const detail = useQuery({ queryKey: ['attendance-detail', selected], queryFn: () => api.get(`/attendance/${selected}`), enabled: Boolean(selected) })
  const leave = useQuery({ queryKey: ['leave'], queryFn: () => api.get('/leave') })
  const exceptions = useQuery({ queryKey: ['attendance-exceptions'], queryFn: () => api.get('/attendance/exceptions') })
  const employees = useQuery({ queryKey: ['employees'], queryFn: () => api.get('/employees'), enabled: (canOverride && tab === 'approvals') || tab === 'reports' })
  const [approvalType, setApprovalType] = useState('')
  const [approvalView, setApprovalView] = useState('pending')
  const [reportEmployeeId, setReportEmployeeId] = useState('')
  const [reportShiftId, setReportShiftId] = useState('')
  const reportQuery = `from=${from}&to=${to}${reportEmployeeId ? `&employeeId=${reportEmployeeId}` : ''}${reportShiftId ? `&shiftId=${reportShiftId}` : ''}`
  const report = useQuery({ queryKey: ['attendance-report', from, to, reportEmployeeId, reportShiftId], queryFn: () => api.get(`/attendance/reports?${reportQuery}`), enabled: tab === 'reports' && Boolean(from && to) })
  const [forceReason, setForceReason] = useState('')
  const [authOpen, setAuthOpen] = useState(false)
  const [auth, setAuth] = useState({ employeeId: '', reason: '', startsAt: '', expiresAt: '' })

  const refresh = () => {
    client.invalidateQueries({ queryKey: ['attendance'] })
    client.invalidateQueries({ queryKey: ['attendance-summary'] })
    client.invalidateQueries({ queryKey: ['attendance-detail', selected] })
    client.invalidateQueries({ queryKey: ['attendance-exceptions'] })
    client.invalidateQueries({ queryKey: ['leave'] })
    client.invalidateQueries({ queryKey: ['attendance-report'] })
  }

  const decideLeave = useMutation({
    mutationFn: ({ id, status }) => api.patch(`/leave/${id}`, { status }),
    onSuccess: refresh
  })
  const forceClose = useMutation({
    mutationFn: () => api.post(`/attendance/${selected}/force-close`, { reason: forceReason }),
    onSuccess: () => {
      setForceReason('')
      refresh()
    }
  })
  const decideException = useMutation({
    mutationFn: ({ id, decision }) => api.post(`/attendance/exceptions/${id}/decide`, { decision }),
    onSuccess: refresh
  })
  const decideCorrection = useMutation({
    mutationFn: ({ id, decision }) => api.post(`/attendance/corrections/${id}/decide`, { decision }),
    onSuccess: refresh
  })
  const createAuth = useMutation({
    mutationFn: () => api.post('/operational-authorizations', {
      employeeId: auth.employeeId,
      reason: auth.reason,
      startsAt: new Date(auth.startsAt).toISOString(),
      expiresAt: new Date(auth.expiresAt).toISOString()
    }),
    onSuccess: () => {
      setAuthOpen(false)
      refresh()
    }
  })
  const revokeAuth = useMutation({
    mutationFn: id => api.post(`/operational-authorizations/${id}/revoke`, {}),
    onSuccess: refresh
  })

  const counts = summary.data?.data?.counts || {}
  const names = useMemo(() => {
    const map = new Map((summary.data?.data?.rows || []).map(row => [row.employeeId, row.employeeName]))
    for (const row of employees.data?.data || []) map.set(row.id, row.name)
    return map
  }, [summary.data, employees.data])

  const exportCsv = async () => {
    const res = await fetch(`/api/v1/attendance/reports.csv?${reportQuery}`, { credentials: 'include' })
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `attendance-${from}-to-${to}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }
  const reportData = report.data?.data
  const reportReady = Boolean(reportData) && !report.isLoading

  const toggleFilter = value => setStatusFilter(current => current === value ? '' : value)
  const pendingCount = (leave.data?.data || []).filter(row => row.status === 'pending').length
    + (exceptions.data?.data?.exceptional || []).filter(row => row.status === 'pending').length
    + (exceptions.data?.data?.corrections || []).filter(row => row.status === 'pending').length
  const approvalRows = [
    ...(leave.data?.data || []).map(row => ({ ...row, kind: 'leave', title: `${row.type} · ${row.from} to ${row.to}` })),
    ...(exceptions.data?.data?.exceptional || []).map(row => ({ ...row, kind: 'exception', title: 'Exceptional check-in' })),
    ...(exceptions.data?.data?.corrections || []).map(row => ({ ...row, kind: 'correction', title: 'Check-out correction' })),
    ...(exceptions.data?.data?.authorizations || []).map(row => ({ ...row, kind: 'authorization', title: 'Dispatch permission', status: row.revokedAt ? 'revoked' : 'active' }))
  ].filter(row => {
    if (approvalType && row.kind !== approvalType) return false
    if (approvalView === 'pending') return row.status === 'pending' || (row.kind === 'authorization' && !row.revokedAt)
    return row.status !== 'pending' && !(row.kind === 'authorization' && !row.revokedAt)
  })

  return (
    <>
      <PageHeader title='Attendance' subtitle='Today’s roster uses the company timezone. Each employee is counted once. Unassigned employees are excluded from scheduled percentages.' />
      <ErrorAlert error={summary.error || report.error} />
      <Tabs value={tab} onChange={(_event, value) => setTab(value)} className='mbe-4'>
        <Tab value='today' label='Today' />
        <Tab value='history' label='History' />
        <Tab value='approvals' label={pendingCount ? `Approvals (${pendingCount})` : 'Approvals'} />
        <Tab value='reports' label='Reports' />
      </Tabs>
      {tab === 'today' ? (
        <>
          <Grid container spacing={3} className='mbe-4'>
            <Grid size={{ xs: 12, sm: 4, md: 3 }}>
              <CustomTextField fullWidth type='date' label='Date' value={date} onChange={event => { setDate(event.target.value); setStatusFilter('') }} />
            </Grid>
            <Grid size={{ xs: 12, sm: 4, md: 3 }}>
              <CustomTextField select fullWidth label='Shift' value={shiftId} onChange={event => setShiftId(event.target.value)} SelectProps={{ native: true }}>
                <option value=''>All shifts</option>
                {(shifts.data?.data || []).map(row => (
                  <option key={row.id} value={row.id}>{row.name}</option>
                ))}
              </CustomTextField>
            </Grid>
            <Grid size={{ xs: 12, sm: 4, md: 3 }}>
              <CustomTextField select fullWidth label='Status' value={statusFilter} onChange={event => setStatusFilter(event.target.value)} SelectProps={{ native: true }}>
                <option value=''>All statuses</option>
                {[...PRIMARY_CARDS, ...FLAG_CARDS].map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </CustomTextField>
            </Grid>
            <Grid size={{ xs: 12, md: 3 }} className='flex items-end'>
              <Button onClick={() => { setDate(today); setStatusFilter('') }}>Today</Button>
            </Grid>
          </Grid>
          <Grid container spacing={4} className='mbe-4'>
            {PRIMARY_CARDS.map(([value, label, definition]) => (
              <Grid key={value} size={{ xs: 12, sm: 6, md: 3 }}>
                <Card variant={statusFilter === value ? 'outlined' : undefined}>
                  <CardActionArea onClick={() => toggleFilter(value)}>
                    <CardContent>
                      <Typography color='text.secondary'>{label}</Typography>
                      <Typography variant='h5'>{counts[value] ?? 0}</Typography>
                      <Typography variant='body2' color='text.secondary'>{definition}</Typography>
                    </CardContent>
                  </CardActionArea>
                </Card>
              </Grid>
            ))}
          </Grid>
          <Grid container spacing={4} className='mbe-4'>
            {FLAG_CARDS.map(([value, label, definition]) => (
              <Grid key={value} size={{ xs: 12, sm: 6, md: 3 }}>
                <Card variant={statusFilter === value ? 'outlined' : undefined}>
                  <CardActionArea onClick={() => toggleFilter(value)}>
                    <CardContent>
                      <Typography color='text.secondary'>{label}</Typography>
                      <Typography variant='h5'>{counts[value] ?? 0}</Typography>
                      <Typography variant='body2' color='text.secondary'>{definition}</Typography>
                    </CardContent>
                  </CardActionArea>
                </Card>
              </Grid>
            ))}
          </Grid>
          <ListCard title={`Roster · ${summary.data?.data?.date || date}`} search={searchInput} onSearch={setSearchInput} searchPlaceholder='Search employees' count={table.filtered.length} page={table.page} rowsPerPage={table.rowsPerPage} onPageChange={table.setPage} onRowsPerPageChange={table.setRowsPerPage}>
            <DataTable
              loading={summary.isLoading}
              empty={search || statusFilter || shiftId ? 'No employees match these filters.' : 'No active employees.'}
              rows={table.pageRows}
              rowKey={row => row.employeeId}
              columns={[
                { key: 'employeeName', label: 'Employee', render: row => <Link href={`/attendance/employees/${row.employeeId}`} className='flex items-center gap-2'><EmployeeAvatar name={row.employeeName} photoAttachmentId={row.photoAttachmentId} size={28} />{row.employeeName}{row.employeeCode ? ` · ${row.employeeCode}` : ''}</Link> },
                { key: 'shiftName', label: 'Shift' },
                { key: 'dayStatus', label: 'Status', render: row => <StatusChip label={STATUS_LABEL[row.dayStatus] || row.dayStatus} color={STATUS_COLOR[row.dayStatus] || 'secondary'} /> },
                { key: 'punctuality', label: 'Arrival', render: row => row.punctuality ? <StatusChip label={STATUS_LABEL[row.punctuality] || row.punctuality} color={STATUS_COLOR[row.punctuality] || 'secondary'} /> : '—' },
                { key: 'expectedStartAt', label: 'Expected', render: row => row.expectedStartAt ? `${formatWhen(row.expectedStartAt, timeZone)} – ${formatWhen(row.expectedEndAt, timeZone)}` : '—' },
                { key: 'checkInAt', label: 'Check-in', render: row => formatWhen(row.checkInAt, timeZone) },
                { key: 'checkOutAt', label: 'Check-out', render: row => formatWhen(row.checkOutAt, timeZone) },
                { key: 'hoursStatus', label: 'Hours', render: row => row.hoursStatus === 'confirmed' ? `${row.workedMinutes ?? 0} min` : row.hoursStatus ? 'Unconfirmed' : '—' },
                { key: 'flags', label: 'Flags', render: row => (row.flags || []).map(flag => STATUS_LABEL[flag] || flag).join(', ') || '—' },
                { key: 'actions', label: '', render: row => row.sessionId ? <RowActions name={row.employeeName || row.employeeCode} onView={() => setSelected(row.sessionId)} /> : null }
              ]}
            />
          </ListCard>
        </>
      ) : null}
      {tab === 'history' ? (
        <ListCard title='Session history'>
          <Grid container spacing={3} className='pli-6 pbe-4'>
            <Grid size={{ xs: 12, sm: 3 }}><CustomTextField fullWidth type='date' label='From' value={historyFrom} onChange={event => setHistoryFrom(event.target.value)} /></Grid>
            <Grid size={{ xs: 12, sm: 3 }}><CustomTextField fullWidth type='date' label='To' value={historyTo} onChange={event => setHistoryTo(event.target.value)} /></Grid>
            <Grid size={{ xs: 12, sm: 3 }}>
              <CustomTextField select fullWidth label='Employee' value={historyEmployeeId} onChange={event => setHistoryEmployeeId(event.target.value)} SelectProps={{ native: true }}>
                <option value=''>All employees</option>
                {(summary.data?.data?.rows || []).map(row => (
                  <option key={row.employeeId} value={row.employeeId}>{row.employeeName}</option>
                ))}
              </CustomTextField>
            </Grid>
            <Grid size={{ xs: 12, sm: 3 }}>
              <CustomTextField select fullWidth label='Shift' value={historyShiftId} onChange={event => setHistoryShiftId(event.target.value)} SelectProps={{ native: true }}>
                <option value=''>All shifts</option>
                {(shifts.data?.data || []).map(row => (
                  <option key={row.id} value={row.id}>{row.name}</option>
                ))}
              </CustomTextField>
            </Grid>
            <Grid size={{ xs: 12, sm: 3 }}>
              <CustomTextField select fullWidth label='Hours' value={historyHours} onChange={event => setHistoryHours(event.target.value)} SelectProps={{ native: true }}>
                <option value=''>All hours</option>
                <option value='confirmed'>Confirmed</option>
                <option value='unconfirmed'>Unconfirmed</option>
              </CustomTextField>
            </Grid>
          </Grid>
          <DataTable
            loading={historyList.isLoading}
            empty='No sessions match these filters.'
            rows={historyList.data?.data || []}
            columns={[
              { key: 'employeeName', label: 'Employee', render: row => <Link href={`/attendance/employees/${row.employeeId}`} className='flex items-center gap-2'><EmployeeAvatar name={row.employeeName} photoAttachmentId={row.photoAttachmentId} size={28} />{row.employeeName}</Link> },
              { key: 'date', label: 'Date' },
              { key: 'shiftSnapshot', label: 'Shift', render: row => row.shiftSnapshot?.name || '—' },
              { key: 'checkInAt', label: 'Check-in', render: row => formatWhen(row.checkInAt, timeZone) },
              { key: 'checkOutAt', label: 'Check-out', render: row => formatWhen(row.checkOutAt, timeZone) },
              { key: 'punctuality', label: 'Arrival', render: row => STATUS_LABEL[row.punctuality] || row.punctuality || '—' },
              { key: 'hoursStatus', label: 'Hours', render: row => row.hoursStatus === 'confirmed' ? `${row.workedMinutes ?? 0} min` : 'Unconfirmed' },
              { key: 'actions', label: '', render: row => <RowActions name={row.employeeName || row.id} onView={() => setSelected(row.id)} /> }
            ]}
          />
        </ListCard>
      ) : null}
      {tab === 'approvals' ? (
        <ListCard title='Approvals' action={canOverride ? <Button variant='contained' onClick={() => setAuthOpen(true)}>Authorize employee</Button> : null}>
          <Grid container spacing={3} className='pli-6 pbe-4'>
            <Grid size={{ xs: 12, sm: 4 }}>
              <CustomTextField select fullWidth label='Type' value={approvalType} onChange={event => setApprovalType(event.target.value)} SelectProps={{ native: true }}>
                <option value=''>All types</option>
                <option value='leave'>Leave</option>
                <option value='exception'>Exceptional check-in</option>
                <option value='correction'>Correction</option>
                <option value='authorization'>Dispatch permission</option>
              </CustomTextField>
            </Grid>
            <Grid size={{ xs: 12, sm: 4 }}>
              <CustomTextField select fullWidth label='View' value={approvalView} onChange={event => setApprovalView(event.target.value)} SelectProps={{ native: true }}>
                <option value='pending'>Pending</option>
                <option value='history'>History</option>
              </CustomTextField>
            </Grid>
          </Grid>
          <DataTable
            empty={approvalView === 'pending' ? 'No pending approvals.' : 'No decided requests.'}
            rows={approvalRows}
            rowKey={row => `${row.kind}-${row.id}`}
            columns={[
              { key: 'employeeName', label: 'Employee', render: row => `${row.employeeName || names.get(row.employeeId) || 'Employee'}${row.employeeCode ? ` · ${row.employeeCode}` : ''}` },
              { key: 'title', label: 'Request' },
              { key: 'reason', label: 'Reason' },
              { key: 'createdAt', label: 'Submitted', render: row => formatWhen(row.createdAt, timeZone) },
              { key: 'evidence', label: 'Evidence', render: row => {
                if (row.kind === 'leave') return (
                  <>
                    {`${row.from} to ${row.to}`}
                    {(row.attachments || []).map(item => (
                      item.mime === 'application/pdf'
                        ? <a key={item.id} href={`/api/v1/files/${item.id}`} target='_blank' rel='noreferrer'>{item.originalName || 'Leave PDF'}</a>
                        : <img key={item.id} src={`/api/v1/files/${item.id}`} alt={item.originalName || 'Leave attachment'} style={{ display: 'block', maxWidth: 240, marginTop: 8 }} />
                    ))}
                  </>
                )
                if (row.kind === 'exception') return (
                  <>
                    {row.lat != null ? `GPS ${row.lat}, ${row.lng}` : 'Selfie attached'}
                    {row.selfieAttachmentId ? <img src={`/api/v1/files/${row.selfieAttachmentId}`} alt='Exception selfie' style={{ display: 'block', width: '100%', maxWidth: 480, borderRadius: 8, marginTop: 8 }} /> : null}
                  </>
                )
                if (row.kind === 'correction') return (
                  <>
                    {`Session ${row.sessionDate || '—'} · requested ${formatWhen(row.requestedCheckOutAt, timeZone)} · current ${formatWhen(row.currentCheckOutAt, timeZone)} · previous hours ${row.previousHoursStatus || '—'}`}
                    {(row.attachments || []).map(item => (
                      item.mime === 'application/pdf'
                        ? <a key={item.id} href={`/api/v1/files/${item.id}`} target='_blank' rel='noreferrer'>{item.originalName || 'Correction PDF'}</a>
                        : <img key={item.id} src={`/api/v1/files/${item.id}`} alt={item.originalName || 'Correction attachment'} style={{ display: 'block', maxWidth: 240, marginTop: 8 }} />
                    ))}
                  </>
                )
                return `${formatWhen(row.startsAt, timeZone)} – ${formatWhen(row.expiresAt, timeZone)}`
              } },
              { key: 'status', label: 'Status', render: row => <StatusChip label={STATUS_LABEL[row.status] || row.status} /> },
              { key: 'decision', label: 'Decision', render: row => row.decidedByName || row.revokedByName ? `${row.decidedByName || row.revokedByName} · ${formatWhen(row.decidedAt || row.revokedAt, timeZone)}` : '—' },
              { key: 'actions', label: '', render: row => {
                if (row.kind === 'leave' && row.status === 'pending' && canDecide) return (
                  <>
                    <Button size='small' onClick={() => decideLeave.mutate({ id: row.id, status: 'approved' })}>Approve</Button>
                    <Button size='small' onClick={() => decideLeave.mutate({ id: row.id, status: 'rejected' })}>Reject</Button>
                  </>
                )
                if (row.kind === 'exception' && row.status === 'pending' && canDecide) return (
                  <>
                    <Button size='small' onClick={() => decideException.mutate({ id: row.id, decision: 'approved' })}>Approve</Button>
                    <Button size='small' onClick={() => decideException.mutate({ id: row.id, decision: 'rejected' })}>Reject</Button>
                  </>
                )
                if (row.kind === 'correction' && row.status === 'pending' && canDecide) return (
                  <>
                    <Button size='small' onClick={() => decideCorrection.mutate({ id: row.id, decision: 'approved' })}>Approve</Button>
                    <Button size='small' onClick={() => decideCorrection.mutate({ id: row.id, decision: 'rejected' })}>Reject</Button>
                  </>
                )
                if (row.kind === 'authorization' && !row.revokedAt && canOverride) return <Button size='small' onClick={() => revokeAuth.mutate(row.id)}>Revoke</Button>
                return null
              } }
            ]}
          />
        </ListCard>
      ) : null}
      {tab === 'reports' ? (
        <>
          <ListCard title='Attendance report' extra={<Button onClick={exportCsv} disabled={!reportReady}>Export CSV</Button>}>
            <Grid container spacing={3} className='pli-6 pbe-4'>
              <Grid size={{ xs: 12, sm: 3 }}><CustomTextField fullWidth type='date' label='From' value={from} onChange={event => setFrom(event.target.value)} /></Grid>
              <Grid size={{ xs: 12, sm: 3 }}><CustomTextField fullWidth type='date' label='To' value={to} onChange={event => setTo(event.target.value)} /></Grid>
              <Grid size={{ xs: 12, sm: 3 }}>
                <CustomTextField select fullWidth label='Employee' value={reportEmployeeId} onChange={event => setReportEmployeeId(event.target.value)} SelectProps={{ native: true }}>
                  <option value=''>All employees</option>
                  {(employees.data?.data || summary.data?.data?.rows || []).map(row => (
                    <option key={row.id || row.employeeId} value={row.id || row.employeeId}>{row.name || row.employeeName}</option>
                  ))}
                </CustomTextField>
              </Grid>
              <Grid size={{ xs: 12, sm: 3 }}>
                <CustomTextField select fullWidth label='Shift' value={reportShiftId} onChange={event => setReportShiftId(event.target.value)} SelectProps={{ native: true }}>
                  <option value=''>All shifts</option>
                  {(shifts.data?.data || []).map(row => (
                    <option key={row.id} value={row.id}>{row.name}</option>
                  ))}
                </CustomTextField>
              </Grid>
              <Grid size={{ xs: 12 }} className='flex gap-2 items-end'>
                <Button onClick={() => { setFrom(today); setTo(today) }}>Today</Button>
                <Button onClick={() => { setFrom(addDaysIso(today, -6)); setTo(today) }}>Last 7 days</Button>
                <Button onClick={() => { setFrom(`${today.slice(0, 8)}01`); setTo(today) }}>This month</Button>
              </Grid>
              <Grid size={{ xs: 12 }}>
                {report.isLoading || !reportData ? (
                  <Typography>Loading report…</Typography>
                ) : (
                  <>
                    <Typography>Scheduled present {reportData.scheduledPresentPercent}%. Unassigned employees are excluded from that percentage. Scheduled days {reportData.scheduled}. Present {reportData.present}. Late {reportData.late}. Absent {reportData.absent}. Missing check-out {reportData.missingCheckout}. Confirmed hours {reportData.confirmedHoursMinutes} minutes. Unconfirmed hours {reportData.unconfirmedHours}. Overtime {reportData.overtimeMinutes} minutes. Corrections {(reportData.corrections || []).length}.</Typography>
                    <Typography color='text.secondary'>Minutes after scheduled start are counted from shift start, not from the end of grace. Unconfirmed hours stay unconfirmed until a real check-out is approved. Totals match the employee and day rows below.</Typography>
                  </>
                )}
              </Grid>
            </Grid>
          </ListCard>
          <ListCard title='Employee summary'>
            <DataTable
              loading={report.isLoading}
              empty='No employees in this report.'
              rows={reportData?.employees || []}
              rowKey={row => row.employeeId}
              columns={[
                { key: 'employeeName', label: 'Employee', render: row => `${row.employeeName}${row.employeeCode ? ` · ${row.employeeCode}` : ''}` },
                { key: 'scheduledDays', label: 'Scheduled' },
                { key: 'presentDays', label: 'Present' },
                { key: 'lateDays', label: 'Late' },
                { key: 'absentDays', label: 'Absent' },
                { key: 'leaveDays', label: 'Leave' },
                { key: 'dayOffDays', label: 'Day off' },
                { key: 'confirmedHoursMinutes', label: 'Confirmed hours', render: row => `${row.confirmedHoursMinutes ?? 0} min` },
                { key: 'unconfirmedHours', label: 'Unconfirmed hours', render: row => row.unconfirmedHours ? `${row.unconfirmedHours} day(s)` : '—' },
                { key: 'overtimeMinutes', label: 'Overtime', render: row => `${row.overtimeMinutes ?? 0} min` },
                { key: 'corrections', label: 'Corrections' }
              ]}
            />
          </ListCard>
          <ListCard title='Day rows'>
            <DataTable
              loading={report.isLoading}
              empty='No day rows in this report.'
              rows={reportData?.rows || []}
              rowKey={row => `${row.employeeId}-${row.date}`}
              columns={[
                { key: 'date', label: 'Date' },
                { key: 'employeeName', label: 'Employee', render: row => `${row.employeeName}${row.employeeCode ? ` · ${row.employeeCode}` : ''}` },
                { key: 'shiftName', label: 'Shift', render: row => row.shiftName || '—' },
                { key: 'dayStatus', label: 'Status', render: row => <StatusChip label={STATUS_LABEL[row.dayStatus] || row.dayStatus} color={STATUS_COLOR[row.dayStatus] || 'secondary'} /> },
                { key: 'punctuality', label: 'Arrival', render: row => row.punctuality ? (STATUS_LABEL[row.punctuality] || row.punctuality) : '—' },
                { key: 'hoursStatus', label: 'Hours', render: row => row.hoursStatus === 'confirmed' ? `${row.workedMinutes ?? 0} min` : row.hoursStatus ? 'Unconfirmed' : '—' },
                { key: 'checkInAt', label: 'Check-in', render: row => formatWhen(row.checkInAt, reportData?.timeZone || timeZone) },
                { key: 'checkOutAt', label: 'Check-out', render: row => formatWhen(row.checkOutAt, reportData?.timeZone || timeZone) }
              ]}
            />
          </ListCard>
        </>
      ) : null}
      <DetailsDialog open={Boolean(selected)} title={detail.data?.data?.employeeName || 'Attendance'} onClose={() => setSelected(null)} loading={detail.isLoading} error={detail.error} extraActions={detail.data?.data?.open && canDecide ? <Button color='error' onClick={() => forceClose.mutate()} disabled={!forceReason.trim() || forceClose.isPending}>Force close</Button> : null}>
        <DetailItem label='Date' value={detail.data?.data?.date} />
        <DetailItem label='Shift' value={detail.data?.data?.shiftSnapshot?.name} />
        <DetailItem label='Check-in' value={formatWhen(detail.data?.data?.checkInAt, detail.data?.data?.timeZone || timeZone)} />
        <DetailItem label='Scheduled start' value={formatWhen(detail.data?.data?.shiftSnapshot?.scheduledStartAt, detail.data?.data?.timeZone || timeZone)} />
        <DetailItem label='Check-out' value={formatWhen(detail.data?.data?.checkOutAt, detail.data?.data?.timeZone || timeZone)} />
        <DetailItem label='Punctuality' value={punctualityDetail(detail.data?.data, detail.data?.data?.timeZone || timeZone)} />
        <DetailItem label='Minutes after scheduled start' value={detail.data?.data?.lateMinutes} />
        <DetailItem label='Minutes before scheduled start' value={detail.data?.data?.earlyMinutes} />
        <DetailItem label='Grace' value={detail.data?.data?.shiftSnapshot?.graceMinutes} />
        <DetailItem label='Hours status' value={detail.data?.data?.hoursStatus} />
        <DetailItem label='Worked duration' value={detail.data?.data?.hoursStatus === 'confirmed' ? `${detail.data?.data?.workedMinutes ?? 0} min` : 'Unconfirmed'} />
        <DetailItem label='Scheduled end' value={formatWhen(detail.data?.data?.scheduledEndAt || detail.data?.data?.shiftSnapshot?.scheduledEndAt, detail.data?.data?.timeZone || timeZone)} />
        <DetailItem label='Departure' value={detail.data?.data?.departure} />
        <DetailItem label='Close reason' value={detail.data?.data?.closeReason} />
        <DetailItem label='GPS' value={detail.data?.data?.checkInLocation?.coordinates ? `${detail.data.data.checkInLocation.coordinates[1]}, ${detail.data.data.checkInLocation.coordinates[0]}` : '—'} />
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
          {(detail.data?.data?.events || []).length ? detail.data.data.events.map(event => (
            <Typography key={event.id}>{formatWhen(event.at, detail.data?.data?.timeZone || timeZone)} · {event.type}</Typography>
          )) : <Typography>No recorded events for this session.</Typography>}
        </Grid>
      </DetailsDialog>
      <FormDialog open={authOpen} title='Operational authorization' onClose={() => setAuthOpen(false)} onSave={() => createAuth.mutate()} saving={createAuth.isPending} error={createAuth.error} saveDisabled={!auth.employeeId || !auth.reason || !auth.startsAt || !auth.expiresAt}>
        <Grid size={{ xs: 12 }}>
          <CustomTextField select fullWidth label='Employee' value={auth.employeeId} onChange={event => setAuth({ ...auth, employeeId: event.target.value })} SelectProps={{ native: true }}>
            <option value=''>Select employee</option>
            {(employees.data?.data || summary.data?.data?.rows || []).map(row => (
              <option key={row.id || row.employeeId} value={row.id || row.employeeId}>{row.name || row.employeeName}</option>
            ))}
          </CustomTextField>
        </Grid>
        <Grid size={{ xs: 12 }}><CustomTextField fullWidth label='Reason' value={auth.reason} onChange={event => setAuth({ ...auth, reason: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth type='datetime-local' label='Starts' value={auth.startsAt} onChange={event => setAuth({ ...auth, startsAt: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth type='datetime-local' label='Expires' value={auth.expiresAt} onChange={event => setAuth({ ...auth, expiresAt: event.target.value })} /></Grid>
      </FormDialog>
    </>
  )
}
