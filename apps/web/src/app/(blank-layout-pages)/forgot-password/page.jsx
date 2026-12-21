import { Suspense } from 'react'

import { ForgotPasswordView } from '@views/access/AuthViews'

export default function Page() {
  return (
    <Suspense>
      <ForgotPasswordView />
    </Suspense>
  )
}
