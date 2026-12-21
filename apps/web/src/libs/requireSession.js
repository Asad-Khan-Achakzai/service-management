import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'

/** Server-side session lookup. The API owns authentication; this only forwards the cookie. */
export async function requireSession() {
  const jar = await cookies()
  const cookie = jar.getAll().map(item => `${item.name}=${item.value}`).join('; ')
  const api = process.env.API_URL || 'http://127.0.0.1:4000'
  let res
  try {
    res = await fetch(`${api}/api/v1/auth/me`, {
      headers: cookie ? { cookie } : {},
      cache: 'no-store'
    })
  } catch {
    redirect('/login')
  }

  if (!res.ok) redirect('/login')
  const json = await res.json()
  return json.data
}
