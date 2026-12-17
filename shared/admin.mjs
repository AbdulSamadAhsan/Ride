import {createHash} from 'node:crypto'
import {cashEligible,transferView} from './top-ups.mjs'
import {cashCollector} from './totals.mjs'
import {driverFunds} from './funds.mjs'
import {isLiveRide} from './customer.mjs'
import {asciiDigits} from './phone.mjs'
import {defaultCatalog,normalizeCatalog} from './catalog.mjs'

// Labels are typed by users. Keep contact details and coordinate-like labels
// out of the dashboard even when entered in place of a name.
function label(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || /@|https?:\/\/|(?:\d[\s().+-]*){7,}|\d+\.\d+\s*[, ]\s*\d+\.\d+|[\w-]{32,}/i.test(asciiDigits(text))) return fallback
  return text
}

// Explicit projections isolate the dashboard from new dispatch fields.
function trip(ride, driverId, now) {
  const {id,createdAt,expiresAt,plan,fare,earnings} = ride
  const closed = ['expired','cancelled','completed'].includes(ride.status)
  const status = !closed && !isLiveRide(ride,now) ? 'expired' : ride.status
  const totalCents = fare?.totalCents ?? 0
  // Group by booking history, not by first name. A session credential or
  // owner hash must never be needed in the admin browser.
  const riderId = createHash('sha256').update('roam:admin:rider:'+(ride.historyOwner || ride.owner || id)).digest('hex').slice(0,16)
  return {
    id,status,createdAt,expiresAt,vehicle:plan?.vehicle ?? 0,
    categoryTitle:(ride.category ?? defaultCatalog.categories[plan?.vehicle ?? 0])?.title,
    pickup:label(plan?.pickup?.name,'Pickup'),dropoff:label(plan?.dropoff?.name,'Drop-off'),
    stops:(plan?.stops ?? []).map(stop=>label(stop.name,'Stop')),
    rider:label(ride.riderName,'Rider').split(/\s+/)[0],riderId,driverId,
    ...(fare?.waitingCents && {waitingCents:fare.waitingCents,waitingMinutes:fare.waitingMinutes}),
    totalCents,netCents:earnings?.netCents ?? fare?.subtotalCents ?? totalCents,
    commissionCents:earnings?.feeCents ?? 0,km:fare?.km,
    ...(fare?.commissionCents && {riderCommissionCents:fare.commissionCents}),
    // Show the settled airport fees even when the category has since changed.
    ...(fare?.paidAt && fare.airportCents !== undefined && {
      riderAirportCents:fare.airportCents,riderAirportPercent:fare.airportPercent,
      driverAirportCents:earnings?.airportCents,driverAirportPercent:earnings?.airportPercent,
    }),
    walletReservedCents:status==='riding' ? ride.walletReservedCents : undefined,
    walletPaidCents:status==='completed' ? fare?.walletPaidCents : undefined,
    adminCompletedAt:status==='completed' ? ride.adminCompletedAt : undefined,
    paidAt:fare?.paidAt,method:fare?.method,rating:ride.rating,
  }
}

function payment({id,plate,reference,method,amountCents,status,createdAt,reviewedAt}) {
  return {id,plate:label(plate,'Unknown'),reference,method,amountCents,status,createdAt,reviewedAt}
}

// Reports and replies have explicit fleet sharing consent. Lost-item
// outcomes remain rider-controlled through the existing case workflow.
function report({id,rideId,type,topic,plate,fareCents,description,status,createdAt,resolution,resolvedAt,
  assessment,driverReply,penalty}) {
  return {
    id,rideId,type,topic,plate:label(plate,'Unknown'),fareCents,description,status,createdAt,resolution,resolvedAt,
    assessment:{source:assessment.source,verdict:assessment.verdict,reason:assessment.reason,check:assessment.check},
    driverReply:driverReply && {answer:driverReply.answer,note:driverReply.note,at:driverReply.at},
    penalty:penalty && {totalCents:penalty.totalCents,walletPaidCents:penalty.walletPaidCents,deferredCents:penalty.deferredCents},
  }
}

export function adminOverview({rides,office,catalog=defaultCatalog},now) {
  const accounts = new Map()
  const trips = []
  const wallet = transferView(office)
  for (const ride of rides) {
    const {driverHash} = ride
    if (driverHash && !accounts.has(driverHash)) {
      const id = createHash('sha256').update('roam:admin:driver:'+driverHash).digest('hex').slice(0,16)
      accounts.set(driverHash,{id,rides:[],payments:[]})
    }
    const account = accounts.get(driverHash)
    if (account) {
      account.rides.push(ride)
      if (ride.driver && (!account.last || (ride.acceptedAt ?? ride.createdAt) > (account.last.acceptedAt ?? account.last.createdAt))) {
        account.last = ride
      }
    }
    const summary=trip(ride,account?.id,now)
    trips.push(summary)
    // Project the same receipt into the admin queue. Never copy it into
    // office.topUps, which would also count it as a transfer in walletState.
    if (ride.cashTopUp && cashEligible(ride)) {
      const {amountCents,createdAt,reviewedAt,status}=ride.cashTopUp
      const collector=cashCollector(ride.cashTopUp)
      const {id,rider,riderId}=summary
      wallet.topUps ??= []
      wallet.topUps.push({id,rideId:id,method:'cashTopUp',reference:'Ride #'+id.slice(0,8).toUpperCase(),
        rider,riderId,collector,amountCents,createdAt,reviewedAt,status,
        ...(collector!=='company' && {plate:label(ride.driver?.plate,'Unknown')})})
    }
  }
  wallet.topUps?.sort((a,b)=>b.createdAt-a.createdAt)
  const {payments=[],cases=[]} = office ?? {}
  for (const entry of payments) accounts.get(entry.driverHash)?.payments.push(entry)
  const drivers = Array.from(accounts.values(),account=>{
    const {id,last} = account
    const profile = last?.driver
    const {balanceCents,pendingCents,netCents} = driverFunds(account.rides,account.payments,now)
    return {
      id,name:label(profile?.name,'Driver'),car:label(profile?.car,'Unknown'),
      plate:label(profile?.plate,'Unknown'),vehicle:profile?.vehicle ?? last?.plan?.vehicle ?? 0,
      dueCents:balanceCents,pendingCents,netCents,
    }
  })
  return {now,...wallet,catalog:normalizeCatalog(catalog),rides:trips.sort((a,b)=>b.createdAt-a.createdAt),drivers,payments:payments.map(payment),cases:cases.map(report)}
}
