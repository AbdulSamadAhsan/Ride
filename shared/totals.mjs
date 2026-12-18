import {isLiveRide,tripFareCents} from './customer.mjs'

// Cash change is recorded on the paid receipt. It never enters fare or earnings
// math. A missing cash amount means the driver collected the exact fare.
export const maxCashCents = 99_999_999

export function parseCashCents(value) {
  const match = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(value.trim())
  if (!match) return undefined
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2,'0'))
}

export function hasWalletCredit({status, fare}) {
  return status === 'completed' && fare?.method === 'cash' && !!fare.paidAt
    && Number.isSafeInteger(fare.walletCreditCents) && fare.walletCreditCents > 0
    && fare.cashReceivedCents === cashPortion(fare) + fare.walletCreditCents
}

export function cashPortion(fare) {
  return fare.totalCents - (fare.walletPaidCents ?? 0)
}

// Earlier debts and tips belong to the booker. Divide the actual ride in
// whole paisa, assigning any extra paisa in seat order for an exact total.
export function splitAmounts(fare,count) {
  const trip=tripFareCents(fare)
  const each=Math.floor(trip/count)
  return Array.from({length:count},(_,index)=>each+(index<trip%count?1:0)
    +(index===0 ? fare.totalCents-trip : 0))
}
export const splitWalletTotal=(fare,count)=>splitAmounts(fare,count)[0]
export const bookingWalletPaid=fare=>(fare.walletPaidCents??0)-(fare.passengerWalletCents??0)
export const remainingCash=fare=>fare.paidAt ? 0 : cashPortion(fare)-(fare.splitCashCents??0)

// A split receipt assigns separate shares at drop-off. Its entire outstanding
// balance cannot be attributed to the named guest on the tracking screen.
export function guestBalance(ride) {
  if (ride.splitFare || ride.quoteCents===undefined) return
  return Math.max(0,ride.quoteCents-(ride.walletReservedCents??0))
}

// Guest bookings require an explicit opt-in even for a partial balance.
// On personal bookings a partial balance still applies automatically.
export function walletReservation(balance, total, {forGuest, useWallet}) {
  if (forGuest) return useWallet ? Math.min(balance, total) : 0
  return balance < total ? balance : useWallet ? total : 0
}

// Older confirmed receipts were verified by the collecting driver. A pending
// request without a collector still requires the admin to verify who was paid.
export const cashCollector = deposit => deposit.collector ?? (deposit.status==='confirmed' ? 'driver' : undefined)

export function confirmedCash(ride) {
  return ride.status==='completed' && !ride.guest && ride.fare?.paidAt && ride.cashTopUp?.status==='confirmed'
    ? ride.cashTopUp.amountCents : 0
}

export function confirmedDriverCash(ride) {
  const amount = confirmedCash(ride)
  return amount && cashCollector(ride.cashTopUp)==='driver' ? amount : 0
}

// Round the driver's share once in paisa. Roam keeps the exact remainder.
// Older transfers omitted the split and always belong to the driver in full.
export {driverTipAmount} from './customer.mjs'

export function tipReceipt({amountCents,createdAt,driverTipPercent,driverTipCents}) {
  return {tipCents:amountCents,tippedAt:createdAt,
    ...(driverTipCents!==undefined && {driverTipPercent,driverTipCents})}
}

// A tip is one ledger entry shared by rider and driver. Join only onto
// the paid assignment, with no changes to the original receipt or tax base.
export function withTips(rides,office) {
  if (!office?.tips?.length) return rides
  const tips=new Map(office.tips.map(t=>[t.rideId,t]))
  return rides.map(ride=>{
    const tip=tips.get(ride.id)
    if (!tip || ride.status!=='completed' || !ride.fare?.paidAt || ride.guest || ride.fare.bookingTipCents
      || tip.driverHash!==ride.driverHash || tip.profile!==(ride.historyOwner ?? ride.owner)) return ride
    const tipCents=tip.driverTipCents ?? tip.amountCents
    const base=ride.earnings?.netCents ?? ride.fare.subtotalCents ?? ride.fare.totalCents
    const netCents=base-(ride.earnings?.tipCents ?? 0)+tipCents
    return {...ride,fare:{...ride.fare,...tipReceipt(tip)},
      earnings:{...ride.earnings,tipCents,netCents,
        ...(tip.driverTipPercent && {driverTipPercent:tip.driverTipPercent})}}
  })
}

