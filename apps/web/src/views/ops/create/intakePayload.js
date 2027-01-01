import { ATTACHMENT_LIMITS, looksLikeMapsLink, parseMajorToMinor } from '@vsp/shared'

export function emptyCreateForm() {
  return {
    title: '',
    notesHtml: '',
    notesPlain: '',
    customerName: '',
    contactPhone: '',
    address: '',
    lat: null,
    lng: null,
    destination: '',
    destLat: null,
    destLng: null,
    price: '',
    driverId: '',
    placeLink: '',
    destLink: '',
    placeQuery: '',
    destQuery: '',
    attachments: [],
    intakeKey: '',
    assignmentKey: '',
    updatedAt: ''
  }
}

function ordinaryAddress(address, link, query) {
  if (looksLikeMapsLink(link) || looksLikeMapsLink(query) || looksLikeMapsLink(address)) return undefined

  return address?.trim() || undefined
}

export function placePayload(address, lat, lng, link, query) {
  if (lat != null && lng != null) {
    return { address: address?.trim() || undefined, lat, lng }
  }

  const plain = ordinaryAddress(address, link, query)

  return plain ? { address: plain } : undefined
}

export function buildIntakeBody(form, intent, driverId) {
  const priceMinor = parseMajorToMinor(form.price)

  const attachmentIds = (form.attachments || [])
    .filter(item => item.attachmentId && !item.missing)
    .map(item => item.attachmentId)

  return {
    intent,
    title: form.title.trim() || undefined,
    customerName: form.customerName.trim() || undefined,
    contactPhone: form.contactPhone.trim() || undefined,
    agreedPriceMinor: priceMinor ?? undefined,
    location: placePayload(form.address, form.lat, form.lng, form.placeLink, form.placeQuery),
    destination: placePayload(form.destination, form.destLat, form.destLng, form.destLink, form.destQuery),
    notes: form.notesHtml || form.notesPlain || undefined,
    notesFormat: 'html',
    driverId: intent === 'assign' ? driverId : undefined,
    intakeAttachmentIds: attachmentIds.length ? attachmentIds : undefined
  }
}

export function validateIntake(form, intent, selectedDriver) {
  const mapsPickup = looksLikeMapsLink(form.placeLink) || looksLikeMapsLink(form.placeQuery) || looksLikeMapsLink(form.address)
  const mapsDest = looksLikeMapsLink(form.destLink) || looksLikeMapsLink(form.destQuery) || looksLikeMapsLink(form.destination)
  const pickupReady = form.lat != null && form.lng != null
  const destReady = form.destLat != null && form.destLng != null
  const priceMinor = parseMajorToMinor(form.price)
  const fieldErrors = {}

  if (mapsPickup && !pickupReady) fieldErrors.pickup = 'That Maps link is not valid. Paste a Google Maps location link or drop a pin.'
  if (mapsDest && !destReady) fieldErrors.destination = 'That destination Maps link is not valid. Paste a Google Maps location link or drop a pin.'
  if (form.price.trim() && (priceMinor == null || priceMinor < 0)) fieldErrors.price = 'Enter a price with at most 2 decimal places.'
  if ((form.notesPlain || '').length > ATTACHMENT_LIMITS.notesPlainMax) fieldErrors.notes = 'Description cannot exceed 8,000 characters.'

  if (intent === 'draft') {
    const first = Object.values(fieldErrors)[0]

    return { fieldErrors, message: first || null }
  }

  if (!form.title.trim()) fieldErrors.title = 'Enter a service title.'
  if (!pickupReady) fieldErrors.pickup = fieldErrors.pickup || 'Set a service location with a map pin.'
  if (priceMinor == null || priceMinor < 0) fieldErrors.price = fieldErrors.price || 'Enter the agreed price.'
  if (intent === 'assign' && !selectedDriver?.id) fieldErrors.driver = 'Choose an eligible driver to send an offer.'

  if ((form.attachments || []).some(item => item.kind === 'audio' && item.recordingState !== 'finalized')) {
    fieldErrors.attachments = 'Finish or remove incomplete voice notes before submitting.'
  }

  if ((form.attachments || []).some(item => item.error || item.missing)) {
    fieldErrors.attachments = fieldErrors.attachments || 'Remove or replace invalid attachments before submitting.'
  }

  const first = Object.values(fieldErrors)[0]

  return { fieldErrors, message: first || null }
}

export function htmlToPlain(html) {
  if (!html) return ''

  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h2|li|div)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
