'use client'

import { useState } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CardContent from '@mui/material/CardContent'
import MenuItem from '@mui/material/MenuItem'
import Typography from '@mui/material/Typography'

import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useSession } from '@/contexts/SessionContext'
import { ErrorAlert, PageHeader } from '@views/access/AccessChrome'
import { StatusChip } from '@views/shared/ListChrome'

const empty = { title: '', body: '', priority: 'normal', audienceKind: 'all', roleIds: [] }

export default function AnnouncementsView() {
  const session = useSession()
  const client = useQueryClient()
  const [form, setForm] = useState(empty)
  const [editing, setEditing] = useState(null)
  const canManage = session?.permissions?.includes('announcements.manage')

  const list = useQuery({
    queryKey: ['announcements'],
    queryFn: async () => (await api.get('/announcements')).data,
    enabled: Boolean(canManage),
    refetchInterval: query => ((query.state.data || []).some(row => row.status === 'publishing') ? 1000 : false)
  })

  const roles = useQuery({
    queryKey: ['roles'],
    queryFn: async () => (await api.get('/roles')).data,
    enabled: Boolean(canManage)
  })

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        title: form.title,
        body: form.body,
        priority: form.priority,
        audience: form.audienceKind === 'all' ? { kind: 'all' } : { kind: 'roles', roleIds: form.roleIds }
      }

      return editing ? api.patch(`/announcements/${editing}`, payload) : api.post('/announcements', payload)
    },
    onSuccess: () => {
      setForm(empty)
      setEditing(null)
      client.invalidateQueries({ queryKey: ['announcements'] })
    }
  })

  const publish = useMutation({
    mutationFn: id => api.post(`/announcements/${id}/publish`, {}),
    onSuccess: () => client.invalidateQueries({ queryKey: ['announcements'] })
  })

  const withdraw = useMutation({
    mutationFn: id => api.post(`/announcements/${id}/withdraw`, {}),
    onSuccess: () => client.invalidateQueries({ queryKey: ['announcements'] })
  })

  if (!canManage) return <Typography>You cannot manage announcements.</Typography>

  return (
    <>
      <PageHeader title='Announcements' subtitle='Published announcements cannot be edited. Withdraw and publish a new one to correct them.' />
      <ErrorAlert error={list.error || save.error || publish.error || withdraw.error} />
      <Card className='mbe-4'>
        <CardContent className='flex flex-col gap-4'>
          <CustomTextField label='Title' value={form.title} onChange={event => setForm({ ...form, title: event.target.value })} />
          <CustomTextField label='Body' multiline minRows={3} value={form.body} onChange={event => setForm({ ...form, body: event.target.value })} />
          <CustomTextField select label='Priority' value={form.priority} onChange={event => setForm({ ...form, priority: event.target.value })}>
            <MenuItem value='normal'>Normal</MenuItem>
            <MenuItem value='high'>High</MenuItem>
          </CustomTextField>
          <CustomTextField select label='Audience' value={form.audienceKind} onChange={event => setForm({ ...form, audienceKind: event.target.value, roleIds: [] })}>
            <MenuItem value='all'>Everyone</MenuItem>
            <MenuItem value='roles'>Chosen roles</MenuItem>
          </CustomTextField>
          {form.audienceKind === 'roles' ? (
            <CustomTextField
              select
              SelectProps={{ multiple: true }}
              label='Roles'
              value={form.roleIds}
              onChange={event => setForm({ ...form, roleIds: event.target.value })}
            >
              {(roles.data || []).map(role => (
                <MenuItem key={role.id} value={role.id}>
                  {role.name}
                </MenuItem>
              ))}
            </CustomTextField>
          ) : null}
          <div>
            <Button variant='contained' disabled={save.isPending} onClick={() => save.mutate()}>
              {editing ? 'Save draft' : 'Create draft'}
            </Button>
          </div>
        </CardContent>
      </Card>
      {(list.data || []).map(row => (
        <Card key={row.id} className='mbe-3'>
          <CardContent>
            <div className='flex justify-between gap-4 flex-wrap'>
              <Typography variant='h6'>{row.title}</Typography>
              <StatusChip value={row.status} />
            </div>
            <Typography className='mbs-2'>{row.body}</Typography>
            <Typography color='text.secondary' className='mbs-2'>
              {row.audience.kind === 'all' ? 'Everyone' : 'Chosen roles'} · {row.deliveredCount} delivered
              {row.publishedAt ? ` · ${formatWhen(row.publishedAt, session?.company?.timezone)}` : ''}
            </Typography>
            <div className='flex gap-2 mbs-3'>
              {row.status === 'draft' ? (
                <>
                  <Button
                    onClick={() => {
                      setEditing(row.id)
                      setForm({
                        title: row.title,
                        body: row.body,
                        priority: row.priority,
                        audienceKind: row.audience.kind,
                        roleIds: row.audience.roleIds
                      })
                    }}
                  >
                    Edit
                  </Button>
                  <Button variant='contained' onClick={() => publish.mutate(row.id)}>
                    Publish
                  </Button>
                </>
              ) : null}
              {row.status === 'publishing' || row.status === 'published' ? (
                <Button color='warning' onClick={() => withdraw.mutate(row.id)}>
                  Withdraw
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>
      ))}
    </>
  )
}
