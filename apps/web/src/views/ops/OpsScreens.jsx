'use client'

import { useCallback, useState } from 'react'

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
  money,
  textMatch,
  useClientTable,
  useDebouncedValue
} from '@views/shared/ListChrome'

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
  const operational = finance || permissions.has('services.create') || permissions.has('dispatch.assign')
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
  const client = useQueryClient()
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState({ serviceTypeId: '', customerId: '', address: '' })
  const [viewId, setViewId] = useState(null)
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [notice, setNotice] = useState('')
  const catalogue = useQuery({ queryKey: ['catalogue'], queryFn: () => api.get('/catalogue') })
  const customers = useQuery({ queryKey: ['customers'], queryFn: () => api.get('/customers') })
  const services = useQuery({ queryKey: ['services'], queryFn: () => api.get('/services') })
  const detail = useQuery({ queryKey: ['service', viewId], queryFn: () => api.get(`/services/${viewId}`), enabled: Boolean(viewId) })

  const create = useMutation({
    mutationFn: () => api.post('/services', {
      serviceTypeId: form.serviceTypeId,
      customerId: form.customerId || undefined,
      location: form.address ? { address: form.address } : undefined
    }, { idempotencyKey: true }),
    onSuccess: result => {
      setNotice(`Draft ${result.data.reference} created.`)
      setFormOpen(false)
      setForm({ serviceTypeId: '', customerId: '', address: '' })
      client.invalidateQueries({ queryKey: ['services'] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['reference', 'status', row => row.customer?.name, row => row.location?.address]), [])
  const table = useClientTable(services.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Services'
        action={readOnly ? null : <AddButton label='Add Service' onClick={() => { create.reset(); setFormOpen(true) }} />}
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
            { key: 'net', label: 'Net', render: row => money(row.pricing?.netMinor) },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.reference} onView={() => setViewId(row.id)} /> }
          ]}
        />
      </ListCard>
      <FormDialog
        open={formOpen}
        title='Add Service'
        onClose={() => setFormOpen(false)}
        onSave={() => create.mutate()}
        saveDisabled={!form.serviceTypeId}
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
          <CustomTextField select fullWidth label='Customer' value={form.customerId} onChange={e => setForm({ ...form, customerId: e.target.value })}>
            <MenuItem value=''>None</MenuItem>
            {(customers.data?.data || []).map(customer => (
              <MenuItem key={customer.id} value={customer.id}>{customer.name}</MenuItem>
            ))}
          </CustomTextField>
        </Grid>
        <Grid size={{ xs: 12 }}>
          <CustomTextField fullWidth label='Pickup address' value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
        </Grid>
      </FormDialog>
      <DetailsDialog open={Boolean(viewId)} title='Service Details' onClose={() => setViewId(null)} loading={detail.isLoading} error={detail.error}>
        {detail.data?.data ? (
          <>
            <DetailItem label='Reference' value={detail.data.data.reference} />
            <DetailItem label='Status' value={<StatusChip label={detail.data.data.status} color={statusColor(detail.data.data.status)} />} />
            <DetailItem label='Customer' value={detail.data.data.customer?.name} />
            <DetailItem label='Net' value={money(detail.data.data.pricing?.netMinor)} />
            <DetailItem label='Pickup' value={detail.data.data.location?.address} size={{ xs: 12 }} />
            <DetailItem label='Payment' value={detail.data.data.paymentStatus} />
            <DetailItem label='Date' value={detail.data.data.civilDate} />
            <DetailItem label='Notes' value={detail.data.data.notes} size={{ xs: 12 }} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function DispatchView() {
  const readOnly = useSupportReadOnly()
  const services = useQuery({ queryKey: ['services', 'pending'], queryFn: () => api.get('/services?status=pending_assignment') })
  const [selected, setSelected] = useState('')
  const [driverId, setDriverId] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const recommendations = useQuery({ queryKey: ['recommendations', selected], queryFn: () => api.get(`/services/${selected}/recommendations`), enabled: Boolean(selected) })

  const assign = useMutation({
    mutationFn: () => {
      const service = (services.data?.data || []).find(item => item.id === selected)

      
return api.post(`/services/${selected}/assign`, { driverId, version: service.version })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['reference', 'status']), [])
  const table = useClientTable(services.data?.data, search, matcher)
  const recMatcher = useCallback((row, q) => textMatch(row, q, ['name', 'excludedReason']), [])
  const recTable = useClientTable(recommendations.data?.data, '', recMatcher)

  return (
    <Grid container spacing={4}>
      <Grid size={{ xs: 12 }}>
        <ListCard
          title='Dispatch'
          search={searchInput}
          onSearch={setSearchInput}
          searchPlaceholder='Search waiting services'
          error={services.error}
          count={table.filtered.length}
          page={table.page}
          rowsPerPage={table.rowsPerPage}
          onPageChange={table.setPage}
          onRowsPerPageChange={table.setRowsPerPage}
        >
          <DataTable
            loading={services.isLoading}
            empty='Nothing is waiting for assignment.'
            rows={table.pageRows}
            columns={[
              { key: 'reference', label: 'Service', render: row => <Typography fontWeight={500} color='text.primary'>{row.reference}</Typography> },
              { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
              { key: 'actions', label: 'Actions', render: row => <Button size='small' onClick={() => { setSelected(row.id); setDriverId('') }}>Recommend</Button> }
            ]}
          />
        </ListCard>
      </Grid>
      <Grid size={{ xs: 12 }}>
        <ListCard title='Recommended drivers' error={assign.error || recommendations.error}>
          <DataTable
            loading={Boolean(selected) && recommendations.isLoading}
            empty='Select a service to see drivers.'
            rows={recTable.filtered}
            rowKey={row => row.id}
            columns={[
              { key: 'name', label: 'Driver' },
              { key: 'eligible', label: 'Eligible', render: row => row.eligible ? 'Yes' : row.excludedReason },
              { key: 'score', label: 'Score', render: row => row.eligible ? Number(row.score).toFixed(2) : '—' },
              { key: 'use', label: 'Actions', render: row => <Button size='small' disabled={!row.eligible} onClick={() => setDriverId(row.id)}>Select</Button> }
            ]}
          />
          <div className='pli-6 pbe-4 flex flex-col gap-3'>
            {readOnly ? null : <Button variant='contained' disabled={!selected || !driverId || assign.isPending} onClick={() => assign.mutate()}>Assign selected driver</Button>}
            {assign.isSuccess ? <Alert severity='success'>Assigned.</Alert> : null}
          </div>
        </ListCard>
      </Grid>
    </Grid>
  )
}

export function DriverView() {
  const client = useQueryClient()
  const jobs = useQuery({ queryKey: ['my-jobs'], queryFn: () => api.get('/driver/services'), retry: false })
  const checkIn = useMutation({ mutationFn: () => api.post('/driver/check-in', {}), onSuccess: () => client.invalidateQueries({ queryKey: ['my-jobs'] }) })
  const refresh = () => client.invalidateQueries({ queryKey: ['my-jobs'] })

  const respond = useMutation({
    mutationFn: ({ id, decision }) => api.post(`/driver/assignments/${id}/respond`, { decision, reason: decision === 'rejected' ? 'Cannot take this job' : undefined }),
    onSuccess: refresh
  })

  const advance = useMutation({
    mutationFn: ({ id, to, version }) => api.post(`/driver/services/${id}/advance`, { to, version }),
    onSuccess: refresh
  })

  const complete = useMutation({
    mutationFn: row =>
      api.post(`/driver/services/${row.id}/complete`, {
        version: row.version,
        payments: row.pricing?.netMinor
          ? [{ sourceKey: `cash-${row.id}`, amountMinor: row.pricing.netMinor, method: 'cash', receiverType: 'driver' }]
          : []
      }),
    onSuccess: refresh
  })

  const next = { accepted: 'en_route', en_route: 'arrived', arrived: 'in_progress' }
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const matcher = useCallback((row, q) => textMatch(row, q, ['reference', 'status', row => row.location?.address]), [])
  const table = useClientTable(jobs.data?.data, search, matcher)

  return (
    <ListCard
      title='My jobs'
      action={<Button variant='contained' onClick={() => checkIn.mutate()} disabled={checkIn.isPending}>Check in</Button>}
      search={searchInput}
      onSearch={setSearchInput}
      searchPlaceholder='Search jobs'
      error={jobs.error || checkIn.error || advance.error || respond.error || complete.error}
      extra={<Typography color='text.secondary'>Use this on a phone browser. A browser tab cannot keep reporting location after the screen locks.</Typography>}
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
                {row.status === 'in_progress' ? <Button size='small' variant='contained' onClick={() => complete.mutate(row)}>Complete</Button> : null}
                {row.location?.coordinates ? (
                  <Button size='small' component='a' href={`https://www.google.com/maps?q=${row.location.coordinates[1]},${row.location.coordinates[0]}`} target='_blank' rel='noreferrer'>Navigate</Button>
                ) : null}
              </div>
            )
          }
        ]}
      />
    </ListCard>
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
  const client = useQueryClient()
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: () => api.get('/drivers') })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewId, setViewId] = useState(null)
  const [form, setForm] = useState({ name: '', email: '', password: '', phone: '', licenceNumber: '' })
  const [notice, setNotice] = useState('')
  const detail = useQuery({ queryKey: ['driver', viewId], queryFn: () => api.get(`/drivers/${viewId}`), enabled: Boolean(viewId) })

  const save = useMutation({
    mutationFn: () => {
      if (editItem) {
        return api.patch(`/drivers/${editItem.id}`, {
          name: form.name.trim(),
          phone: form.phone.trim(),
          email: form.email.trim(),
          licenceNumber: form.licenceNumber.trim()
        })
      }

      
return api.post('/drivers', {
        name: form.name.trim(),
        email: form.email.trim() || undefined,
        password: form.password || undefined,
        phone: form.phone.trim() || undefined,
        licenceNumber: form.licenceNumber.trim() || undefined
      }, { idempotencyKey: true })
    },
    onSuccess: () => {
      setNotice(editItem ? 'Driver updated.' : 'Driver created.')
      setFormOpen(false)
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
    setForm(item ? {
      name: item.name || '',
      email: item.email || '',
      password: '',
      phone: item.phone || '',
      licenceNumber: item.licenceNumber || ''
    } : { name: '', email: '', password: '', phone: '', licenceNumber: '' })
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
            { key: 'name', label: 'Name', render: row => <Typography fontWeight={500} color='text.primary'>{row.name}</Typography> },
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
        onClose={() => setFormOpen(false)}
        onSave={() => save.mutate()}
        saveDisabled={!form.name.trim()}
        saving={save.isPending}
        error={save.error}
      >
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth required label='Name' value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Phone' value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></Grid>
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Email' value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></Grid>
        {!editItem ? <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Password' type='password' value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} /></Grid> : null}
        <Grid size={{ xs: 12, sm: 6 }}><CustomTextField fullWidth label='Licence number' value={form.licenceNumber} onChange={e => setForm({ ...form, licenceNumber: e.target.value })} /></Grid>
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
            <DetailItem label='Name' value={detail.data.data.name} />
            <DetailItem label='Employee' value={detail.data.data.code} />
            <DetailItem label='Phone' value={detail.data.data.phone} />
            <DetailItem label='Email' value={detail.data.data.email} />
            <DetailItem label='Licence' value={detail.data.data.licenceNumber} />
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
  const [viewItem, setViewItem] = useState(null)
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [notice, setNotice] = useState('')
  const expenses = useQuery({ queryKey: ['expenses'], queryFn: () => api.get('/expenses') })
  const client = useQueryClient()

  const create = useMutation({
    mutationFn: async () => {
      const category = await api.post('/expense-categories', { name: form.name, ledgerCode: form.ledgerCode })

      
return api.post('/expenses', { categoryId: category.data.id, amountMinor: Number(form.amountMinor), description: form.description })
    },
    onSuccess: () => {
      setNotice('Expense submitted.')
      setFormOpen(false)
      client.invalidateQueries({ queryKey: ['expenses'] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['number', 'description', 'status']), [])
  const table = useClientTable(expenses.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Expenses'
        action={readOnly ? null : <AddButton label='Add Expense' onClick={() => { create.reset(); setFormOpen(true) }} />}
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
      </FormDialog>
      <DetailsDialog open={Boolean(viewItem)} title='Expense Details' onClose={() => setViewItem(null)}>
        {viewItem ? (
          <>
            <DetailItem label='Number' value={viewItem.number} />
            <DetailItem label='Status' value={<StatusChip label={viewItem.status} color={statusColor(viewItem.status)} />} />
            <DetailItem label='Amount' value={money(viewItem.amountMinor)} />
            <DetailItem label='Date' value={viewItem.date} />
            <DetailItem label='Description' value={viewItem.description} size={{ xs: 12 }} />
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

export function PresenceView() {
  return <SimpleList title='Live drivers' path='/presence' empty='No drivers to show. A driver with no recent heartbeat is off duty, not live.' columns={[
    { key: 'name', label: 'Driver' },
    { key: 'status', label: 'Presence' },
    { key: 'live', label: 'Live', render: row => row.live ? 'Yes' : 'No' },
    { key: 'map', label: 'Location', render: row => row.location ? <a href={`https://www.openstreetmap.org/?mlat=${row.location.lat}&mlon=${row.location.lng}`}>Open map</a> : 'No fix' }
  ]} />
}

export function FleetView() {
  const readOnly = useSupportReadOnly()
  const client = useQueryClient()
  const vehicles = useQuery({ queryKey: ['/fleet/vehicles'], queryFn: () => api.get('/fleet/vehicles') })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewId, setViewId] = useState(null)
  const [form, setForm] = useState({ name: '', registration: '', make: '', model: '' })
  const [incident, setIncident] = useState({ description: '', severity: 'low' })
  const [notice, setNotice] = useState('')
  const detail = useQuery({ queryKey: ['fleet-vehicle', viewId], queryFn: () => api.get(`/fleet/vehicles/${viewId}`), enabled: Boolean(viewId) })
  const incidents = useQuery({ queryKey: ['fleet-incidents', viewId], queryFn: () => api.get(`/fleet/vehicles/${viewId}/incidents`), enabled: Boolean(viewId) })

  const save = useMutation({
    mutationFn: () => editItem
      ? api.patch(`/fleet/vehicles/${editItem.id}`, { name: form.name.trim(), registration: form.registration.trim(), make: form.make.trim(), model: form.model.trim() })
      : api.post('/fleet/vehicles', { name: form.name.trim(), registration: form.registration.trim(), make: form.make.trim() || undefined, model: form.model.trim() || undefined }, { idempotencyKey: true }),
    onSuccess: () => {
      setNotice(editItem ? 'Vehicle updated.' : 'Vehicle added.')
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
            { key: 'registration', label: 'Registration', render: row => <Typography fontWeight={500} color='text.primary'>{row.registration}</Typography> },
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
  const client = useQueryClient()
  const assets = useQuery({ queryKey: ['/assets'], queryFn: () => api.get('/assets') })
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [viewId, setViewId] = useState(null)
  const [form, setForm] = useState({ categoryName: 'Tools', tag: '', name: '' })
  const [notice, setNotice] = useState('')
  const detail = useQuery({ queryKey: ['asset', viewId], queryFn: () => api.get(`/assets/${viewId}`), enabled: Boolean(viewId) })

  const save = useMutation({
    mutationFn: () => editItem
      ? api.patch(`/assets/${editItem.id}`, { tag: form.tag.trim(), name: form.name.trim() })
      : api.post('/assets', { categoryName: form.categoryName.trim() || 'Tools', tag: form.tag.trim(), name: form.name.trim() }, { idempotencyKey: true }),
    onSuccess: () => {
      setNotice(editItem ? 'Asset updated.' : 'Asset added.')
      setFormOpen(false)
      client.invalidateQueries({ queryKey: ['/assets'] })
      if (viewId) client.invalidateQueries({ queryKey: ['asset', viewId] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['tag', 'name', 'status']), [])
  const table = useClientTable(assets.data?.data, search, matcher)

  const openForm = item => {
    setEditItem(item || null)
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
            { key: 'tag', label: 'Tag', render: row => <Typography fontWeight={500} color='text.primary'>{row.tag}</Typography> },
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
      </FormDialog>
      <DetailsDialog open={Boolean(viewId)} title='Asset Details' onClose={() => setViewId(null)} loading={detail.isLoading} error={detail.error} onEdit={!readOnly && detail.data?.data ? () => { const item = detail.data.data;

 setViewId(null); openForm(item) } : undefined}>
        {detail.data?.data ? (
          <>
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
              <MenuItem key={driver.id} value={driver.id}>{driver.name} ({driver.code})</MenuItem>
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
