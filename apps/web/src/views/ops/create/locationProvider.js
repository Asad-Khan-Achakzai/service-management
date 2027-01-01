const DUBAI = { lat: 25.2048, lng: 55.2708 }
const MIN_INTERVAL_MS = 1100

let lastRequestAt = 0

export function fallbackCenter() {
  return { ...DUBAI }
}

export function locationProvider() {
  return {
    tileUrl: process.env.NEXT_PUBLIC_MAP_TILE_URL || 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: process.env.NEXT_PUBLIC_MAP_ATTRIBUTION || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    searchUrl: process.env.NEXT_PUBLIC_MAP_SEARCH_URL || 'https://nominatim.openstreetmap.org/search',
    reverseUrl: process.env.NEXT_PUBLIC_MAP_REVERSE_URL || 'https://nominatim.openstreetmap.org/reverse'
  }
}

async function waitForSlot() {
  const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastRequestAt))

  if (wait) await new Promise(resolve => setTimeout(resolve, wait))
  lastRequestAt = Date.now()
}

async function nominatim(url) {
  await waitForSlot()

  const response = await fetch(url, {
    headers: {
      Accept: 'application/json'
    }
  })

  if (!response.ok) throw new Error('Place search is unavailable. Drop a pin or paste a Maps link.')

  return response.json()
}

export async function searchPlace(query) {
  const provider = locationProvider()
  const url = `${provider.searchUrl}?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`
  const rows = await nominatim(url)
  const first = Array.isArray(rows) ? rows[0] : null

  if (!first) return null

  const lat = Number(first.lat)
  const lng = Number(first.lon)

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null

  return { lat, lng, address: first.display_name || query }
}

export async function reverseGeocode(lat, lng) {
  const provider = locationProvider()
  const url = `${provider.reverseUrl}?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`
  const row = await nominatim(url)

  return row?.display_name || null
}

export async function geocodeCompanyAddress(address) {
  if (!address?.trim()) return null

  try {
    return await searchPlace(address.trim())
  } catch {
    return null
  }
}
