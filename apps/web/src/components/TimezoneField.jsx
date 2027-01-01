'use client'

import { useMemo } from 'react'

import CustomAutocomplete from '@core/components/mui/Autocomplete'
import CustomTextField from '@core/components/mui/TextField'

const ALIASES = {
  'Asia/Karachi': ['Quetta', 'Karachi', 'Lahore', 'Islamabad', 'Peshawar', 'Pakistan'],
  'Asia/Dubai': ['Dubai', 'Abu Dhabi', 'Sharjah', 'UAE'],
  'Asia/Muscat': ['Muscat', 'Oman'],
  'Asia/Riyadh': ['Riyadh', 'Jeddah', 'Saudi Arabia'],
  'Asia/Qatar': ['Doha', 'Qatar'],
  'Asia/Kuwait': ['Kuwait'],
  'Asia/Bahrain': ['Manama', 'Bahrain'],
  'Asia/Kolkata': ['India', 'Mumbai', 'Delhi'],
  'Asia/Tehran': ['Tehran', 'Iran'],
  'Asia/Kabul': ['Kabul', 'Afghanistan']
}

function offsetOf(timeZone) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
      .formatToParts(new Date())
      .find(item => item.type === 'timeZoneName')?.value || ''
    return part.replace('GMT', 'UTC')
  } catch {
    return ''
  }
}

function knownZones() {
  if (typeof Intl.supportedValuesOf === 'function') return Intl.supportedValuesOf('timeZone')
  return ['Asia/Dubai', 'Asia/Karachi', 'UTC']
}

export default function TimezoneField({ value, onChange, label = 'Timezone', helperText = 'Attendance, shifts, and reports use this clock. Quetta uses Asia/Karachi.' }) {
  const options = useMemo(() => {
    const list = knownZones().map(id => ({
      id,
      offset: offsetOf(id),
      aliases: ALIASES[id] || []
    }))
    if (value && !list.some(item => item.id === value)) list.unshift({ id: value, offset: offsetOf(value), aliases: [] })
    return list.sort((left, right) => left.id.localeCompare(right.id))
  }, [value])
  const selected = options.find(item => item.id === value) || null

  return (
    <CustomAutocomplete
      options={options}
      value={selected}
      disableClearable
      onChange={(_event, next) => onChange(next?.id || value)}
      groupBy={option => option.id.includes('/') ? option.id.split('/')[0] : 'Other'}
      getOptionLabel={option => option.offset ? `${option.id} (${option.offset})` : option.id}
      isOptionEqualToValue={(option, current) => option.id === current.id}
      filterOptions={(items, state) => {
        const query = state.inputValue.trim().toLowerCase()
        if (!query) return items
        return items.filter(item =>
          item.id.toLowerCase().includes(query) ||
          item.offset.toLowerCase().includes(query) ||
          item.aliases.some(alias => alias.toLowerCase().includes(query))
        )
      }}
      renderOption={(props, option) => {
        const { key, ...rest } = props
        return (
          <li key={key} {...rest}>
            <span>
              {option.id}
              <span style={{ marginInlineStart: 8, color: 'var(--mui-palette-text-secondary)' }}>
                {option.offset}
                {option.aliases.length ? ` · ${option.aliases.join(', ')}` : ''}
              </span>
            </span>
          </li>
        )
      }}
      renderInput={params => (
        <CustomTextField
          {...params}
          label={label}
          placeholder='Search city or timezone'
          helperText={helperText}
        />
      )}
    />
  )
}
