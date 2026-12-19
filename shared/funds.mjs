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

// Commission is part of the existing company receivable. Reconstruct its
// unpaid share in settlement order, without creating a second charge. A
// remittance used for older taxes cannot prepay a future ride's commission.
function commissionWallet(paid,payments,payouts,pendingCents) {
  const events=[]
  for (const ride of paid) {
    const {id,fare,earnings}=ride
    const collected=fare.method==='wallet'?0:cashPortion(fare)
    const cash=fare.method==='cash' && collected>0
    const fee=cash?(earnings?.feeCents??0):0
    const net=earnings?.netCents??fare.subtotalCents??fare.totalCents
    // On mixed payments include every passenger's wallet share exactly once.
    // A wallet-only trip credits only the driver's net earnings. Change and
    // cash deposits held for a rider never generate a commission charge.
    const credit=cash?(fare.walletPaidCents??0):Math.max(0,net-collected)
    const change=hasWalletCredit(ride)?fare.walletCreditCents:0
    events.push({at:fare.paidAt,kind:'ride',rideId:id,fee,credit,delta:collected-net+change})
    const deposit=confirmedDriverCash(ride)
    if (deposit)events.push({at:ride.cashTopUp.reviewedAt??fare.paidAt,kind:'deposit',delta:deposit})
  }
  for (const row of payments) {
    if (row.status==='confirmed')events.push({at:row.reviewedAt??row.createdAt,kind:'payment',
      delta:-row.amountCents,credit:row.amountCents})
  }
  for (const row of payouts) {
    if (row.status==='confirmed')events.push({at:row.reviewedAt??row.createdAt,kind:'payout',delta:row.amountCents})
  }
  // Process rides before confirmations at the same timestamp. Order ties
  // consistently across history pages, even after receipts are archived.
  const rank={ride:0,deposit:1,payment:2,payout:3}
  events.sort((a,b)=>a.at-b.at || rank[a.kind]-rank[b.kind] ||
    (a.rideId??'').localeCompare(b.rideId??'') || a.delta-b.delta)
  let due=0,unpaid=0,chargedCents=0
  const activity=[]
  for (const {at,kind,rideId,fee=0,credit=0,delta} of events) {
    const previous=unpaid
    const carriedCredit=Math.max(0,-due)
    due+=delta
    chargedCents+=fee
    unpaid=Math.max(0,Math.min(due,previous+fee-credit-carriedCredit))
    if (previous!==unpaid || fee)activity.push({at,kind,rideId,feeCents:fee,
      changeCents:previous-unpaid,balanceCents:unpaid?-unpaid:0})
  }
  const reserved=Math.min(pendingCents,unpaid)
  return {balanceCents:unpaid?-unpaid:0,chargedCents,settledCents:chargedCents-unpaid,
    pendingCents:reserved,payableCents:unpaid-reserved,activity:activity.slice(-20).reverse()}
}

// The caller loads all rides and payments for one authenticated driver. A
// driver holds cash credited as change and approved deposits collected on
// Roam's behalf. Office deposits and wallet debits bypass the driver.
export function driverFunds(rides, payments = [], now = Date.now(), payouts = [], {includeWallet=true} = {}) {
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
    ...(includeWallet && {commissionWallet:commissionWallet(paid,statements,withdrawals,pendingCents)}),
    heldCents,netCents,confirmedCents,pendingCents,balanceCents,
    availableCents:Math.max(0,balanceCents-pendingCents), payments:statements,
    ...((withdrawals.length || balanceCents<0) && {payouts:withdrawals,confirmedPayoutCents,pendingPayoutCents,
      payoutAvailableCents:pendingPayoutCents ? 0 : Math.max(0,-balanceCents)}),
  }
}
