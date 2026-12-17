import { confirmedDriverCash, cashPortion, hasWalletCredit, paidTotals } from './totals.mjs'
import { pakistanOffset } from './pakistan-time.mjs'

const day = 86_400_000
function weekStart(time) {
  const date = new Date(time + pakistanOffset)
  return date.setUTCHours(0,0,0,0) - ((date.getUTCDay()+6)%7) * day - pakistanOffset
}
function monthStart(time) {
  const date = new Date(time + pakistanOffset)
  return Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1) - pakistanOffset
}

// Keep the current period even for an empty account. Historical choices are
// periods with paid rides, ordered newest first, independent of history paging.
function periods(paid, now, startOf) {
  const groups = new Map([[startOf(now),[]]])
  for (const ride of paid) {
    const start = startOf(ride.fare.paidAt)
    if (!groups.has(start)) groups.set(start,[])
    groups.get(start).push(ride)
  }
  return Array.from(groups, ([start,rides])=>({start,...paidTotals(rides)}))
    .sort((a,b)=>b.start-a.start)
}

// The caller loads all rides and payments for one authenticated driver. A
// driver holds cash credited as change and approved deposits collected on
// Roam's behalf. Office deposits and wallet debits bypass the driver.
export function driverFunds(rides, payments = [], now = Date.now(), payouts = []) {
  const paid = rides.filter(r=>r.status === 'completed' && r.fare?.paidAt && r.fare.paidAt <= now)
  const {netCents} = paidTotals(paid)
  let heldCents = 0
  for (const ride of paid) {
    if (ride.fare.method !== 'wallet') heldCents += cashPortion(ride.fare)
    heldCents += confirmedDriverCash(ride)
    if (hasWalletCredit(ride)) heldCents += ride.fare.walletCreditCents
  }
  let confirmedCents = 0
  let pendingCents = 0
  const statements = payments.map(({id,amountCents,method,reference,status,createdAt,reviewedAt})=>{
    if (!Number.isSafeInteger(amountCents) || amountCents<=0) throw new Error('Invalid company payment')
    if (status==='confirmed') confirmedCents += amountCents
    if (status==='pending') pendingCents += amountCents
    return {id,amountCents,method,reference,status,createdAt,...(reviewedAt!==undefined && {reviewedAt})}
  }).sort((a,b)=>b.createdAt-a.createdAt)
  // An outgoing transfer settles a negative balance. Keep pending requests
  // separate from both earnings and actual money received by the driver.
  let confirmedPayoutCents=0, pendingPayoutCents=0
  const withdrawals=payouts.map(({id,status,amountCents,createdAt,reviewedAt,reference})=>{
    if (!Number.isSafeInteger(amountCents) || amountCents<=0) throw new Error('Invalid payout')
    if (status==='confirmed') confirmedPayoutCents+=amountCents
    if (status==='pending') pendingPayoutCents+=amountCents
    return {id,status,amountCents,createdAt,...(reviewedAt!==undefined && {reviewedAt}),...(status==='confirmed' && {reference})}
  }).sort((a,b)=>b.createdAt-a.createdAt)
  const balanceCents = heldCents - netCents - confirmedCents + confirmedPayoutCents
  if (![netCents,heldCents,confirmedCents,pendingCents,balanceCents,confirmedPayoutCents,pendingPayoutCents].every(Number.isSafeInteger)) {
    throw new Error('Invalid driver balance')
  }
  return {
    weeks:periods(paid,now,weekStart), months:periods(paid,now,monthStart),
    heldCents,netCents,confirmedCents,pendingCents,balanceCents,
    availableCents:Math.max(0,balanceCents-pendingCents), payments:statements,
    ...((withdrawals.length || balanceCents<0) && {payouts:withdrawals,confirmedPayoutCents,pendingPayoutCents,
      payoutAvailableCents:pendingPayoutCents ? 0 : Math.max(0,-balanceCents)}),
  }
}
