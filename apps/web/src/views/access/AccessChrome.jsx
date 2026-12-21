'use client'

import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'

export function PageHeader({ title, subtitle, action }) {
  return (
    <Box className='flex justify-between items-start flex-wrap gap-4 mbe-6'>
      <div>
        <Typography variant='h4'>{title}</Typography>
        {subtitle ? (
          <Typography color='text.secondary' className='mts-1'>
            {subtitle}
          </Typography>
        ) : null}
      </div>
      {action}
    </Box>
  )
}

export function ErrorAlert({ error }) {
  if (!error) return null
  return (
    <Alert severity='error' className='mbe-4'>
      {error.message || 'Request failed'}
      {error.requestId ? ` (request ${error.requestId})` : ''}
    </Alert>
  )
}
