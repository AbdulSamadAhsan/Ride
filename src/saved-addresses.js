import { isPakistanPoint } from '../shared/region.mjs'
import {riderStorageKey} from './rider-scope.mjs'

export const slots = ['Home','Work']
export const addressKey = (slot) => riderStorageKey('roam.rider.address.1.' + slot.toLowerCase())

// Save only geocoder fields. Home and Work labels never travel with a booking.
function sanitize(p) {
  if (!p || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 200 ||
    typeof p.address !== 'string' || p.address.length > 300 || /[\u0000-\u001f]/.test(p.name+p.address) ||
    !isPakistanPoint(p)) return
  return {name:p.name.trim(),address:p.address.trim(),lat:p.lat,lon:p.lon,...(p.kind==='airport' && {kind:'airport'})}
}

export function loadAddresses() {
  const addresses={}
  for (const slot of slots) {
    try {
      const place = sanitize(JSON.parse(localStorage.getItem(addressKey(slot)) || 'null'))
      if (place) addresses[slot]=place
    } catch { /* Ignore unavailable storage and malformed entries independently. */ }
  }
  return addresses
}

export function saveAddress(slot,value) {
  const place=value && sanitize(value)
  if (value && !place) throw new Error('Please choose a different address from the suggestions.')
  try {
    if (place) localStorage.setItem(addressKey(slot),JSON.stringify(place))
    else localStorage.removeItem(addressKey(slot))
  } catch {
    throw new Error('Couldn’t update '+slot+'. Allow browser storage and try again.')
  }
  return loadAddresses()
}
