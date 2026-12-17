import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contactNumber, phoneInput } from '../shared/phone.mjs'

test('Pakistani mobile formats and Urdu digits give the same international dial target', () => {
  for (const input of [
    '0300 1234567', '3001234567', '۹۲۳۰۰۱۲۳۴۵۶۷', '+92 (0) 300-1234567',
    '+92 300 1234567', '0092 300 1234567', '۰۳۰۰-۱۲۳۴۵۶۷', '٠٣٠٠ ١٢٣٤٥٦٧',
  ]) assert.equal(phoneInput(input), '+923001234567')
  assert.equal(phoneInput('021 31234567'), '02131234567')
  assert.equal(phoneInput('+92 51 1234567'), '+92511234567')
  assert.equal(phoneInput('+44 7911 123456'), '+447911123456')
})

test('malformed mobiles, extensions and dialler commands are rejected', () => {
  for (const input of [
    '0300123456', '+92 300 12345678', 'tel:03001234567', '0300 1234567;ext=4',
    '03001234567#', '*21*03001234567#', '03001234567,7', '03XX XXXXXXX',
  ]) assert.equal(phoneInput(input), '')
  for (const value of [null, 3001234567, {}, '+92 300 1234567', '0300-1234567', '03001234567\n']) {
    assert.equal(contactNumber(value),'')
  }
})
