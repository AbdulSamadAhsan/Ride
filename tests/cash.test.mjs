import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasWalletCredit, maxCashCents, parseCashCents } from '../shared/totals.mjs'

test('cash input converts precise dollar amounts to cents without floating point rounding', () => {
  for (const [amount,cents] of [[' 12 ',1200], ['4.9',490], ['0.01',1], ['10.60',1060], ['21,99',2199], ['999999.99',maxCashCents]]) {
    assert.equal(parseCashCents(amount), cents)
  }
  for (const value of ['', ' ', '9.', '0.009', '$1', '1,000', '1.2.3', '-5', '+10', '1e3', '1000000', 'NaN', 'Infinity']) {
    assert.equal(parseCashCents(value), undefined)
  }
})

test('only completed cash receipts with a matching positive difference form a wallet entry', () => {
  const fare = {method:'cash', paidAt:1234, totalCents:1060, cashReceivedCents:1100, walletCreditCents:40}
  const receipt = {status:'completed',fare}
  assert.equal(hasWalletCredit(receipt), true)
  assert.equal(hasWalletCredit({...receipt,status:'cancelled'}), false)
  assert.equal(hasWalletCredit({status:'completed'}), false)
  for (const patch of [{paidAt:undefined}, {method:'transfer'}, {walletCreditCents:0}, {walletCreditCents:-1}, {cashReceivedCents:1099}]) {
    assert.equal(hasWalletCredit({...receipt,fare:{...fare,...patch}}), false)
  }
})
