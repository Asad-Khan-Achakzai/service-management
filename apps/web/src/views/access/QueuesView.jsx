'use client'

import { useCallback, useState } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Typography from '@mui/material/Typography'

import { api, newIdempotencyKey } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import {
  DataTable,
  DetailItem,
  DetailsDialog,
  ListCard,
  RowActions,
  StatusChip,
  textMatch,
  useClientTable,
  useDebouncedValue
} from '@views/shared/ListChrome'

function statusColor(status) {
  if (['approved', 'read'].includes(status)) return 'success'
  if (['rejected', 'declined', 'revoked', 'expired'].includes(status)) return 'error'
  if (status === 'pending') return 'warning'
  
return 'secondary'
}

export function ApprovalsView() {
  const queryClient = useQueryClient()
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [viewItem, setViewItem] = useState(null)
  const approvals = useQuery({ queryKey: ['approvals'], queryFn: () => api.get('/approvals?status=pending') })

  const decide = useMutation({
    mutationFn: ({ id, decision }) => api.post(`/approvals/${id}/decide`, { decision }, { idempotencyKey: newIdempotencyKey() }),
    onSuccess: () => {
      setViewItem(null)
      queryClient.invalidateQueries({ queryKey: ['approvals'] })
    }
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['type', 'status', row => row.payload?.email, row => row.payload?.name]), [])
  const table = useClientTable(approvals.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Approvals'
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search approvals'
        error={approvals.error || decide.error}
        extra={<Typography color='text.secondary'>The first decision is final. A repeated request returns that decision.</Typography>}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={approvals.isLoading}
          empty='No approvals'
          rows={table.pageRows}
          columns={[
            { key: 'type', label: 'Type', render: row => <Typography fontWeight={500} color='text.primary'>{row.type}</Typography> },
            { key: 'details', label: 'Details', render: row => row.payload?.email || row.payload?.name || '—' },
            { key: 'status', label: 'Status', render: row => <StatusChip label={row.status} color={statusColor(row.status)} /> },
            {
              key: 'actions',
              label: 'Actions',
              render: row => (
                <RowActions
                  name={row.type}
                  onView={() => setViewItem(row)}
                  extra={row.status === 'pending' ? (
                    <>
                      <Button size='small' variant='contained' onClick={() => decide.mutate({ id: row.id, decision: 'approved' })}>Approve</Button>
                      <Button size='small' color='error' onClick={() => decide.mutate({ id: row.id, decision: 'rejected' })}>Reject</Button>
                    </>
                  ) : null}
                />
              )
            }
          ]}
        />
      </ListCard>
      <DetailsDialog open={Boolean(viewItem)} title='Approval Details' onClose={() => setViewItem(null)} error={decide.error}>
        {viewItem ? (
          <>
            <DetailItem label='Type' value={viewItem.type} />
            <DetailItem label='Status' value={<StatusChip label={viewItem.status} color={statusColor(viewItem.status)} />} />
            <DetailItem label='Details' value={viewItem.payload?.email || viewItem.payload?.name} size={{ xs: 12 }} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function NotificationsView() {
  const queryClient = useQueryClient()
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [viewItem, setViewItem] = useState(null)
  const notes = useQuery({ queryKey: ['notifications'], queryFn: () => api.get('/notifications') })

  const read = useMutation({
    mutationFn: id => api.post(`/notifications/${id}/read`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'] })
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['title', 'body']), [])
  const table = useClientTable(notes.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Notifications'
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search notifications'
        error={notes.error || read.error}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={notes.isLoading}
          empty='No notifications'
          rows={table.pageRows}
          columns={[
            { key: 'title', label: 'Title', render: row => <Typography fontWeight={500} color='text.primary'>{row.title}</Typography> },
            { key: 'body', label: 'Message' },
            { key: 'state', label: 'Status', render: row => <StatusChip label={row.readAt ? 'Read' : 'Unread'} color={row.readAt ? 'success' : 'warning'} /> },
            {
              key: 'actions',
              label: 'Actions',
              render: row => (
                <RowActions
                  name={row.title}
                  onView={() => setViewItem(row)}
                  extra={!row.readAt ? <Button size='small' onClick={() => read.mutate(row.id)}>Mark read</Button> : null}
                />
              )
            }
          ]}
        />
      </ListCard>
      <DetailsDialog open={Boolean(viewItem)} title='Notification Details' onClose={() => setViewItem(null)}>
        {viewItem ? (
          <>
            <DetailItem label='Title' value={viewItem.title} size={{ xs: 12 }} />
            <DetailItem label='Message' value={viewItem.body} size={{ xs: 12 }} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function SupportView() {
  const queryClient = useQueryClient()
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [viewItem, setViewItem] = useState(null)
  const rows = useQuery({ queryKey: ['support'], queryFn: () => api.get('/support-access') })

  const decide = useMutation({
    mutationFn: ({ id, decision }) => api.post(`/support-access/${id}/decide`, { decision }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['support'] })
  })

  const revoke = useMutation({
    mutationFn: id => api.post(`/support-access/${id}/revoke`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['support'] })
  })

  const matcher = useCallback((row, q) => textMatch(row, q, ['reason', 'status', 'requesterName', 'requesterEmail', 'companyName']), [])
  const table = useClientTable(rows.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Support access'
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search support requests'
        error={rows.error || decide.error || revoke.error}
        extra={<Typography color='text.secondary'>An approved request is read-only and expires after two hours.</Typography>}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={rows.isLoading}
          empty='No support requests found. Platform support requests for this company appear here for approval.'
          rows={table.pageRows}
          columns={[
            { key: 'reason', label: 'Reason', render: row => <Typography fontWeight={500} color='text.primary'>{row.reason}</Typography> },
            { key: 'requesterName', label: 'Requester', render: row => row.requesterName || row.requesterEmail },
            { key: 'companyName', label: 'Company' },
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
                      {row.status === 'pending' ? (
                        <>
                          <Button size='small' variant='contained' onClick={() => decide.mutate({ id: row.id, decision: 'approved' })}>Approve</Button>
                          <Button size='small' color='error' onClick={() => decide.mutate({ id: row.id, decision: 'declined' })}>Decline</Button>
                        </>
                      ) : null}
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
            <DetailItem label='Company' value={viewItem.companyName} />
            <DetailItem label='Requester' value={viewItem.requesterName || viewItem.requesterEmail} />
            <DetailItem label='Requested' value={formatWhen(viewItem.createdAt)} />
            <DetailItem label='Expires' value={formatWhen(viewItem.expiresAt)} />
            <DetailItem label='Reason' value={viewItem.reason} size={{ xs: 12 }} />
            <DetailItem label='Status' value={<StatusChip label={viewItem.status} color={statusColor(viewItem.status)} />} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}

export function AuditView() {
  const [searchInput, setSearchInput] = useState('')
  const search = useDebouncedValue(searchInput)
  const [viewItem, setViewItem] = useState(null)
  const logs = useQuery({ queryKey: ['audit'], queryFn: () => api.get('/audit-logs') })
  const matcher = useCallback((row, q) => textMatch(row, q, ['action', row => row.actor?.label]), [])
  const table = useClientTable(logs.data?.data, search, matcher)

  return (
    <>
      <ListCard
        title='Audit log'
        search={searchInput}
        onSearch={setSearchInput}
        searchPlaceholder='Search audit log'
        error={logs.error}
        extra={<Typography color='text.secondary'>Includes refused attempts to grant a permission the actor does not hold.</Typography>}
        count={table.filtered.length}
        page={table.page}
        rowsPerPage={table.rowsPerPage}
        onPageChange={table.setPage}
        onRowsPerPageChange={table.setRowsPerPage}
      >
        <DataTable
          loading={logs.isLoading}
          empty='No audit events'
          rows={table.pageRows}
          rowKey={row => row._id}
          columns={[
            { key: 'when', label: 'When', render: row => formatWhen(row.at) },
            { key: 'action', label: 'Action', render: row => <Typography fontWeight={500} color='text.primary'>{row.action}</Typography> },
            { key: 'actor', label: 'Actor', render: row => row.actor?.label || '—' },
            { key: 'actions', label: 'Actions', render: row => <RowActions name={row.action} onView={() => setViewItem(row)} /> }
          ]}
        />
      </ListCard>
      <DetailsDialog open={Boolean(viewItem)} title='Audit Details' onClose={() => setViewItem(null)}>
        {viewItem ? (
          <>
            <DetailItem label='When' value={formatWhen(viewItem.at)} />
            <DetailItem label='Action' value={viewItem.action} />
            <DetailItem label='Actor' value={viewItem.actor?.label} size={{ xs: 12 }} />
          </>
        ) : null}
      </DetailsDialog>
    </>
  )
}
