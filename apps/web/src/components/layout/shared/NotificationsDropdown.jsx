'use client'

import { useState } from 'react'

import { useRouter } from 'next/navigation'

import { useQuery } from '@tanstack/react-query'
import Badge from '@mui/material/Badge'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Divider from '@mui/material/Divider'
import IconButton from '@mui/material/IconButton'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import Popover from '@mui/material/Popover'
import Typography from '@mui/material/Typography'

import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useSession } from '@/contexts/SessionContext'
import { INBOX_PATH, useNotificationActions, useUnreadCount } from '@views/notifications/useNotifications'

export default function NotificationsDropdown() {
  const session = useSession()
  const router = useRouter()
  const [anchor, setAnchor] = useState(null)
  const unread = useUnreadCount()
  const { open, readAll, readOnly } = useNotificationActions()

  const recent = useQuery({
    queryKey: ['notifications', 'recent'],
    queryFn: async () => (await api.get('/notifications?limit=6')).data,
    enabled: Boolean(session?.company && anchor)
  })

  if (!session?.company) return null
  const count = unread.data || 0
  const close = () => setAnchor(null)
  const items = recent.data || []

  return (
    <>
      <IconButton onClick={event => setAnchor(event.currentTarget)} aria-label={count ? `Notifications, ${count} unread` : 'Notifications'} aria-haspopup='dialog'>
        <Badge color='error' badgeContent={count} max={99} invisible={count === 0}>
          <i className='tabler-bell' />
        </Badge>
      </IconButton>
      <Popover
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { inlineSize: 380, maxInlineSize: 'calc(100vw - 32px)' }, role: 'dialog', 'aria-label': 'Recent notifications' } }}
      >
        <div className='flex items-center justify-between pli-4 plb-2'>
          <Typography variant='h6'>Notifications</Typography>
          {count > 0 && !readOnly ? (
            <Button size='small' disabled={readAll.isPending} onClick={() => readAll.mutate(undefined)}>Mark all read</Button>
          ) : null}
        </div>
        <Divider />
        {recent.isPending ? (
          <div className='flex justify-center p-6'><CircularProgress size={24} /></div>
        ) : recent.isError ? (
          <div className='flex flex-col items-center gap-2 p-6'>
            <Typography color='error'>Notifications could not be loaded.</Typography>
            <Button size='small' onClick={() => recent.refetch()}>Try again</Button>
          </div>
        ) : items.length === 0 ? (
          <Typography className='p-6 text-center' color='text.secondary'>You have no notifications.</Typography>
        ) : (
          <List disablePadding className='max-bs-[60vh] overflow-y-auto'>
            {items.map(item => (
              <ListItemButton
                key={item.id}
                className='items-start gap-3'
                onClick={() => {
                  close()
                  if (!open(item)) router.push(INBOX_PATH)
                }}
              >
                <span aria-hidden className='mbs-2 rounded-full shrink-0' style={{ inlineSize: 8, blockSize: 8, background: item.readAt ? 'transparent' : 'var(--mui-palette-primary-main)' }} />
                <span className='min-is-0'>
                  <Typography component='span' className='block' color='text.primary' fontWeight={item.readAt ? 400 : 600}>
                    {item.title}
                    {item.readAt ? null : <span className='sr-only'> (unread)</span>}
                  </Typography>
                  <Typography component='span' className='block' variant='body2' color='text.secondary'>{item.body}</Typography>
                  <Typography component='span' className='block' variant='caption' color='text.secondary'>{formatWhen(item.createdAt, session.company.timezone)}</Typography>
                </span>
              </ListItemButton>
            ))}
          </List>
        )}
        <Divider />
        <Button fullWidth className='rounded-none' onClick={() => { close(); router.push(INBOX_PATH) }}>View all notifications</Button>
      </Popover>
    </>
  )
}
