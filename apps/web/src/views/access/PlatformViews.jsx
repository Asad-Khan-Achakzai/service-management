'use client'

import { useCallback, useState } from 'react'

import { useParams } from 'next/navigation'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import Grid from '@mui/material/Grid'
import MenuItem from '@mui/material/MenuItem'
import Typography from '@mui/material/Typography'

import Link from '@components/Link'
import PasswordField from '@components/PasswordField'
import CustomTextField from '@core/components/mui/TextField'
import TimezoneField from '@/components/TimezoneField'
import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { ErrorAlert, PageHeader } from './AccessChrome'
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

const emptyCompany = {
  legalName: '',
  tradingName: '',
  slug: '',
  owner: { name: '', email: '', password: '' }
}

function statusColor(status) {
  if (status === 'active' || status === 'succeeded' || status === 'approved') return 'success'
  if (status === 'suspended' || status === 'deactivated' || status === 'dead' || status === 'failed' || status === 'declined' || status === 'revoked' || status === 'expired') return 'error'
  if (status === 'pending' || status === 'queued' || status === 'running') return 'warning'
  
return 'secondary'
}

export function CompaniesView() {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewItem, setViewItem] = useState(null)
  const [form, setForm] = useState(emptyCompany)
  const [editForm, setEditForm] = useState({ tradingName: '', legalName: '', email: '', phone: '', timezone: '' })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [notice, setNotice] = useState('')
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => api.get('/platform/companies') })

  const create = useMutation({
    mutationFn: () => {
      const body = {
        legalName: form.legalName,
        tradingName: form.tradingName,
        owner: form.owner,
        ...(form.slug.trim() ? { slug: form.slug.trim() } : {})
      }

      
return api.post('/platform/companies', body)
    },
    onSuccess: () => {
      setOpen(false)
      setNotice('Company created.')
      queryClient.invalidateQueries({ queryKey: ['companies'] })
    }
  })

  const update = useMutation({
    mutationFn: () => api.patch(`/platform/companies/${editItem.id}`, {
      legalName: editForm.legalName.trim(),
      tradingName: editForm.tradingName.trim(),
      email: editForm.email.trim() || null,
      phone: editForm.phone.trim() || null,
      timezone: editForm.timezone.trim() || undefined
    }),
    onSuccess: () => {
      setEditItem(null)
      setNotice('Company updated.')
      queryClient.invalidateQueries({ queryKey: ['companies'] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['tradingName', 'legalName', 'slug', 'status']), [])
  const table = useClientTable(companies.data?.data, search, matcher)

  const openEdit = item => {
    setEditItem(item)
    setEditForm({
      tradingName: item.tradingName || '',
      legalName: item.legalName || '',
      email: item.email || '',
      phone: item.phone || '',
      timezone: item.timezone || ''
    })
    update.reset()
  }

  return (
    <>
      <ListCard
        title='Companies'
        action={<AddButton label='New company' onClick={() => { create.reset(); setForm(emptyCompany); setOpen(true) }} />}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search companies'
        notice={notice}
        onNotice={() => setNotice('')}
        error={companies.error}
        extra={<Typography color='text.secondary'>Creating a company also creates its Company Admin and the Manager and Driver templates.</Typography>}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={companies.isLoading}
          empty='No companies'
          rows={table.pageRows}
          columns={[
            { key: 'tradingName', label: 'Name', render: row => <Link href={`/platform/companies/${row.id}`}><Typography fontWeight={500} color='primary.main'>{row.tradingName}</Typography></Link> },
            { key: 'slug', label: 'Slug' },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.tradingName} onView={() => setViewItem(row)} onEdit={() => openEdit(row)} /> }
          ]}
        />
      </ListCard>
      <FormDialog open={open} title='New company' onClose={() => setOpen(false)} onSave={() => create.mutate()} saveLabel='Create' saving={create.isPending} error={create.error} maxWidth='sm'>
        <Grid size={{ xs: 12 }}><CustomTextField label='Legal name' value={form.legalName} onChange={event => setForm({ ...form, legalName: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Trading name' value={form.tradingName} onChange={event => setForm({ ...form, tradingName: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Slug' value={form.slug} onChange={event => setForm({ ...form, slug: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Company Admin name' value={form.owner.name} onChange={event => setForm({ ...form, owner: { ...form.owner, name: event.target.value } })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Company Admin email' value={form.owner.email} onChange={event => setForm({ ...form, owner: { ...form.owner, email: event.target.value } })} /></Grid>
        <Grid size={{ xs: 12 }}><PasswordField label='Company Admin password' value={form.owner.password} onChange={event => setForm({ ...form, owner: { ...form.owner, password: event.target.value } })} /></Grid>
      </FormDialog>
      <FormDialog open={Boolean(editItem)} title='Edit company' onClose={() => setEditItem(null)} onSave={() => update.mutate()} saving={update.isPending} error={update.error} maxWidth='sm'>
        <Grid size={{ xs: 12 }}><CustomTextField label='Legal name' value={editForm.legalName} onChange={event => setEditForm({ ...editForm, legalName: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Trading name' value={editForm.tradingName} onChange={event => setEditForm({ ...editForm, tradingName: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Email' value={editForm.email} onChange={event => setEditForm({ ...editForm, email: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Phone' value={editForm.phone} onChange={event => setEditForm({ ...editForm, phone: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><TimezoneField value={editForm.timezone} onChange={timezone => setEditForm({ ...editForm, timezone })} /></Grid>
      </FormDialog>
      <DetailsDialog open={Boolean(viewItem)} title='Company Details' onClose={() => setViewItem(null)} onEdit={viewItem ? () => { const item = viewItem;

 setViewItem(null); openEdit(item) } : undefined}>
        {viewItem ? (
          <>
            <DetailItem label='Trading name' value={viewItem.tradingName} />
            <DetailItem label='Legal name' value={viewItem.legalName} />
            <DetailItem label='Slug' value={viewItem.slug} />
            <DetailItem label='Status' value={<StatusChip label={viewItem.status} color={statusColor(viewItem.status)} />} />
            <DetailItem label='Currency' value={viewItem.currency} />
            <DetailItem label='Timezone' value={viewItem.timezone} />
            <Grid size={{ xs: 12 }}><Link href={`/platform/companies/${viewItem.id}`}>Open company page</Link></Grid>
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function CompanyDetailView() {
  const params = useParams()
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('Investigate a reported billing issue')
  const company = useQuery({ queryKey: ['company', params.id], queryFn: () => api.get(`/platform/companies/${params.id}`) })

  const status = useMutation({
    mutationFn: next => api.post(`/platform/companies/${params.id}/status`, { status: next }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['company', params.id] })
  })

  const support = useMutation({
    mutationFn: () => api.post(`/platform/companies/${params.id}/support-access`, { reason })
  })

  const data = company.data?.data

  return (
    <div>
      <PageHeader title={data?.tradingName || 'Company'} subtitle={data ? `${data.slug} · ${data.status}` : ''} />
      <ErrorAlert error={company.error || status.error || support.error} />
      {data ? (
        <Card>
          <CardContent className='flex flex-col gap-4 max-is-[520px]'>
            <Typography>Currency {data.currency}</Typography>
            <Typography>Timezone {data.timezone}</Typography>
            <div className='flex gap-2'>
              <Button variant='contained' onClick={() => status.mutate('active')}>Activate</Button>
              <Button color='warning' variant='tonal' onClick={() => status.mutate('suspended')}>Suspend</Button>
            </div>
            <CustomTextField label='Support reason' value={reason} onChange={event => setReason(event.target.value)} />
            <Button variant='outlined' onClick={() => support.mutate()} disabled={support.isPending || reason.trim().length < 3}>Request read-only support access</Button>
            {support.data ? (
              <Typography>
                Request {support.data.data.status}. The company owner reviews it under Administration → Support access.
                {' '}
                <Link href='/platform/support'>Open support requests</Link>
              </Typography>
            ) : (
              <Typography color='text.secondary'>The owner must approve this request. Approved access is read-only and lasts two hours.</Typography>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

export function PlatformUsersView() {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewItem, setViewItem] = useState(null)
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [editForm, setEditForm] = useState({ name: '', status: 'active' })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [notice, setNotice] = useState('')
  const users = useQuery({ queryKey: ['platform-users'], queryFn: () => api.get('/platform/users') })

  const create = useMutation({
    mutationFn: () => api.post('/platform/users', form),
    onSuccess: () => {
      setOpen(false)
      setNotice('Platform user created.')
      queryClient.invalidateQueries({ queryKey: ['platform-users'] })
    }
  })

  const update = useMutation({
    mutationFn: () => api.patch(`/platform/users/${editItem.id}`, { name: editForm.name.trim(), status: editForm.status }),
    onSuccess: () => {
      setEditItem(null)
      setNotice('Platform user updated.')
      queryClient.invalidateQueries({ queryKey: ['platform-users'] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['name', 'email', 'status']), [])
  const table = useClientTable(users.data?.data, search, matcher)

  const openEdit = item => {
    setEditItem(item)
    setEditForm({ name: item.name || '', status: item.status || 'active' })
    update.reset()
  }

  return (
    <>
      <ListCard
        title='Platform users'
        action={<AddButton label='Add user' onClick={() => { create.reset(); setForm({ name: '', email: '', password: '' }); setOpen(true) }} />}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search platform users'
        notice={notice}
        onNotice={() => setNotice('')}
        error={users.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={users.isLoading}
          empty='No platform users'
          rows={table.pageRows}
          columns={[
            { key: 'name', label: 'Name', render: row => <Typography fontWeight={500} color='text.primary'>{row.name}</Typography> },
            { key: 'email', label: 'Email' },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.name} onView={() => setViewItem(row)} onEdit={() => openEdit(row)} /> }
          ]}
        />
      </ListCard>
      <FormDialog open={open} title='Add platform user' onClose={() => setOpen(false)} onSave={() => create.mutate()} saveLabel='Create' saving={create.isPending} error={create.error} maxWidth='sm'>
        <Grid size={{ xs: 12 }}><CustomTextField label='Name' value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Email' value={form.email} onChange={event => setForm({ ...form, email: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><PasswordField label='Password' value={form.password} onChange={event => setForm({ ...form, password: event.target.value })} /></Grid>
      </FormDialog>
      <FormDialog open={Boolean(editItem)} title='Edit platform user' onClose={() => setEditItem(null)} onSave={() => update.mutate()} saving={update.isPending} error={update.error} maxWidth='sm'>
        <Grid size={{ xs: 12 }}><CustomTextField label='Name' value={editForm.name} onChange={event => setEditForm({ ...editForm, name: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}>
          <CustomTextField select label='Status' value={editForm.status} onChange={event => setEditForm({ ...editForm, status: event.target.value })}>
            {['active', 'suspended', 'deactivated'].map(item => <MenuItem key={item} value={item}>{item}</MenuItem>)}
          </CustomTextField>
        </Grid>
      </FormDialog>
      <DetailsDialog open={Boolean(viewItem)} title='Platform User Details' onClose={() => setViewItem(null)} onEdit={viewItem ? () => { const item = viewItem;

 setViewItem(null); openEdit(item) } : undefined}>
        {viewItem ? (
          <>
            <DetailItem label='Name' value={viewItem.name} />
            <DetailItem label='Email' value={viewItem.email} />
            <DetailItem label='Status' value={<StatusChip label={viewItem.status} color={statusColor(viewItem.status)} />} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function JobsView() {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [viewItem, setViewItem] = useState(null)
  const jobs = useQuery({
    queryKey: ['jobs', status],
    queryFn: () => api.get(status ? `/platform/jobs?status=${status}` : '/platform/jobs')
  })

  const requeue = useMutation({
    mutationFn: id => api.post(`/platform/jobs/${id}/requeue`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['jobs'] })
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['type', 'status', 'lastError', 'companyName', 'companySlug']), [])
  const table = useClientTable(jobs.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Background jobs'
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search jobs'
        error={jobs.error || requeue.error}
        extra={
          <CustomTextField select label='Status' value={status} onChange={event => setStatus(event.target.value)} className='min-is-[180px]'>
            <MenuItem value=''>all</MenuItem>
            {['queued', 'running', 'failed', 'dead', 'succeeded'].map(item => (
              <MenuItem key={item} value={item}>{item}</MenuItem>
            ))}
          </CustomTextField>
        }
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={jobs.isLoading}
          empty={jobs.error ? 'Background jobs could not be loaded.' : 'No background jobs found. Jobs appear here when application workflows or scheduled tasks generate them.'}
          rows={table.pageRows}
          columns={[
            { key: 'type', label: 'Type', render: row => <Typography fontWeight={500} color='text.primary'>{row.type}</Typography> },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            { key: 'companyName', label: 'Company', render: row => row.companyName || row.companySlug || '—' },
            { key: 'createdAt', label: 'Created', render: row => formatWhen(row.createdAt) },
            { key: 'lastAttemptedAt', label: 'Last attempt', render: row => formatWhen(row.lastAttemptedAt) },
            { key: 'attempts', label: 'Retries', render: row => `${row.attempts}/${row.maxAttempts}` },
            { key: 'lastError', label: 'Error' },
            {
              key: 'actions',
              label: 'Actions',
              render: row => (
                <RowActions
                  name={row.type}
                  onView={() => setViewItem(row)}
                  extra={row.status === 'dead' || row.status === 'failed' ? <Button size='small' onClick={() => requeue.mutate(row.id)}>Requeue</Button> : null}
                />
              )
            }
          ]}
        />
      </ListCard>
      <DetailsDialog open={Boolean(viewItem)} title='Job Details' onClose={() => setViewItem(null)}>
        {viewItem ? (
          <>
            <DetailItem label='Type' value={viewItem.type} />
            <DetailItem label='Status' value={viewItem.status} />
            <DetailItem label='Company' value={viewItem.companyName || viewItem.companySlug} />
            <DetailItem label='Created' value={formatWhen(viewItem.createdAt)} />
            <DetailItem label='Last attempt' value={formatWhen(viewItem.lastAttemptedAt)} />
            <DetailItem label='Finished' value={formatWhen(viewItem.finishedAt)} />
            <DetailItem label='Retries' value={`${viewItem.attempts}/${viewItem.maxAttempts}`} />
            <DetailItem label='Error' value={viewItem.lastError} size={{ xs: 12 }} />
            {viewItem.result ? <DetailItem label='Integrity result' value={viewItem.result.ok ? 'ok' : 'failed'} /> : null}
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function PlatformSupportView() {
  const queryClient = useQueryClient()
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [viewItem, setViewItem] = useState(null)
  const rows = useQuery({ queryKey: ['platform-support'], queryFn: () => api.get('/platform/support-access') })
  const enter = useMutation({
    mutationFn: id => api.post(`/platform/support-access/${id}/enter`),
    onSuccess: () => {
      window.location.href = '/home'
    }
  })
  const revoke = useMutation({
    mutationFn: id => api.post(`/platform/support-access/${id}/revoke`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['platform-support'] })
  })
  const matcher = useCallback((row, q) => textMatch(row, q, ['companyName', 'companySlug', 'reason', 'status', 'requesterEmail']), [])
  const table = useClientTable(rows.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Support requests'
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search support requests'
        error={rows.error || enter.error || revoke.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={rows.isLoading}
          empty={rows.error ? 'Support requests could not be loaded.' : 'No support requests found. To request temporary company access, open a company and submit a support request with a reason.'}
          rows={table.pageRows}
          columns={[
            { key: 'companyName', label: 'Company', render: row => <Typography fontWeight={500} color='text.primary'>{row.companyName || row.companySlug}</Typography> },
            { key: 'reason', label: 'Reason' },
            { key: 'requesterName', label: 'Requester', render: row => row.requesterName || row.requesterEmail },
            { key: 'createdAt', label: 'Requested', render: row => formatWhen(row.createdAt) },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            {
              key: 'actions',
              label: 'Actions',
              render: row => (
                <RowActions
                  name={row.reason}
                  onView={() => setViewItem(row)}
                  extra={
                    <>
                      {row.grantActive ? <Button size='small' variant='contained' onClick={() => enter.mutate(row.id)}>Enter company</Button> : null}
                      {row.grantActive ? <Button size='small' color='error' onClick={() => revoke.mutate(row.id)}>Revoke</Button> : null}
                    </>
                  }
                />
              )
            }
          ]}
        />
      </ListCard>
      <DetailsDialog open={Boolean(viewItem)} title='Support Request Details' onClose={() => setViewItem(null)}>
        {viewItem ? (
          <>
            <DetailItem label='Company' value={viewItem.companyName || viewItem.companySlug} />
            <DetailItem label='Requester' value={viewItem.requesterName || viewItem.requesterEmail} />
            <DetailItem label='Status' value={viewItem.status} />
            <DetailItem label='Requested' value={formatWhen(viewItem.createdAt)} />
            <DetailItem label='Decided' value={formatWhen(viewItem.decidedAt)} />
            <DetailItem label='Expires' value={formatWhen(viewItem.expiresAt)} />
            <DetailItem label='Grant active' value={viewItem.grantActive ? 'yes' : 'no'} />
            <DetailItem label='Reason' value={viewItem.reason} size={{ xs: 12 }} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}