// Only new bookings reserve funds. Completion replaces the hold with a
// permanent debit, even if collection of the cash remainder happens later.
export function walletState(rides, now, transfers=[], profile) {
  let balance = 0
  for (const t of transfers) {
    // Unstarted departures automatically cancel at their boarding cutoff.
    // The next bus write replaces this expiry with a matching refund entry.
    if (t.method==='bus' && now>t.autoRefundAt) continue
    if (profile && t.profile===profile && t.status==='confirmed') balance += t.amountCents-(t.distributedCents??0)
  }
  let reserved = 0
  for (const ride of rides) {
    if (ride.status === 'referral') {
      balance += ride.amountCents
    } else if (ride.status === 'completed') {
      if (ride.fare?.paidAt) balance += ride.rewards?.loyaltyCents ?? 0
      for (const report of ride.cases ?? []) balance -= report.penalty?.walletPaidCents ?? 0
      balance += confirmedCash(ride)
      if (hasWalletCredit(ride)) balance += ride.fare.walletCreditCents
      // Fellow passengers have their own separate, confirmed wallet entries.
      if (ride.fare) balance -= bookingWalletPaid(ride.fare)
      // Only a legacy, separately sent tip is an additional wallet debit.
      balance -= ride.fare?.tipCents ?? 0
    } else if (ride.status === 'cancelled') {
      balance -= ride.cancellation?.walletPaidCents ?? 0
    } else if (ride.walletReservedCents && isLiveRide(ride,now)) {
      reserved += ride.walletReservedCents
    }
  }
  if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(reserved) || balance < reserved) {
    throw new Error('Invalid wallet totals')
  }
  return {walletBalanceCents:balance-reserved, walletReservedCents:reserved}
}

// Older rides keep the numbers stored at booking. A missing deduction is zero.
export function paidTotals(history) {
  const result = {
    count:0, fareCents:0, grossCents:0, riderGstCents:0, riderInsuranceCents:0,
    riderAirportCents:0, feeCents:0, driverGstCents:0, driverInsuranceCents:0, driverAirportCents:0, netCents:0,
  }
  for (const {status,fare,earnings} of history) {
    if (status !== 'completed' || !fare?.paidAt) continue
    result.count++
    // Earnings start at the fare. Keep rider collections separate for reconciliation.
    const fareCents = fare.subtotalCents ?? fare.totalCents
    result.fareCents += fareCents
    result.grossCents += fare.totalCents
    if (fare.returnWaitCents) result.returnWaitCents=(result.returnWaitCents ?? 0)+fare.returnWaitCents
    if (fare.waitingCents) result.waitingCents = (result.waitingCents ?? 0) + fare.waitingCents
    if (earnings?.tipCents) result.tipCents = (result.tipCents ?? 0) + earnings.tipCents
    result.riderGstCents += fare.gstCents ?? 0
    result.riderInsuranceCents += fare.insuranceCents ?? 0
    result.riderAirportCents += fare.airportCents ?? 0
    result.feeCents += earnings?.feeCents ?? 0
    result.driverGstCents += earnings?.gstCents ?? 0
    result.driverInsuranceCents += earnings?.insuranceCents ?? 0
    result.driverAirportCents += earnings?.airportCents ?? 0
    if (earnings?.bonusCents) result.bonusCents = (result.bonusCents ?? 0) + earnings.bonusCents
    result.netCents += earnings?.netCents ?? fareCents
  }
  return result
}
