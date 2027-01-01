'use client'

import { useRouter } from 'next/navigation'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '@/libs/apiClient'
import { useSession, useSupportReadOnly } from '@/contexts/SessionContext'
import { useRealtime } from '@/providers/RealtimeProvider'

export const INBOX_PATH = '/admin/notifications'

/** Server count. Polls only while the live connection is down. */
export function useUnreadCount() {
  const session = useSession()
  const { status } = useRealtime()

  return useQuery({
    queryKey: ['notifications', 'count'],
    queryFn: async () => (await api.get('/notifications/unread-count')).data.unread,
    enabled: Boolean(session?.company),
    refetchInterval: status === 'live' ? false : 60_000,
    refetchOnWindowFocus: true
  })
}

export function useNotificationActions() {
  const client = useQueryClient()
  const router = useRouter()
  const readOnly = useSupportReadOnly()
  const refresh = () => client.invalidateQueries({ queryKey: ['notifications'] })
  const read = useMutation({ mutationFn: id => api.post(`/notifications/${id}/read`, {}), onSettled: refresh })
  const readAll = useMutation({ mutationFn: category => api.post('/notifications/read-all', category ? { category } : {}), onSettled: refresh })

  return {
    readOnly,
    read,
    readAll,

    /** Marks the item read and goes to its record. Returns false when it has no page of its own. */
    open: item => {
      if (!item.readAt && !readOnly) read.mutate(item.id)
      if (!item.link || item.link === INBOX_PATH) return false
      router.push(item.link)

      return true
    }
  }
}
