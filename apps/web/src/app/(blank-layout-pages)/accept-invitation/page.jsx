import { Suspense } from 'react'

import { AcceptInvitationView } from '@views/access/AuthViews'

export default function Page() {
  return (
    <Suspense>
      <AcceptInvitationView />
    </Suspense>
  )
}
