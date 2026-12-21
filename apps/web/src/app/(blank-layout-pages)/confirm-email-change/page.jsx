import { Suspense } from 'react'

import { ConfirmEmailChangeView } from '@views/access/AuthViews'

export default function Page() {
  return (
    <Suspense>
      <ConfirmEmailChangeView />
    </Suspense>
  )
}
