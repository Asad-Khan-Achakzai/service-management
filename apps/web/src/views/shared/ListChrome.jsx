'use client'

import { useEffect, useMemo, useState } from 'react'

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
import Grid from '@mui/material/Grid'
import IconButton from '@mui/material/IconButton'
import TablePagination from '@mui/material/TablePagination'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import tableStyles from '@core/styles/table.module.css'
import { ErrorAlert } from '@views/access/AccessChrome'

export function money(minor, currency = '') {
  if (minor == null || minor === '') return '—'
  const value = (Number(minor) / 100).toFixed(2)

  
return currency ? `${currency} ${value}` : value
}

export function dash(value) {
  if (value == null || value === '') return '—'
  
return value
}

export function useDebouncedValue(value, delay = 300) {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)

    
return () => clearTimeout(timer)
  }, [value, delay])
  
return debounced
}

export function textMatch(row, query, keys) {
  const q = query.trim().toLowerCase()

  if (!q) return true
  
return keys.some(key => String(typeof key === 'function' ? key(row) : row?.[key] ?? '').toLowerCase().includes(q))
}

export function useClientTable(rows, search, matcher) {
  const [page, setPage] = useState(0)
  const [rowsPerPage, setRowsPerPage] = useState(10)

  const filtered = useMemo(() => {
    const list = rows || []

    if (!search?.trim()) return list
    
return list.filter(row => matcher(row, search))
  }, [rows, search, matcher])

  useEffect(() => {
    setPage(0)
  }, [search, rowsPerPage])

  const pageRows = useMemo(
    () => filtered.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage),
    [filtered, page, rowsPerPage]
  )

  return { page, setPage, rowsPerPage, setRowsPerPage, filtered, pageRows }
}

export function SearchField({ value, onChange, placeholder, className }) {
  const [editable, setEditable] = useState(false)

  const unlock = event => {
    event.currentTarget.readOnly = false
    setEditable(true)
  }

  return (
    <CustomTextField
      type='search'
      name='list-search'
      autoComplete='off'
      value={value}
      onChange={event => onChange(event.target.value)}
      placeholder={placeholder}
      className={className}
      slotProps={{
        htmlInput: {
          autoComplete: 'off',
          autoCorrect: 'off',
          spellCheck: false,
          readOnly: !editable,
          onFocus: unlock,
          onMouseDown: unlock
        }
      }}
    />
  )
}

export function AddButton({ label, onClick, disabled }) {
  return (
    <Button variant='contained' startIcon={<i className='tabler-plus' />} onClick={onClick} disabled={disabled}>
      {label}
    </Button>
  )
}

export function StatusChip({ label, color = 'secondary' }) {
  return <Chip size='small' variant='tonal' color={color} label={label} />
}

export function RowActions({ name, onView, onEdit, extra }) {
  return (
    <div className='flex items-center gap-0.5 flex-wrap'>
      {onView ? (
        <IconButton size='small' aria-label={`View ${name}`} onClick={onView}>
          <i className='tabler-eye text-textSecondary' />
        </IconButton>
      ) : null}
      {onEdit ? (
        <IconButton size='small' aria-label={`Edit ${name}`} onClick={onEdit}>
          <i className='tabler-edit text-textSecondary' />
        </IconButton>
      ) : null}
      {extra}
    </div>
  )
}

export function DetailItem({ label, value, size = { xs: 12, sm: 6 } }) {
  return (
    <Grid size={size}>
      <Typography variant='body2' color='text.secondary'>{label}</Typography>
      {typeof value === 'string' || typeof value === 'number' || value == null ? (
        <Typography fontWeight={500}>{dash(value)}</Typography>
      ) : (
        value
      )}
    </Grid>
  )
}

