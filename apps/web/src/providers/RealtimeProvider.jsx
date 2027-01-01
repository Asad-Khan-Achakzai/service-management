'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { useSession } from '@/contexts/SessionContext'

const RealtimeContext = createContext({ status: 'offline', subscribe: () => () => undefined })

const EVENTS = ['notification.created', 'notification.changed', 'offer.changed', 'driver.location.updated', 'driver.tracking.updated']

// The server pings every 15 seconds. Silence means a proxy is holding a dead connection open.
const SILENCE_MS = 45_000
const RETRY_MS = [2000, 4000, 8000, 15000, 30000]

/**
 * The only live connection of the dashboard. Pages subscribe here instead of opening their
 * own, because a browser allows few connections to one host. Events carry identifiers, and
 * the data itself is always fetched again through the normal API permissions.
 */
export function RealtimeProvider({ children }) {
  const session = useSession()
  const client = useQueryClient()
  const enabled = Boolean(session?.company)
  const [status, setStatus] = useState('connecting')
  const listeners = useRef(new Map())

  const subscribe = useCallback((type, listener) => {
    const set = listeners.current.get(type) || new Set()

    set.add(listener)
    listeners.current.set(type, set)

    return () => set.delete(listener)
  }, [])

  useEffect(() => {
    if (!enabled) return undefined
    let source
    let timer
    let watchdog
    let failures = 0
    let stopped = false

    const refreshInbox = () => {
      client.invalidateQueries({ queryKey: ['notifications'] })

      // A driver learns about a new, changed or withdrawn job through the inbox event.
      client.invalidateQueries({ queryKey: ['my-jobs'] })
    }

    const refreshDispatch = () => {
      for (const key of ['offer', 'services', 'service', 'recommendations', 'my-jobs']) client.invalidateQueries({ queryKey: [key] })
    }

    const reconnect = () => {
      clearTimeout(watchdog)
      source.close()
      if (stopped) return
      setStatus('reconnecting')
      timer = setTimeout(connect, RETRY_MS[Math.min(failures, RETRY_MS.length - 1)])
      failures += 1
    }

    const heard = () => {
      clearTimeout(watchdog)
      watchdog = setTimeout(reconnect, SILENCE_MS)
    }

    const connect = () => {
      source = new EventSource('/api/v1/stream', { withCredentials: true })
      heard()
      source.addEventListener('ping', heard)

      source.onopen = () => {
        if (stopped) return


        // Anything that happened while disconnected was missed, so fetch once.
        if (failures > 0) {
          refreshInbox()
          refreshDispatch()
        }

        failures = 0
        setStatus('live')
      }

      for (const type of EVENTS) {
        source.addEventListener(type, event => {
          heard()

          if (type.startsWith('notification.')) refreshInbox()
          if (type === 'offer.changed') refreshDispatch()

          for (const listener of listeners.current.get(type) || []) listener(event)
        })
      }

      source.onerror = reconnect
    }

    connect()

    return () => {
      stopped = true
      clearTimeout(timer)
      clearTimeout(watchdog)
      source?.close()
    }
  }, [enabled, client])

  const value = useMemo(() => ({ status: enabled ? status : 'offline', subscribe }), [enabled, status, subscribe])

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>
}

export function useRealtime() {
  return useContext(RealtimeContext)
}
