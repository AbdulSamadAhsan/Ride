import {asciiDigits} from './phone.mjs'

// A format check only. CNIC documents still go through the existing fleet review.
export function normalizeCNIC(value) {
  if (typeof value !== 'string' || value.length>32) return ''
  const entered=asciiDigits(value).trim()
  if (!/^(?:[0-9]{13}|[0-9]{5}-[0-9]{7}-[0-9])$/.test(entered)) return ''
  const digits=entered.replaceAll('-','')
  return /^(.)\1{12}$/.test(digits) ? '' : digits
}
