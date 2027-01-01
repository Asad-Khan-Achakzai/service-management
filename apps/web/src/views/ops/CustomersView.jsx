'use client'

import { useEffect, useMemo, useState } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardHeader from '@mui/material/CardHeader'
import Chip from '@mui/material/Chip'
import CircularProgress from '@mui/material/CircularProgress'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import FormControlLabel from '@mui/material/FormControlLabel'
import Grid from '@mui/material/Grid'
import IconButton from '@mui/material/IconButton'
import Switch from '@mui/material/Switch'
import TablePagination from '@mui/material/TablePagination'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import tableStyles from '@core/styles/table.module.css'
import { api } from '@/libs/apiClient'
import { useSupportReadOnly } from '@/contexts/SessionContext'
import { ErrorAlert } from '@views/access/AccessChrome'
import { SearchField } from '@views/shared/ListChrome'

const emptyForm = {
  name: '',
  phone: '',
  email: '',
  address: '',
  notes: '',
  isCreditCustomer: false,
  creditLimit: ''
}

function phoneOf(row) {
  return row?.phones?.[0]?.raw || '—'
}

function money(minor) {
  if (minor == null) return '—'
  
return (Number(minor) / 100).toFixed(2)
}

function toMinor(value) {
  if (value === '' || value == null) return null
  const amount = Number(value)

  if (!Number.isFinite(amount) || amount < 0) return null
  
return Math.round(amount * 100)
}

export default function CustomersView() {
  const readOnly = useSupportReadOnly()
  const client = useQueryClient()
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [rowsPerPage, setRowsPerPage] = useState(10)
  const [formOpen, setFormOpen] = useState(false)
  const [editItem, setEditItem] = useState(null)
  const [form, setForm] = useState(emptyForm)
  const [viewId, setViewId] = useState(null)
  const [vehicle, setVehicle] = useState({ plate: '', make: '', model: '' })
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(0)
    }, 300)

    
return () => clearTimeout(timer)
  }, [searchInput])

  const customers = useQuery({
    queryKey: ['customers', search],
    queryFn: () => api.get(search ? `/customers?q=${encodeURIComponent(search)}` : '/customers')
  })

  const detail = useQuery({
    queryKey: ['customer', viewId],
    queryFn: () => api.get(`/customers/${viewId}`),
    enabled: Boolean(viewId)
  })

  const rows = customers.data?.data || []
  const pageRows = useMemo(() => rows.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage), [rows, page, rowsPerPage])

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name.trim(),
        phone: form.phone.trim() || undefined,
        email: form.email.trim() || undefined,
        address: form.address.trim() || undefined,
        notes: form.notes.trim() || undefined,
        isCreditCustomer: form.isCreditCustomer,
        creditLimitMinor: form.isCreditCustomer ? toMinor(form.creditLimit) ?? undefined : undefined
      }

      if (editItem) {
        return api.patch(`/customers/${editItem.id}`, {
          ...body,
          phone: form.phone.trim(),
          email: form.email.trim(),
          address: form.address.trim(),
          notes: form.notes.trim(),
          creditLimitMinor: form.isCreditCustomer ? toMinor(form.creditLimit) : null
        })
      }

      
