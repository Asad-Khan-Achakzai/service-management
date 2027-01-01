'use client'

import { useEffect, useRef } from 'react'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'

/**
 * Open the record named in `?open=<id>`, which is how notification links point at a record.
 * The parameter is removed afterwards so the same link works a second time.
 */
export function useOpenRecord(onOpen) {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const handler = useRef(onOpen)
  const id = params.get('open')

  handler.current = onOpen

  useEffect(() => {
    if (!id) return
    if (/^[a-f0-9]{24}$/i.test(id)) handler.current(id)
    const rest = new URLSearchParams(window.location.search)

    rest.delete('open')
    router.replace(rest.size ? `${pathname}?${rest}` : pathname, { scroll: false })
  }, [id, pathname, router])
}
