'use client'

import { useState } from 'react'

import { useInfiniteQuery } from '@tanstack/react-query'
import { NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORY_LABELS } from '@vsp/shared'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CircularProgress from '@mui/material/CircularProgress'
import Divider from '@mui/material/Divider'
import FormControlLabel from '@mui/material/FormControlLabel'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import MenuItem from '@mui/material/MenuItem'
import Switch from '@mui/material/Switch'
import Tab from '@mui/material/Tab'
import Tabs from '@mui/material/Tabs'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useSession } from '@/contexts/SessionContext'
import { ErrorAlert, PageHeader } from '@views/access/AccessChrome'
import { DetailItem, DetailsDialog, StatusChip } from '@views/shared/ListChrome'
import PreferencesPanel from './PreferencesPanel'
import HealthPanel from './HealthPanel'
import { useNotificationActions, useUnreadCount } from './useNotifications'

function Inbox() {
  const session = useSession()
  const timeZone = session?.company?.timezone
  const [category, setCategory] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [viewItem, setViewItem] = useState(null)
  const unread = useUnreadCount()
  const { open, read, readAll, readOnly } = useNotificationActions()

  const inbox = useInfiniteQuery({
    queryKey: ['notifications', 'list', category, unreadOnly],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20' })

      if (category) params.set('category', category)
      if (unreadOnly) params.set('unread', '1')
      if (pageParam) params.set('cursor', pageParam)

      return api.get(`/notifications?${params}`)
    },
    getNextPageParam: page => page.meta?.nextCursor || undefined
  })

  const items = (inbox.data?.pages || []).flatMap(page => page.data)
  const filtered = Boolean(category || unreadOnly)

  return (
    <Card>
      <div className='flex flex-wrap items-center gap-4 p-6'>
        <CustomTextField select label='Category' value={category} onChange={event => setCategory(event.target.value)} className='min-is-[220px]' slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}>
          <MenuItem value=''>All categories</MenuItem>
          {NOTIFICATION_CATEGORIES.map(key => <MenuItem key={key} value={key}>{NOTIFICATION_CATEGORY_LABELS[key]}</MenuItem>)}
        </CustomTextField>
        <FormControlLabel control={<Switch checked={unreadOnly} onChange={event => setUnreadOnly(event.target.checked)} />} label='Unread only' />
        <div className='grow' />
        {readOnly ? null : (
          <Button variant='outlined' disabled={!unread.data || readAll.isPending} onClick={() => readAll.mutate(category || undefined)}>
            {category ? 'Mark category read' : 'Mark all read'}
          </Button>
        )}
      </div>
      <Divider />
      {inbox.error || read.error || readAll.error ? (
        <div className='p-6'>
          <ErrorAlert error={inbox.error || read.error || readAll.error} />
          {inbox.error ? <Button onClick={() => inbox.refetch()}>Try again</Button> : null}
        </div>
      ) : null}
      {inbox.isPending ? (
        <div className='flex justify-center p-8'><CircularProgress size={32} /></div>
      ) : !inbox.isError && items.length === 0 ? (
        <Typography className='p-8 text-center' color='text.secondary'>{filtered ? 'Nothing matches these filters.' : 'You have no notifications.'}</Typography>
      ) : (
        <List disablePadding>
          {items.map(item => (
            <ListItemButton key={item.id} divider className='items-start gap-3 plb-3 pli-6' onClick={() => { if (!open(item)) setViewItem(item) }}>
              <span aria-hidden className='mbs-2 rounded-full shrink-0' style={{ inlineSize: 8, blockSize: 8, background: item.readAt ? 'transparent' : 'var(--mui-palette-primary-main)' }} />
              <span className='grow min-is-0'>
                <Typography component='span' className='block' color='text.primary' fontWeight={item.readAt ? 400 : 600}>
                  {item.title}
                  {item.readAt ? null : <span className='sr-only'> (unread)</span>}
                </Typography>
                <Typography component='span' className='block' variant='body2' color='text.secondary'>{item.body}</Typography>
                <Typography component='span' className='block' variant='caption' color='text.secondary'>
                  {NOTIFICATION_CATEGORY_LABELS[item.category] || item.category} · {formatWhen(item.createdAt, timeZone)}
                </Typography>
              </span>
              {item.priority !== 'normal' ? <StatusChip label={item.priority === 'urgent' ? 'Urgent' : 'Important'} color={item.priority === 'urgent' ? 'error' : 'warning'} /> : null}
            </ListItemButton>
          ))}
        </List>
      )}
      {inbox.hasNextPage ? (
        <div className='flex justify-center p-4'>
          <Button disabled={inbox.isFetchingNextPage} onClick={() => inbox.fetchNextPage()}>{inbox.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button>
        </div>
      ) : null}
      <DetailsDialog open={Boolean(viewItem)} title={viewItem?.title || 'Notification'} onClose={() => setViewItem(null)}>
        {viewItem ? (
          <>
            <DetailItem label='Message' value={<Typography className='whitespace-pre-wrap'>{viewItem.body}</Typography>} size={{ xs: 12 }} />
            <DetailItem label='Received' value={formatWhen(viewItem.createdAt, timeZone)} />
            <DetailItem label='Category' value={NOTIFICATION_CATEGORY_LABELS[viewItem.category]} />
          </>
        ) : null}
      </DetailsDialog>
    </Card>
  )
}

export default function NotificationsView() {
  const session = useSession()
  const [tab, setTab] = useState('inbox')
  const canSeeHealth = session?.permissions?.includes('announcements.manage')

  return (
    <>
      <PageHeader title='Notifications' />
      <Tabs value={tab} onChange={(_event, value) => setTab(value)} className='mbe-4'>
        <Tab value='inbox' label='Inbox' />
        <Tab value='preferences' label='Preferences' />
        {canSeeHealth ? <Tab value='health' label='Delivery health' /> : null}
      </Tabs>
      {tab === 'inbox' ? <Inbox /> : null}
      {tab === 'preferences' ? <PreferencesPanel /> : null}
      {tab === 'health' && canSeeHealth ? <HealthPanel /> : null}
    </>
  )
}
