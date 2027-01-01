'use client'

import { useState } from 'react'

import IconButton from '@mui/material/IconButton'
import InputAdornment from '@mui/material/InputAdornment'

import CustomTextField from '@core/components/mui/TextField'

const PasswordField = ({ slotProps, ...props }) => {
  const [shown, setShown] = useState(false)

  return (
    <CustomTextField
      autoComplete='new-password'
      {...props}
      type={shown ? 'text' : 'password'}
      slotProps={{
        ...slotProps,
        input: {
          ...slotProps?.input,
          endAdornment: (
            <InputAdornment position='end'>
              <IconButton
                edge='end'
                aria-label={shown ? 'Hide password' : 'Show password'}
                onClick={() => setShown(value => !value)}
                onMouseDown={event => event.preventDefault()}
              >
                <i className={shown ? 'tabler-eye-off' : 'tabler-eye'} />
              </IconButton>
            </InputAdornment>
          )
        }
      }}
    />
  )
}

export default PasswordField
