import { parseMapsLink } from '@vsp/shared'

import { api } from '@/libs/apiClient'

export async function resolveMapsLinkInput(raw) {
  const parsed = parseMapsLink(raw)

  if (parsed.kind === 'coordinates') return { lat: parsed.lat, lng: parsed.lng }

  if (parsed.kind === 'short') {
    const result = await api.post('/maps/resolve-link', { url: parsed.url })

    return { lat: result.data.lat, lng: result.data.lng }
  }

  if (parsed.kind === 'invalid') throw new Error(parsed.reason)

  throw new Error('Paste a Google Maps or WhatsApp location link.')
}

export function placeSummary(address, lat, lng, empty) {
  if (lat == null || lng == null) return address || empty

  const coords = `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`

  return address ? `${address} · ${coords}` : coords
}
