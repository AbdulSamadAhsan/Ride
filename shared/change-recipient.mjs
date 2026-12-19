import { asciiDigits, phoneInput } from './phone.mjs'

export function mobileRecipient(value) {
  if (typeof value !== 'string') return ''
  const number = phoneInput(value.replace(/\p{Zs}/gu, ' '))
  return /^\+923\d{9}$/.test(number) ? '0' + number.slice(3) : ''
}

export function bankRecipient(value) {
  if (typeof value !== 'string') return ''
  const account = asciiDigits(value).replace(/[\p{Zs}-]/gu, '')
  if (/^\d{6,24}$/.test(account)) return account
  if (!/^PK\d{2}[A-Z]{4}[A-Z0-9]{16}$/i.test(account)) return ''

  // Recompute the two IBAN check digits from the bank and account with
  // PK00 appended. ISO 13616 encodes letters A through Z as 10 through 35.
  const iban = account.toUpperCase()
  const digits = (iban.slice(4) + 'PK00').replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55))
  const expected = 98 - Number(BigInt(digits) % 97n)
  return Number(iban.slice(2, 4)) === expected ? iban : ''
}

export const withdrawalName=value=>typeof value==='string' && value.trim().length>=2 && value.trim().length<=80 &&
  /\p{L}/u.test(value) && !/[<>@\p{Cc}\p{Cf}]|https?:\/\/|\d{6}/iu.test(asciiDigits(value)) ? value.trim() : ''

// Unlike cash receipts, the full reward balance can exceed six rupee digits.
export function withdrawalCents(value) {
  const match=/^(\d{1,14})(?:[.,٫](\d{1,2}))?$/.exec(asciiDigits(value).trim())
  if (!match) return
  const cents=Number(match[1]+(match[2]??'').padEnd(2,'0'))
  if (Number.isSafeInteger(cents)) return cents
}

export const withdrawalInput=cents=>String(cents).padStart(3,'0').replace(/(\d{2})$/,'.$1')
