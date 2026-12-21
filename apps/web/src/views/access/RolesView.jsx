'use client'

import { useCallback, useState } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import Grid from '@mui/material/Grid'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import { useSession } from '@/contexts/SessionContext'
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

export default function RolesView() {
  const session = useSession()
  const queryClient = useQueryClient()
  const permissions = new Set(session?.permissions || [])
  const held = new Set(session?.permissions || [])
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [viewItem, setViewItem] = useState(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState({ name: '', rank: '10' })
  const [editing, setEditing] = useState(null)
  const [delegation, setDelegation] = useState(null)
  const [keys, setKeys] = useState([])
  const [rank, setRank] = useState(10)
  const [assignable, setAssignable] = useState([])
  const [notice, setNotice] = useState('')
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get('/roles') })

  const registry = useQuery({
    queryKey: ['permissions'],
    queryFn: () => api.get('/permissions'),
    enabled: permissions.has('roles.view') || permissions.has('roles.manage')
  })

  const create = useMutation({
    mutationFn: () => api.post('/roles', { name: createForm.name.trim(), permissionKeys: [], rank: Number(createForm.rank) || undefined }),
    onSuccess: () => {
      setNotice('Role created.')
      setCreateOpen(false)
      queryClient.invalidateQueries({ queryKey: ['roles'] })
    }
  })

  const save = useMutation({
    mutationFn: () => api.patch(`/roles/${editing.id}`, { permissionKeys: keys }),
    onSuccess: () => {
      setEditing(null)
      setNotice('Permissions saved.')
      queryClient.invalidateQueries({ queryKey: ['roles'] })
    }
  })

  const saveDelegation = useMutation({
    mutationFn: () => api.patch(`/roles/${delegation.id}/delegation`, { rank: Number(rank), assignableRoleIds: assignable }),
    onSuccess: () => {
      setDelegation(null)
      setNotice('Delegation saved.')
      queryClient.invalidateQueries({ queryKey: ['roles'] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['name', row => String(row.rank)]), [])
  const table = useClientTable(roles.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Roles'
        action={permissions.has('roles.manage') ? <AddButton label='Add Role' onClick={() => { create.reset(); setCreateForm({ name: '', rank: '10' }); setCreateOpen(true) }} /> : null}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search roles'
        notice={notice}
        onNotice={() => setNotice('')}
        error={roles.error}
        extra={<Typography color='text.secondary'>The API refuses platform keys, owner-only keys and any key you do not hold.</Typography>}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={roles.isLoading}
          empty='No roles'
          rows={table.pageRows}
          columns={[
            { key: 'name', label: 'Name', render: row => <Typography fontWeight={500} color='text.primary'>{row.name}</Typography> },
            { key: 'rank', label: 'Rank', render: row => <StatusChip label={`Rank ${row.rank}`} /> },
            { key: 'permissionKeys', label: 'Permissions', render: row => `${row.permissionKeys.length}` },
            { key: 'owner', label: 'Type', render: row => row.isRetired ? 'Retired' : row.isOwnerRole ? 'Company Admin' : row.isSystemTemplate ? row.name : 'Custom permission set' },
            {
              key: 'actions',
              label: 'Actions',
              render: row => (
                <RowActions
                  name={row.name}
                  onView={() => setViewItem(row)}
                  extra={
                    <>
                      {permissions.has('roles.manage') && !row.isOwnerRole && !row.isRetired ? (
                        <Button size='small' onClick={() => { setEditing(row); setKeys(row.permissionKeys) }}>Permissions</Button>
                      ) : null}
                      {permissions.has('roles.delegation.manage') && !row.isRetired ? (
                        <Button size='small' onClick={() => { setDelegation(row); setRank(row.rank); setAssignable(row.assignableRoleIds) }}>Delegation</Button>
                      ) : null}
                    </>
                  }
                />
              )
            }
          ]}
        />
      </ListCard>

      <FormDialog
        open={createOpen}
        title='Add Role'
        onClose={() => setCreateOpen(false)}
        onSave={() => create.mutate()}
        saveDisabled={!createForm.name.trim()}
        saving={create.isPending}
        error={create.error}
        maxWidth='sm'
      >
        <Grid size={{ xs: 12 }}><CustomTextField fullWidth required label='Name' value={createForm.name} onChange={event => setCreateForm({ ...createForm, name: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField fullWidth label='Rank' type='number' value={createForm.rank} onChange={event => setCreateForm({ ...createForm, rank: event.target.value })} /></Grid>
      </FormDialog>

      <DetailsDialog open={Boolean(viewItem)} title='Role Details' onClose={() => setViewItem(null)} maxWidth='sm'>
        {viewItem ? (
          <>
            <DetailItem label='Name' value={viewItem.name} />
            <DetailItem label='Rank' value={viewItem.rank} />
            <DetailItem label='Permissions' value={viewItem.permissionKeys.length} />
            <Grid size={{ xs: 12 }}>
              <Typography variant='body2' color='text.secondary'>Keys</Typography>
              <Typography>{viewItem.permissionKeys.join(', ') || '—'}</Typography>
            </Grid>
          </>
        ) : null}
      </DetailsDialog>

      <FormDialog open={Boolean(editing)} title={`Edit ${editing?.name || 'role'}`} onClose={() => setEditing(null)} onSave={() => save.mutate()} saving={save.isPending} error={save.error} maxWidth='sm'>
        <Grid size={{ xs: 12 }}>
          {(registry.data?.data || [])
            .filter(item => item.class !== 'platform' && (item.class !== 'owner_only' || held.has(item.key)))
            .filter(item => held.has(item.key))
            .map(item => (
              <FormControlLabel
                key={item.key}
                control={<Checkbox checked={keys.includes(item.key)} onChange={event => setKeys(current => (event.target.checked ? [...current, item.key] : current.filter(key => key !== item.key)))} />}
                label={`${item.key}${item.sensitive ? ' · sensitive' : ''}`}
              />
            ))}
        </Grid>
      </FormDialog>

      <FormDialog open={Boolean(delegation)} title={`Delegation for ${delegation?.name || 'role'}`} onClose={() => setDelegation(null)} onSave={() => saveDelegation.mutate()} saving={saveDelegation.isPending} error={saveDelegation.error} maxWidth='sm'>
        <Grid size={{ xs: 12 }}><CustomTextField label='Rank' type='number' value={rank} onChange={event => setRank(event.target.value)} /></Grid>
        <Grid size={{ xs: 12 }}>
          {(roles.data?.data || []).filter(role => !role.isOwnerRole && !role.isRetired).map(role => (
            <FormControlLabel
              key={role.id}
              control={<Checkbox checked={assignable.includes(role.id)} onChange={event => setAssignable(current => (event.target.checked ? [...current, role.id] : current.filter(id => id !== role.id)))} />}
              label={role.name}
            />
          ))}
        </Grid>
      </FormDialog>
    </>
  )
}