return api.post('/customers', body)
    },
    onSuccess: result => {
      setNotice(result.data?.phoneWarning || (editItem ? 'Customer updated.' : 'Customer created.'))
      setFormOpen(false)
      client.invalidateQueries({ queryKey: ['customers'] })
      if (viewId) client.invalidateQueries({ queryKey: ['customer', viewId] })
    }
  })

  const addVehicle = useMutation({
    mutationFn: () => api.post(`/customers/${viewId}/vehicles`, {
      plate: vehicle.plate.trim(),
      make: vehicle.make.trim() || undefined,
      model: vehicle.model.trim() || undefined
    }),
    onSuccess: () => {
      setVehicle({ plate: '', make: '', model: '' })
      client.invalidateQueries({ queryKey: ['customer', viewId] })
    }
  })

  const openForm = item => {
    setEditItem(item || null)
    setForm(item ? {
      name: item.name || '',
      phone: item.phones?.[0]?.raw || '',
      email: item.email || '',
      address: item.address || '',
      notes: item.notes || '',
      isCreditCustomer: Boolean(item.isCreditCustomer),
      creditLimit: item.creditLimitMinor == null ? '' : String(item.creditLimitMinor / 100)
    } : emptyForm)
    save.reset()
    setFormOpen(true)
  }

  const formValid = form.name.trim() !== '' && (!form.email.trim() || form.email.includes('@'))

  return (
    <Card>
      <CardHeader
        title='Customers'
        action={
          readOnly ? null : (
            <Button variant='contained' startIcon={<i className='tabler-plus' />} onClick={() => openForm()}>
              Add Customer
            </Button>
          )
        }
      />
      <div className='flex flex-wrap items-center justify-between gap-4 pli-6 pbe-4'>
        <SearchField
          value={searchInput}
          onChange={setSearchInput}
          placeholder='Search customers (name, phone, …)'
          className='is-full sm:is-auto sm:min-is-[280px]'
        />
      </div>
      <ErrorAlert error={customers.error} />
      {notice ? <Alert severity='success' className='mli-6 mbe-4' onClose={() => setNotice('')}>{notice}</Alert> : null}
      <div className='overflow-x-auto'>
        <table className={tableStyles.table}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Phone</th>
              <th>Email</th>
              <th>Account</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {customers.isLoading ? (
              <tr><td colSpan={5} className='text-center p-6'><CircularProgress size={32} /></td></tr>
            ) : pageRows.length === 0 ? (
              <tr><td colSpan={5} className='text-center p-6'>No customers</td></tr>
            ) : pageRows.map(row => (
              <tr key={row.id}>
                <td><Typography fontWeight={500} color='text.primary'>{row.name}</Typography></td>
                <td>{phoneOf(row)}</td>
                <td>{row.email || '—'}</td>
                <td>
                  <Chip
                    size='small'
                    variant='tonal'
                    color={row.isCreditCustomer ? 'warning' : 'success'}
                    label={row.isCreditCustomer ? 'Credit' : 'Cash'}
                  />
                </td>
                <td>
                  <div className='flex items-center gap-0.5'>
                    <IconButton size='small' aria-label={`View ${row.name}`} onClick={() => { setViewId(row.id); setVehicle({ plate: '', make: '', model: '' }); addVehicle.reset() }}>
                      <i className='tabler-eye text-textSecondary' />
                    </IconButton>
                    {readOnly ? null : (
                      <IconButton size='small' aria-label={`Edit ${row.name}`} onClick={() => openForm(row)}>
                        <i className='tabler-edit text-textSecondary' />
                      </IconButton>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <TablePagination
        component='div'
        count={rows.length}
        page={page}
        onPageChange={(_event, next) => setPage(next)}
        rowsPerPage={rowsPerPage}
        onRowsPerPageChange={event => { setRowsPerPage(Number(event.target.value)); setPage(0) }}
        rowsPerPageOptions={[10, 25, 50]}
      />

      <Dialog open={formOpen} onClose={() => setFormOpen(false)} maxWidth='md' fullWidth scroll='paper'>
        <DialogTitle>{editItem ? 'Edit Customer' : 'Add Customer'}</DialogTitle>
        <DialogContent>
          <Grid container spacing={4} className='pbs-4'>
            <Grid size={{ xs: 12, sm: 6 }}>
              <CustomTextField required fullWidth label='Name' value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <CustomTextField fullWidth label='Phone' value={form.phone} onChange={event => setForm(current => ({ ...current, phone: event.target.value }))} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <CustomTextField fullWidth label='Email' value={form.email} onChange={event => setForm(current => ({ ...current, email: event.target.value }))} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <CustomTextField fullWidth label='Address' value={form.address} onChange={event => setForm(current => ({ ...current, address: event.target.value }))} />
            </Grid>
            <Grid size={{ xs: 12 }}>
              <CustomTextField fullWidth multiline minRows={2} label='Notes' value={form.notes} onChange={event => setForm(current => ({ ...current, notes: event.target.value }))} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <FormControlLabel
                control={<Switch checked={form.isCreditCustomer} onChange={event => setForm(current => ({ ...current, isCreditCustomer: event.target.checked }))} />}
                label='Credit customer'
              />
            </Grid>
            {form.isCreditCustomer ? (
              <Grid size={{ xs: 12, sm: 6 }}>
                <CustomTextField fullWidth label='Credit limit (AED)' value={form.creditLimit} onChange={event => setForm(current => ({ ...current, creditLimit: event.target.value }))} />
              </Grid>
            ) : null}
            <Grid size={{ xs: 12 }}>
              <ErrorAlert error={save.error} />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setFormOpen(false)}>Cancel</Button>
          <Button variant='contained' disabled={!formValid || save.isPending} onClick={() => save.mutate()} startIcon={save.isPending ? <CircularProgress size={18} color='inherit' /> : undefined}>
            {save.isPending ? 'Saving...' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(viewId)} onClose={() => setViewId(null)} maxWidth='sm' fullWidth>
        <DialogTitle>Customer Details</DialogTitle>
        <DialogContent>
          {detail.isLoading ? (
            <div className='flex justify-center p-6'><CircularProgress size={28} /></div>
          ) : detail.error ? (
            <ErrorAlert error={detail.error} />
          ) : detail.data?.data ? (
            <Grid container spacing={3} className='pbs-4'>
              <Grid size={{ xs: 6 }}><Typography variant='body2' color='text.secondary'>Name</Typography><Typography fontWeight={500}>{detail.data.data.name}</Typography></Grid>
              <Grid size={{ xs: 6 }}><Typography variant='body2' color='text.secondary'>Phone</Typography><Typography>{phoneOf(detail.data.data)}</Typography></Grid>
              <Grid size={{ xs: 6 }}><Typography variant='body2' color='text.secondary'>Email</Typography><Typography>{detail.data.data.email || '—'}</Typography></Grid>
              <Grid size={{ xs: 6 }}>
                <Typography variant='body2' color='text.secondary'>Account</Typography>
                <Chip size='small' variant='tonal' color={detail.data.data.isCreditCustomer ? 'warning' : 'success'} label={detail.data.data.isCreditCustomer ? 'Credit' : 'Cash'} />
              </Grid>
              <Grid size={{ xs: 12 }}><Typography variant='body2' color='text.secondary'>Address</Typography><Typography>{detail.data.data.address || '—'}</Typography></Grid>
              <Grid size={{ xs: 6 }}><Typography variant='body2' color='text.secondary'>Credit limit</Typography><Typography>{detail.data.data.isCreditCustomer ? `AED ${money(detail.data.data.creditLimitMinor)}` : '—'}</Typography></Grid>
              <Grid size={{ xs: 12 }}><Typography variant='body2' color='text.secondary'>Notes</Typography><Typography>{detail.data.data.notes || '—'}</Typography></Grid>
              <Grid size={{ xs: 12 }}>
                <Typography variant='body2' color='text.secondary' className='mbe-2'>Vehicles</Typography>
                {detail.data.data.vehicles?.length ? (
                  <div className='flex flex-wrap gap-1 mbe-3'>
                    {detail.data.data.vehicles.map(item => (
                      <Chip key={item.id} size='small' variant='outlined' label={[item.plate, item.make, item.model].filter(Boolean).join(' · ')} />
                    ))}
                  </div>
                ) : (
                  <Typography className='mbe-3'>No vehicles on file.</Typography>
                )}
                {readOnly ? null : (
                  <Grid container spacing={3}>
                    <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth label='Registration' value={vehicle.plate} onChange={event => setVehicle(current => ({ ...current, plate: event.target.value }))} /></Grid>
                    <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth label='Make' value={vehicle.make} onChange={event => setVehicle(current => ({ ...current, make: event.target.value }))} /></Grid>
                    <Grid size={{ xs: 12, sm: 4 }}><CustomTextField fullWidth label='Model' value={vehicle.model} onChange={event => setVehicle(current => ({ ...current, model: event.target.value }))} /></Grid>
                    <Grid size={{ xs: 12 }}>
                      <Button variant='outlined' disabled={!vehicle.plate.trim() || addVehicle.isPending} onClick={() => addVehicle.mutate()}>Add vehicle</Button>
                      <ErrorAlert error={addVehicle.error} />
                    </Grid>
                  </Grid>
                )}
              </Grid>
            </Grid>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setViewId(null)}>Close</Button>
          {!readOnly && detail.data?.data ? <Button variant='contained' onClick={() => { setViewId(null); openForm(detail.data.data) }}>Edit</Button> : null}
        </DialogActions>
      </Dialog>
    </Card>
  )
}
