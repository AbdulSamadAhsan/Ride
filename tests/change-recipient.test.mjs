import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bankRecipient, mobileRecipient } from '../src/change-recipient.mjs'

test('mobile recipients use Pakistani national digits for local and international input', () => {
  for (const input of [
    '0300 1234567', '3001234567', '+92 (0) 300-1234567', '0092 300 1234567',
    '۰۳۰۰-۱۲۳۴۵۶۷', '\u200f+۹۲\u00a0۳۰۰ ۱۲۳۴۵۶۷', '٠٣٠٠ ١٢٣٤٥٦٧',
  ]) assert.equal(mobileRecipient(input), '03001234567')
})

test('landlines, foreign mobiles, extensions and malformed numbers cannot receive mobile transfers', () => {
  for (const input of [
    '', null, 3001234567, '0300123456', '030012345678', '+92 300 12345678',
    '021 31234567', '+92 51 1234567', '+44 7911 123456', '03001234567;ext=2',
    '03001234567#', '*21*03001234567#', '03OO 1234567',
  ]) assert.equal(mobileRecipient(input), '')
})

test('domestic bank recipients retain leading zeroes and support 6 to 24 digits', () => {
  assert.equal(bankRecipient(' 000-123 '), '000123')
  assert.equal(bankRecipient('۰۰۱۲ ۳۴۵۶-۷۸۹۰'), '001234567890')
  assert.equal(bankRecipient('0000-1111-2222-3333-4444-5555'), '000011112222333344445555')
  for (const input of [
    '', null, 123456, '12345', '1234567890123456789012345', 'ABC123456', '123/456',
    '123.456', '+123456', '123456\n123456',
  ]) assert.equal(bankRecipient(input), '')
})

test('synthetic Pakistani IBANs support alphanumeric account codes and mixed case', () => {
  assert.equal(bankRecipient('pk19 demo a1B2 c3D4 0030 0027'), 'PK19DEMOA1B2C3D400300027')
  assert.equal(bankRecipient('PK۹۱-TEST-0000-0000-0000-7777'), 'PK91TEST0000000000007777')
  assert.equal(bankRecipient('PK02TEST0000000000000067'), 'PK02TEST0000000000000067')
})

test('IBANs require the Pakistani structure, four bank letters and exact check digits', () => {
  for (const input of [
    'GB91TEST0000000000007777', 'PK91TEST000000000000777', 'PK91TEST00000000000077777',
    'PK56T3ST0000000000007777', 'PK91TEST0000000000007778', 'PK90TEST0000000000007777',
    'PK19DEMOA1B2C3D40030002!', 'PK99TEST0000000000000067', 'PK00TEST0000000000000006',
  ]) assert.equal(bankRecipient(input), '')
})
