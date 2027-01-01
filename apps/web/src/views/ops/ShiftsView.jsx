'use client'

import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import Grid from '@mui/material/Grid'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import { useSession, useSupportReadOnly } from '@/contexts/SessionContext'
import { ErrorAlert, PageHeader } from '@views/access/AccessChrome'
import {
  AddButton,
  DataTable,
  DetailItem,
  DetailsDialog,
  FormDialog,
  ListCard,
  RowActions,
  StatusChip,
  textMatch,
  useClientTable,
  useDebouncedValue
} from '@views/shared/ListChrome'

const WEEKDAYS = [
  [0, 'Sunday'],
  [1, 'Monday'],
  [2, 'Tuesday'],
  [3, 'Wednesday'],
  [4, 'Thursday'],
  [5, 'Friday'],
  [6, 'Saturday']
]

function minutesLabel(value) {
  const hours = String(Math.floor(Number(value) / 60)).padStart(2, '0')
  const minutes = String(Number(value) % 60).padStart(2, '0')
  return `${hours}:${minutes}`
}

function parseTime(value) {
  const [hours, minutes] = String(value || '00:00').split(':').map(Number)
  return hours * 60 + minutes
}

function todayIso() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

export function ShiftsView() {
  const session = useSession()
  const readOnly = useSupportReadOnly()
  const canManage = Boolean(session?.permissions?.includes('schedules.manage')) && !readOnly
  const client = useQueryClient()
  const shifts = useQuery({ queryKey: ['shifts'], queryFn: () => api.get('/shifts') })
  const employees = useQuery({ queryKey: ['employees'], queryFn: () => api.get('/employees'), enabled: canManage || Boolean(session?.permissions?.includes('employees.manage')) })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const matcher = useMemo(() => (row, q) => textMatch(row, q, ['name']), [])
  const table = useClientTable(shifts.data?.data, search, matcher)
  const [createOpen, setCreateOpen] = useState(false)
  const [form, setForm] = useState({ name: '', start: '08:00', end: '17:00', graceMinutes: 10 })
  const [selected, setSelected] = useState(null)
  const detail = useQuery({ queryKey: ['shift', selected], queryFn: () => api.get(`/shifts/${selected}`), enabled: Boolean(selected) })
  const [assignOpen, setAssignOpen] = useState(false)
  const [assign, setAssign] = useState({ employeeIds: [], workingDays: [0, 1, 2, 3, 4], effectiveFrom: todayIso(), effectiveTo: '', endPrevious: false })
  const [editOpen, setEditOpen] = useState(false)
  const [edit, setEdit] = useState({ name: '', start: '08:00', end: '17:00', graceMinutes: 10, effectiveDate: todayIso() })
  const [endAssignment, setEndAssignment] = useState({ id: '', effectiveTo: todayIso(), reason: '' })
  const [deactivateDate, setDeactivateDate] = useState(todayIso())

  const refresh = () => {
    client.invalidateQueries({ queryKey: ['shifts'] })
    client.invalidateQueries({ queryKey: ['shift', selected] })
  }

  const create = useMutation({
    mutationFn: () => api.post('/shifts', { name: form.name, startMinutes: parseTime(form.start), endMinutes: parseTime(form.end), graceMinutes: Number(form.graceMinutes) }),
    onSuccess: () => {
      setCreateOpen(false)
      setForm({ name: '', start: '08:00', end: '17:00', graceMinutes: 10 })
      refresh()
    }
  })
  const saveAssign = useMutation({
    mutationFn: () => api.post('/shift-assignments', {
      shiftId: selected,
      employeeIds: assign.employeeIds,
      workingDays: assign.workingDays,
      effectiveFrom: assign.effectiveFrom,
      effectiveTo: assign.effectiveTo || null,
      endPrevious: assign.endPrevious
    }),
    onSuccess: () => {
      setAssignOpen(false)
      refresh()
    }
  })
  const saveEdit = useMutation({
    mutationFn: () => api.patch(`/shifts/${selected}`, {
      name: edit.name,
      startMinutes: parseTime(edit.start),
      endMinutes: parseTime(edit.end),
      graceMinutes: Number(edit.graceMinutes),
      effectiveDate: edit.effectiveDate
    }),
    onSuccess: () => {
      setEditOpen(false)
      refresh()
    }
  })
  const deactivate = useMutation({
    mutationFn: () => api.post(`/shifts/${selected}/deactivate`, { effectiveDate: deactivateDate }),
    onSuccess: refresh
  })
  const saveEnd = useMutation({
    mutationFn: () => api.post(`/shift-assignments/${endAssignment.id}/end`, { effectiveTo: endAssignment.effectiveTo, reason: endAssignment.reason || undefined }),
    onSuccess: () => {
      setEndAssignment({ id: '', effectiveTo: todayIso(), reason: '' })
      refresh()
    }
  })

  const toggleEmployee = id => {
    setAssign(current => ({
      ...current,
      employeeIds: current.employeeIds.includes(id) ? current.employeeIds.filter(item => item !== id) : [...current.employeeIds, id]
    }))
  }
  const toggleDay = day => {
    setAssign(current => ({
      ...current,
      workingDays: current.workingDays.includes(day) ? current.workingDays.filter(item => item !== day) : [...current.workingDays, day].sort()
    }))
  }

  return (
    <>
      <PageHeader title='Shifts' subtitle='Create shifts, assign employees, and review current and historical assignments.' />
      <ErrorAlert error={shifts.error} />
      <ListCard
        title='Shift list'
        action={canManage ? <AddButton label='Create shift' onClick={() => setCreateOpen(true)} /> : null}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search shifts'
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={shifts.isLoading}
          empty='No shifts yet.'
          rows={table.pageRows}
          columns={[
            { key: 'name', label: 'Name' },
            { key: 'startMinutes', label: 'Start', render: row => minutesLabel(row.startMinutes) },
            { key: 'endMinutes', label: 'End', render: row => minutesLabel(row.endMinutes) },
            { key: 'graceMinutes', label: 'Grace' },
            { key: 'active', label: 'Status', render: row => <StatusChip label={row.active ? 'Active' : 'Inactive'} color={row.active ? 'success' : 'secondary'} /> },
            { key: 'actions', label: '', render: row => <RowActions name={row.name} onView={() => setSelected(row.id)} /> }
          ]}
        />
      </ListCard>

      <FormDialog open={createOpen} title='Create shift' onClose={() => setCreateOpen(false)} onSave={() => create.mutate()} saving={create.isPending} error={create.error} saveDisabled={!form.name}>
        <Grid size={{ xs: 12 }}><CustomTextField fullWidth label='Name' value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth type='time' label='Start' value={form.start} onChange={event => setForm({ ...form, start: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth type='time' label='End' value={form.end} onChange={event => setForm({ ...form, end: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth type='number' label='Grace minutes' value={form.graceMinutes} onChange={event => setForm({ ...form, graceMinutes: event.target.value })} /></Grid>
      </FormDialog>

      <DetailsDialog
        open={Boolean(selected)}
        title={detail.data?.data?.name || 'Shift'}
        onClose={() => setSelected(null)}
        loading={detail.isLoading}
        error={detail.error}
        maxWidth='md'
        extraActions={canManage && detail.data?.data?.active ? (
          <>
            <Button onClick={() => { setEdit({ name: detail.data.data.name, start: minutesLabel(detail.data.data.startMinutes), end: minutesLabel(detail.data.data.endMinutes), graceMinutes: detail.data.data.graceMinutes, effectiveDate: todayIso() }); setEditOpen(true) }}>Edit shift</Button>
            <Button onClick={() => setAssignOpen(true)}>Assign employees</Button>
          </>
        ) : null}
      >
        <DetailItem label='Start' value={minutesLabel(detail.data?.data?.startMinutes)} />
        <DetailItem label='End' value={minutesLabel(detail.data?.data?.endMinutes)} />
        <DetailItem label='Grace' value={detail.data?.data?.graceMinutes} />
        <DetailItem label='Status' value={detail.data?.data?.active ? 'Active' : `Inactive from ${detail.data?.data?.deactivatedEffectiveDate || ''}`} />
        <Grid size={{ xs: 12 }}>
          <Typography variant='h6'>Assignments</Typography>
          <DataTable
            empty='No assignments yet.'
            rows={detail.data?.data?.assignments || []}
            columns={[
              { key: 'employeeName', label: 'Employee' },
              { key: 'effectiveFrom', label: 'From' },
              { key: 'effectiveTo', label: 'To', render: row => row.effectiveTo || 'Open' },
              { key: 'workingDays', label: 'Days', render: row => (row.workingDays || []).map(day => WEEKDAYS[day][1].slice(0, 3)).join(', ') },
              { key: 'current', label: 'Current', render: row => row.current ? 'Yes' : 'No' },
              { key: 'actions', label: '', render: row => canManage && row.current ? <Button size='small' onClick={() => setEndAssignment({ id: row.id, effectiveTo: todayIso(), reason: '' })}>End</Button> : null }
            ]}
          />
        </Grid>
        {canManage && detail.data?.data?.active ? (
          <Grid size={{ xs: 12 }} className='flex gap-3 items-end'>
            <CustomTextField type='date' label='Deactivate from' value={deactivateDate} onChange={event => setDeactivateDate(event.target.value)} />
            <Button color='error' onClick={() => deactivate.mutate()} disabled={deactivate.isPending}>Deactivate shift</Button>
          </Grid>
        ) : null}
        <ErrorAlert error={deactivate.error} />
      </DetailsDialog>

      <FormDialog open={assignOpen} title='Assign employees' onClose={() => setAssignOpen(false)} onSave={() => saveAssign.mutate()} saving={saveAssign.isPending} error={saveAssign.error} saveDisabled={!assign.employeeIds.length}>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth type='date' label='Effective from' value={assign.effectiveFrom} onChange={event => setAssign({ ...assign, effectiveFrom: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth type='date' label='Effective to' value={assign.effectiveTo} onChange={event => setAssign({ ...assign, effectiveTo: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}>
          {WEEKDAYS.map(([day, label]) => (
            <FormControlLabel key={day} control={<Checkbox checked={assign.workingDays.includes(day)} onChange={() => toggleDay(day)} />} label={label} />
          ))}
        </Grid>
        <Grid size={{ xs: 12 }}>
          <FormControlLabel control={<Checkbox checked={assign.endPrevious} onChange={event => setAssign({ ...assign, endPrevious: event.target.checked })} />} label='End the current assignment the day before this start date' />
        </Grid>
        <Grid size={{ xs: 12 }}>
          {(employees.data?.data || []).map(employee => (
            <FormControlLabel key={employee.id} control={<Checkbox checked={assign.employeeIds.includes(employee.id)} onChange={() => toggleEmployee(employee.id)} />} label={`${employee.name} (${employee.code})`} />
          ))}
        </Grid>
      </FormDialog>

      <FormDialog open={Boolean(endAssignment.id)} title='End assignment' onClose={() => setEndAssignment({ id: '', effectiveTo: todayIso(), reason: '' })} onSave={() => saveEnd.mutate()} saving={saveEnd.isPending} error={saveEnd.error} saveDisabled={!endAssignment.effectiveTo}>
        <Grid size={{ xs: 12 }}><CustomTextField fullWidth type='date' label='Effective to' value={endAssignment.effectiveTo} onChange={event => setEndAssignment({ ...endAssignment, effectiveTo: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField fullWidth label='Reason' value={endAssignment.reason} onChange={event => setEndAssignment({ ...endAssignment, reason: event.target.value })} /></Grid>
      </FormDialog>

      <FormDialog open={editOpen} title='Edit shift' onClose={() => setEditOpen(false)} onSave={() => saveEdit.mutate()} saving={saveEdit.isPending} error={saveEdit.error}>
        <Grid size={{ xs: 12 }}><CustomTextField fullWidth label='Name' value={edit.name} onChange={event => setEdit({ ...edit, name: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth type='time' label='Start' value={edit.start} onChange={event => setEdit({ ...edit, start: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth type='time' label='End' value={edit.end} onChange={event => setEdit({ ...edit, end: event.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth type='number' label='Grace minutes' value={edit.graceMinutes} onChange={event => setEdit({ ...edit, graceMinutes: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField fullWidth type='date' label='Effective date' value={edit.effectiveDate} onChange={event => setEdit({ ...edit, effectiveDate: event.target.value })} /></Grid>
      </FormDialog>
    </>
  )
}
