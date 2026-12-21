'use client'

import { createContext, useContext } from 'react'

const SessionContext = createContext(null)

export function SessionProvider({ value, children }) {
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  return useContext(SessionContext)
}

export function useSupportReadOnly() {
  const session = useSession()

  return Boolean(session?.support)
}
