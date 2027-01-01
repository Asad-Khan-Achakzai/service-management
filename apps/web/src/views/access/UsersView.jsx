'use client'

import { useCallback, useState } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Grid from '@mui/material/Grid'
import MenuItem from '@mui/material/MenuItem'
import Typography from '@mui/material/Typography'

import PasswordField from '@components/PasswordField'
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
import { EmployeeAvatar, EmployeePhotoEditor } from '@views/shared/EmployeeAvatar'
import { applyPendingPhoto, PendingPhotoField } from '@views/shared/PendingMedia'

function statusColor(status) {
  if (status === 'active') return 'success'
  if (status === 'suspended' || status === 'deactivated') return 'error'
  
return 'warning'
}

export default function UsersView() {
  const session = useSession()
  const queryClient = useQueryClient()
  const permissions = new Set(session?.permissions || [])
  const canInvite = permissions.has('users.invite') || permissions.has('managers.create')
  const canManage = permissions.has('users.manage')
  const canAssign = permissions.has('users.assign_role')
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [invite, setInvite] = useState({ name: '', email: '', roleId: '' })
  const [editItem, setEditItem] = useState(null)
  const [editForm, setEditForm] = useState({ name: '', email: '', phone: '', currentPassword: '' })
  const [photo, setPhoto] = useState({ file: null, remove: false })
  const [viewId, setViewId] = useState(null)
  const [roleId, setRoleId] = useState('')
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState('')

  const users = useQuery({
    queryKey: ['users', search],
    queryFn: () => api.get(`/users?limit=100${search ? `&q=${encodeURIComponent(search)}` : ''}`)
  })

  const roles = useQuery({ queryKey: ['assignable-roles'], queryFn: () => api.get('/roles/assignable') })
  const allRoles = useQuery({ queryKey: ['roles'], queryFn: () => api.get('/roles'), enabled: permissions.has('roles.view') })
  const detail = useQuery({ queryKey: ['user', viewId], queryFn: () => api.get(`/users/${viewId}`), enabled: Boolean(viewId) })
  const roleName = id => (allRoles.data?.data || roles.data?.data || []).find(role => role.id === id)?.name || '—'

  const inviteUser = useMutation({
    mutationFn: () => api.post('/invitations', invite),
    onSuccess: result => {
      setMessage(result.data.approval ? 'Submitted for owner approval.' : 'Invitation sent.')
      if (result.data.devToken) setMessage(current => `${current} Dev token: ${result.data.devToken}`)
      setInviteOpen(false)
      queryClient.invalidateQueries({ queryKey: ['users'] })
    }
  })

  const save = useMutation({
    mutationFn: async () => {
      await api.patch(`/users/${editItem.id}`, {
        name: editForm.name.trim(),
        phone: editForm.phone.trim() || null
      })

      if (editItem.employeeId && (photo.file || photo.remove)) {
        await applyPendingPhoto({
          file: photo.file,
          remove: photo.remove,
          existingId: editItem.photoAttachmentId || null,
          category: 'profile',
          savePath: `/employees/${editItem.employeeId}/photo`,
          deletePath: `/employees/${editItem.employeeId}/photo`,
          square: true
        })
      }

      const nextEmail = editForm.email.trim()

      if (nextEmail && nextEmail.toLowerCase() !== (editItem.email || '').toLowerCase()) {
        return api.post('/auth/email-change', {
          email: nextEmail,
          currentPassword: editForm.currentPassword,
          userId: editItem.id
        })
      }

      return null
    },
    onSuccess: result => {
      setMessage(result?.data?.devToken
        ? `User updated. Development email-change token: ${result.data.devToken}`
        : result?.data?.pendingEmail
          ? `Verification sent to ${result.data.pendingEmail}. The current email stays active until it is confirmed.`
          : 'User updated.')
      setEditItem(null)
      queryClient.invalidateQueries({ queryKey: ['users'] })
      if (viewId) queryClient.invalidateQueries({ queryKey: ['user', viewId] })
    }
  })

  const cancelEmail = useMutation({
    mutationFn: id => api.post('/auth/email-change/cancel', { userId: id }),
    onSuccess: () => {
      setMessage('Pending email change cancelled.')
      queryClient.invalidateQueries({ queryKey: ['users'] })
      if (viewId) queryClient.invalidateQueries({ queryKey: ['user', viewId] })
    }
  })

  const setStatus = useMutation({
    mutationFn: ({ id, status }) => api.post(`/users/${id}/status`, { status }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      if (viewId) queryClient.invalidateQueries({ queryKey: ['user', viewId] })
    }
  })

  const assignRole = useMutation({
    mutationFn: () => api.post(`/users/${viewId}/role`, { roleId }),
    onSuccess: () => {
      setMessage('Role updated.')
      queryClient.invalidateQueries({ queryKey: ['users'] })
      queryClient.invalidateQueries({ queryKey: ['user', viewId] })
    }
  })

  const resetPassword = useMutation({
    mutationFn: () => api.post(`/users/${viewId}/password`, { password }),
    onSuccess: () => {
      setPassword('')
      setMessage('Password updated.')
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['name', 'email', 'phone', 'status']), [])
  const table = useClientTable(users.data?.data, '', matcher)

  const openEdit = item => {
    setEditItem(item)
    setPhoto({ file: null, remove: false })
    setEditForm({ name: item.name || '', email: item.email || '', phone: item.phone || '', currentPassword: '' })
    save.reset()
  }

  return (
    <>
      <ListCard
        title='Users'
        action={canInvite ? <AddButton label='Invite User' onClick={() => { inviteUser.reset(); setInvite({ name: '', email: '', roleId: '' }); setInviteOpen(true) }} /> : null}
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search users (name, phone, …)'
        notice={message}
        onNotice={() => setMessage('')}
        error={users.error || setStatus.error}
        extra={<Typography color='text.secondary'>Invitations follow the assignable-role list, rank rule and company manager-creation setting.</Typography>}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={users.isLoading}
          empty='No users'
          rows={table.pageRows}
          columns={[
            { key: 'name', label: 'Name', render: row => <span className='flex items-center gap-2'><EmployeeAvatar name={row.name} photoAttachmentId={row.photoAttachmentId} /><Typography fontWeight={500} color='text.primary'>{row.name}</Typography></span> },
            { key: 'email', label: 'Email', render: row => row.pendingEmail ? `${row.email || '—'} → ${row.pendingEmail}` : (row.email || '—') },
            { key: 'role', label: 'Role', render: row => roleName(row.roleId) },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            {
              key: 'actions',
              label: 'Actions',
              render: row => (
                <RowActions
                  name={row.name}
                  onView={() => { setViewId(row.id); setRoleId(row.roleId || ''); setPassword('') }}
                  onEdit={canManage ? () => openEdit(row) : undefined}
                />
              )
            }
          ]}
        />
      </ListCard>

      <FormDialog
        open={inviteOpen}
        title='Invite a user'
        onClose={() => setInviteOpen(false)}
        onSave={() => inviteUser.mutate()}
        saveLabel='Send'
        saveDisabled={!invite.name || !invite.email || !invite.roleId}
        saving={inviteUser.isPending}
        error={inviteUser.error}
        maxWidth='sm'
      >
        <Grid size={{ xs: 12 }}><CustomTextField label='Name' fullWidth value={invite.name} onChange={event => setInvite({ ...invite, name: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Email' fullWidth value={invite.email} onChange={event => setInvite({ ...invite, email: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}>
          <CustomTextField select label='Role' fullWidth value={invite.roleId} onChange={event => setInvite({ ...invite, roleId: event.target.value })}>
            {(roles.data?.data || []).map(role => (
              <MenuItem key={role.id} value={role.id}>{role.name} (rank {role.rank})</MenuItem>
            ))}
          </CustomTextField>
        </Grid>
      </FormDialog>

      <FormDialog
        open={Boolean(editItem)}
        title='Edit User'
        onClose={() => setEditItem(null)}
        onSave={() => save.mutate()}
        saveDisabled={!editForm.name.trim() || (editForm.email.trim() && editForm.email.trim().toLowerCase() !== (editItem?.email || '').toLowerCase() && !editForm.currentPassword)}
        saving={save.isPending}
        error={save.error}
        maxWidth='sm'
      >
        <Grid size={{ xs: 12 }}><CustomTextField label='Name' fullWidth value={editForm.name} onChange={event => setEditForm({ ...editForm, name: event.target.value })} /></Grid>
        <Grid size={{ xs: 12 }}><CustomTextField label='Email' fullWidth value={editForm.email} onChange={event => setEditForm({ ...editForm, email: event.target.value })} /></Grid>
        {editForm.email.trim().toLowerCase() !== (editItem?.email || '').toLowerCase() ? (
          <Grid size={{ xs: 12 }}>
            <PasswordField
              label='Current password of this account'
              fullWidth
              value={editForm.currentPassword}
              onChange={event => setEditForm({ ...editForm, currentPassword: event.target.value })}
            />
          </Grid>
        ) : null}
        <Grid size={{ xs: 12 }}><CustomTextField label='Phone' fullWidth value={editForm.phone} onChange={event => setEditForm({ ...editForm, phone: event.target.value })} /></Grid>
        {editItem?.employeeId ? (
          <Grid size={{ xs: 12 }}>
            <PendingPhotoField
              label='Profile photo'
              name={editForm.name}
              existingId={editItem.photoAttachmentId}
              file={photo.file}
              removeExisting={photo.remove}
              onFile={file => setPhoto({ file, remove: false })}
              onClear={() => setPhoto({ file: null, remove: Boolean(editItem.photoAttachmentId) })}
              variant='avatar'
              disabled={save.isPending}
            />
          </Grid>
        ) : (
          <Grid size={{ xs: 12 }}>
            <Typography color='text.secondary'>Profile photos are stored on the linked employee record.</Typography>
          </Grid>
        )}
        <Grid size={{ xs: 12 }}>
          <Typography color='text.secondary'>Changing the email sends a verification message. The current address stays active until the new one is confirmed.</Typography>
        </Grid>
      </FormDialog>

      <DetailsDialog
        open={Boolean(viewId)}
        title='User Details'
        onClose={() => setViewId(null)}
        loading={detail.isLoading}
        error={detail.error || assignRole.error || resetPassword.error}
        onEdit={canManage && detail.data?.data ? () => { const item = detail.data.data;

 setViewId(null); openEdit(item) } : undefined}
      >
        {detail.data?.data ? (
          <>
            <Grid size={{ xs: 12 }}>
              {detail.data.data.employeeId ? (
                <EmployeePhotoEditor
                  employeeId={detail.data.data.employeeId}
                  name={detail.data.data.name}
                  photoAttachmentId={detail.data.data.photoAttachmentId}
                  canEdit={permissions.has('employees.manage') || session?.user?.id === detail.data.data.id}
                  onChanged={() => {
                    queryClient.invalidateQueries({ queryKey: ['users'] })
                    queryClient.invalidateQueries({ queryKey: ['user', viewId] })
                  }}
                />
              ) : (
                <EmployeeAvatar name={detail.data.data.name} photoAttachmentId={null} size={64} />
              )}
            </Grid>
            <DetailItem label='Name' value={detail.data.data.name} />
            <DetailItem label='Email' value={detail.data.data.email} />
            {detail.data.data.pendingEmail ? <DetailItem label='Pending email' value={detail.data.data.pendingEmail} /> : null}
            <DetailItem label='Phone' value={detail.data.data.phone} />
            <DetailItem label='Role' value={roleName(detail.data.data.roleId)} />
            <DetailItem label='Status' value={<StatusChip label={detail.data.data.status} color={statusColor(detail.data.data.status)} />} />
            {canManage ? (
              <Grid size={{ xs: 12 }} className='flex flex-wrap gap-2'>
                {detail.data.data.status === 'active' ? (
                  <Button color='warning' variant='tonal' onClick={() => setStatus.mutate({ id: detail.data.data.id, status: 'suspended' })}>Suspend</Button>
                ) : (
                  <Button variant='tonal' onClick={() => setStatus.mutate({ id: detail.data.data.id, status: 'active' })}>Activate</Button>
                )}
                {detail.data.data.pendingEmail ? (
                  <Button variant='tonal' onClick={() => cancelEmail.mutate(detail.data.data.id)}>Cancel email change</Button>
                ) : null}
              </Grid>
            ) : null}
            {canAssign ? (
              <>
                <Grid size={{ xs: 12, sm: 8 }}>
                  <CustomTextField select fullWidth label='Role' value={roleId} onChange={event => setRoleId(event.target.value)}>
                    {(roles.data?.data || []).map(role => (
                      <MenuItem key={role.id} value={role.id}>{role.name}</MenuItem>
                    ))}
                  </CustomTextField>
                </Grid>
                <Grid size={{ xs: 12, sm: 4 }} className='flex items-end'>
                  <Button variant='outlined' disabled={!roleId || assignRole.isPending} onClick={() => assignRole.mutate()}>Assign role</Button>
                </Grid>
              </>
            ) : null}
            {canManage ? (
              <>
                <Grid size={{ xs: 12, sm: 8 }}>
                  <PasswordField fullWidth label='New password' value={password} onChange={event => setPassword(event.target.value)} />
                </Grid>
                <Grid size={{ xs: 12, sm: 4 }} className='flex items-end'>
                  <Button variant='outlined' disabled={password.length < 10 || resetPassword.isPending} onClick={() => resetPassword.mutate()}>Set password</Button>
                </Grid>
              </>
            ) : null}
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}
