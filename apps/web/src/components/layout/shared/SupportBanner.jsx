'use client'

import { useState } from 'react'

import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'

import { api } from '@/libs/apiClient'
import { formatWhen } from '@/libs/formatWhen'
import { useSession } from '@/contexts/SessionContext'

export default function SupportBanner() {
  const session = useSession()
  const [leaving, setLeaving] = useState(false)
  const support = session?.support

  if (!support) return null

  const company = session?.company?.tradingName || 'this company'
  const expires = support.expiresAt ? formatWhen(support.expiresAt, session?.company?.timezone) : ''

  const leave = async () => {
    setLeaving(true)
    try {
      await api.post('/platform/support-access/leave')
      window.location.href = '/platform/support'
    } catch {
      setLeaving(false)
    }
  }

  return (
    <Alert
      severity='warning'
      className='rounded-none'
      action={
        <Button color='inherit' size='small' onClick={leave} disabled={leaving}>
          Leave support
        </Button>
      }
    >
      Read-only support access to {company}
      {expires ? ` until ${expires}` : ''}. Changes are rejected by the API.
    </Alert>
  )
}
