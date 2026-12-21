import { Suspense } from 'react'

import { ResetPasswordView } from '@views/access/AuthViews'

export default function Page() {
  return (
    <Suspense>
      <ResetPasswordView />
    </Suspense>
  )
}
