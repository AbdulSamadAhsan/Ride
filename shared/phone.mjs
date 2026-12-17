// Dispatch accepts only dialable digits and an optional leading plus. Convert
// Pakistani mobiles to a consistent international form for the other party.
export function contactNumber(value) {
  if (typeof value !== 'string' || !/^\+?\d{7,15}$/.test(value)) return ''
  if (/^(?:(?:\+|00)?92)?0?3\d{9}$/.test(value)) return '+92' + value.slice(-10)
  if (/^(?:03|(?:\+|00)920?3)/.test(value)) return ''
  return value
}

// Normalize Urdu and Arabic numerals for both phone inputs and privacy checks.
export function asciiDigits(text) {
  return text.replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/[\u061c\u200e\u200f]/g,'')
}

export function phoneInput(value) {
  return contactNumber(asciiDigits(value).trim().replace(/[ ().-]/g,''))
}
