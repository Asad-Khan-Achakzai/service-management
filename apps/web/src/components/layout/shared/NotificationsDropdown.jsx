'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import Badge from '@mui/material/Badge'
import IconButton from '@mui/material/IconButton'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import Typography from '@mui/material/Typography'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { api } from '@/libs/apiClient'
import { useSession } from '@/contexts/SessionContext'

export default function NotificationsDropdown() {
  const session = useSession()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [anchor, setAnchor] = useState(null)
  const notes = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get('/notifications'),
    enabled: Boolean(session?.company)
  })
  const unread = (notes.data?.data || []).filter(item => !item.readAt).length

  if (!session?.company) return null

  return (
    <>
      <IconButton onClick={event => setAnchor(event.currentTarget)} aria-label='Notifications'>
        <Badge color='error' badgeContent={unread} invisible={unread === 0}>
          <i className='tabler-bell' />
        </Badge>
      </IconButton>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {(notes.data?.data || []).slice(0, 6).map(item => (
          <MenuItem
            key={item.id}
            onClick={async () => {
              if (!item.readAt) await api.post(`/notifications/${item.id}/read`)
              queryClient.invalidateQueries({ queryKey: ['notifications'] })
              setAnchor(null)
              if (item.link) router.push(item.link)
            }}
          >
            <div>
              <Typography variant='body2'>{item.title}</Typography>
              <Typography variant='caption' color='text.secondary'>
                {item.body}
              </Typography>
            </div>
          </MenuItem>
        ))}
        {(notes.data?.data || []).length === 0 ? <MenuItem disabled>No notifications</MenuItem> : null}
      </Menu>
    </>
  )
}
