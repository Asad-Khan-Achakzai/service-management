'use client'

import { useState } from 'react'

import { useRouter, useSearchParams } from 'next/navigation'

import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Typography from '@mui/material/Typography'

import Link from '@components/Link'
import Logo from '@components/layout/shared/Logo'
import PasswordField from '@components/PasswordField'
import CustomTextField from '@core/components/mui/TextField'
import { api } from '@/libs/apiClient'

function AuthCard({ title, subtitle, children }) {
  return (
    <div className='flex justify-center items-center bs-full p-6'>
      <div className='flex flex-col gap-6 is-full max-is-[420px]'>
        <Link>
          <Logo />
        </Link>
        <div>
          <Typography variant='h4'>{title}</Typography>
          <Typography>{subtitle}</Typography>
        </div>
        {children}
      </div>
    </div>
  )
}

export function ForgotPasswordView() {
  const [form, setForm] = useState({ email: '' })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  return (
    <AuthCard title='Forgot password' subtitle='If the account exists, a reset link is issued.'>
      <form
        className='flex flex-col gap-4'
        onSubmit={async event => {
          event.preventDefault()
          setError('')

          try {
            const result = await api.post('/auth/password/forgot', form)

            setMessage(
              result.data.devToken
                ? `Development reset token: ${result.data.devToken}`
                : 'If that account exists, a reset message has been sent.'
            )
          } catch (err) {
            setError(err.message)
          }
        }}
      >
        {error ? <Alert severity='error'>{error}</Alert> : null}
        {message ? <Alert severity='success'>{message}</Alert> : null}
        <CustomTextField label='Email' type='email' value={form.email} onChange={event => setForm({ ...form, email: event.target.value })} />
        <Button type='submit' variant='contained'>
          Send reset link
        </Button>
        <Typography component={Link} href='/login' color='primary.main'>
          Back to login
        </Typography>
      </form>
    </AuthCard>
  )
}

export function ResetPasswordView() {
  const params = useSearchParams()
  const router = useRouter()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')

  return (
    <AuthCard title='Choose a new password' subtitle='At least 10 characters, and not a common password.'>
      <form
        className='flex flex-col gap-4'
        onSubmit={async event => {
          event.preventDefault()
          setError('')

          try {
            await api.post('/auth/password/reset', { token: params.get('token'), password })
            router.push('/login')
          } catch (err) {
            setError(err.message)
          }
        }}
      >
        {error ? <Alert severity='error'>{error}</Alert> : null}
        <PasswordField label='New password' value={password} onChange={event => setPassword(event.target.value)} />
        <Button type='submit' variant='contained'>
          Reset password
        </Button>
      </form>
    </AuthCard>
  )
}

export function ConfirmEmailChangeView() {
  const params = useSearchParams()
  const router = useRouter()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  return (
    <AuthCard title='Confirm email change' subtitle='This replaces the address on the account after verification.'>
      {error ? <Alert severity='error'>{error}</Alert> : null}
      {message ? <Alert severity='success'>{message}</Alert> : null}
      <Button
        variant='contained'
        onClick={async () => {
          setError('')

          try {
            await api.post('/auth/email-change/confirm', { token: params.get('token') })
            setMessage('Email updated. Sign in with the new address.')
            router.push('/login')
          } catch (err) {
            setError(err.message)
          }
        }}
      >
        Confirm new email
      </Button>
      <Typography component={Link} href='/login' color='primary.main'>
        Back to login
      </Typography>
    </AuthCard>
  )
}

export function AcceptInvitationView() {
  const params = useSearchParams()
  const router = useRouter()
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')

  return (
    <AuthCard title='Accept invitation' subtitle='Set your name and password to activate the account.'>
      <form
        className='flex flex-col gap-4'
        onSubmit={async event => {
          event.preventDefault()
          setError('')

          try {
            await api.post('/auth/invitations/accept', { token: params.get('token'), name, password })
            router.push('/login')
          } catch (err) {
            setError(err.message)
          }
        }}
      >
        {error ? <Alert severity='error'>{error}</Alert> : null}
        <CustomTextField label='Your name' value={name} onChange={event => setName(event.target.value)} />
        <PasswordField label='Password' value={password} onChange={event => setPassword(event.target.value)} />
        <Button type='submit' variant='contained'>
          Activate account
        </Button>
      </form>
    </AuthCard>
  )
}