export function DataTable({ columns, rows, loading, empty, rowKey }) {
  return (
    <div className='overflow-x-auto'>
      <table className={tableStyles.table}>
        <thead>
          <tr>
            {columns.map(column => (
              <th key={column.key}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={columns.length} className='text-center p-6'>
                <CircularProgress size={32} />
              </td>
            </tr>
          ) : !rows?.length ? (
            <tr>
              <td colSpan={columns.length} className='text-center p-6'>{empty}</td>
            </tr>
          ) : (
            rows.map(row => (
              <tr key={rowKey ? rowKey(row) : row.id || row.driverId || row.code || row._id}>
                {columns.map(column => (
                  <td key={column.key}>{column.render ? column.render(row) : dash(row[column.key])}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

export function ListCard({
  title,
  action,
  search,
  onSearch,
  searchPlaceholder,
  notice,
  onNotice,
  error,
  extra,
  children,
  count,
  page,
  rowsPerPage,
  onPageChange,
  onRowsPerPageChange
}) {
  return (
    <Card>
      <CardHeader title={title} action={action} />
      {onSearch ? (
        <div className='flex flex-wrap items-center justify-between gap-4 pli-6 pbe-4'>
          <SearchField
            value={search}
            onChange={onSearch}
            placeholder={searchPlaceholder}
            className='is-full sm:is-auto sm:min-is-[280px]'
          />
          {extra}
        </div>
      ) : extra ? (
        <div className='flex flex-wrap items-center justify-between gap-4 pli-6 pbe-4'>{extra}</div>
      ) : null}
      {error ? <div className='pli-6'><ErrorAlert error={error} /></div> : null}
      {notice ? (
        <Alert severity='success' className='mli-6 mbe-4' onClose={onNotice}>
          {notice}
        </Alert>
      ) : null}
      {children}
      {count != null ? (
        <TablePagination
          component='div'
          count={count}
          page={page}
          onPageChange={(_event, next) => onPageChange(next)}
          rowsPerPage={rowsPerPage}
          onRowsPerPageChange={event => onRowsPerPageChange(Number(event.target.value))}
          rowsPerPageOptions={[10, 25, 50]}
        />
      ) : null}
    </Card>
  )
}

export function FormDialog({ open, title, onClose, onSave, saveLabel = 'Save', saving, saveDisabled, error, children, maxWidth = 'md' }) {
  return (
    <Dialog open={open} onClose={onClose} maxWidth={maxWidth} fullWidth scroll='paper'>
      <form
        autoComplete='off'
        onSubmit={event => {
          event.preventDefault()
          if (!saveDisabled && !saving) onSave?.()
        }}
      >
        <DialogTitle>{title}</DialogTitle>
        <DialogContent>
          <Grid container spacing={4} className='pbs-4'>
            {children}
            {error ? (
              <Grid size={{ xs: 12 }}>
                <ErrorAlert error={error} />
              </Grid>
            ) : null}
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button type='button' onClick={onClose}>Cancel</Button>
          {onSave ? (
            <Button
              type='submit'
              variant='contained'
              disabled={saveDisabled || saving}
              startIcon={saving ? <CircularProgress size={18} color='inherit' /> : undefined}
            >
              {saving ? 'Saving...' : saveLabel}
            </Button>
          ) : null}
        </DialogActions>
      </form>
    </Dialog>
  )
}

export function DetailsDialog({ open, title, onClose, loading, error, onEdit, children, extraActions, maxWidth = 'sm' }) {
  return (
    <Dialog open={open} onClose={onClose} maxWidth={maxWidth} fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        {loading ? (
          <div className='flex justify-center p-6'><CircularProgress size={28} /></div>
        ) : error ? (
          <ErrorAlert error={error} />
        ) : (
          <Grid container spacing={3} className='pbs-4'>{children}</Grid>
        )}
      </DialogContent>
      <DialogActions>
        {extraActions}
        <Button onClick={onClose}>Close</Button>
        {onEdit ? <Button variant='contained' onClick={onEdit}>Edit</Button> : null}
      </DialogActions>
    </Dialog>
  )
}
