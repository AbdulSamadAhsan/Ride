import {fleetRiderId} from './passenger-safety.mjs'
import {returnSchedule} from './round-trip.mjs'
import {adminPasses} from './passes.mjs'
import {filterAvailability} from './matching.mjs'
import {cashEligible,refundableFare,transferView} from './top-ups.mjs'
import {cashCollector,withTips} from './totals.mjs'
import {duesPaused,duesPolicy} from './dues.mjs'
import {driverFunds} from './funds.mjs'
import {expiredRideTime,isLiveRide} from './customer.mjs'
import {driverReportView,fleetDriverId,label} from './driver-safety.mjs'
import {defaultCatalog,normalizeCatalog} from './catalog.mjs'

// Explicit projections isolate the dashboard from new dispatch fields.
function trip(ride, driverId, now) {
  const {id,createdAt,plan,fare,earnings} = ride
  const closed = ['expired','cancelled','completed'].includes(ride.status)
  const status = !closed && !isLiveRide(ride,now) ? 'expired' : ride.status
  const expiresAt = status==='expired' ? expiredRideTime(ride) : ride.expiresAt
  const totalCents = fare?.totalCents ?? 0
  const roundTrip=returnSchedule(ride.service)
  const adjustment=status==='completed' && roundTrip && fare?.roundTripAdjustment
  const rental=ride.service?.type==='rental' && Number.isSafeInteger(ride.service.hours)
  const rentalAdjustment=status==='completed' && rental && fare?.rentalAdjustment
  const awaitingReading=ride.meter?.mode==='odometer' && !!ride.meter?.stoppedAt && !ride.meter.confirmed
  const meterStopped=!!ride.meter?.stoppedAt && !awaitingReading
  const measured=plan?.pickupOnly&&(meterStopped || status==='completed')
  // Group by booking history, not by first name. A session credential or
  // owner hash must never be needed in the admin browser.
  const riderId = fleetRiderId(ride.historyOwner || ride.owner || id)
  return {
    id,status,createdAt,expiresAt,vehicle:plan?.vehicle ?? 0,
    categoryTitle:(ride.category ?? defaultCatalog.categories[plan?.vehicle ?? 0])?.title,
    pickup:label(plan?.pickup?.name,'Pickup'),dropoff:label(plan?.dropoff?.name,plan?.pickupOnly?undefined:'Drop-off'),
    // Never expose a driver's GPS samples. Receipts retain the gap flag
    // even after the live meter has been discarded.
    ...(plan?.intercity && {intercity:true}),
    ...(plan?.pickupOnly && {pickupOnly:true,meterStopped,...(awaitingReading && {awaitingReading}),meterGap:!!(ride.meter?.gap || fare?.meterGap),
      ...(measured && {minutes:fare?.minutes})}),
    stops:(plan?.stops ?? []).map(stop=>label(stop.name,'Stop')),
    rider:label(ride.riderName,'Rider').split(/\s+/)[0],riderId,driverId,
    // A driver can change vehicles or profile details between bookings.
    ...(driverId && ride.driver && {assignedDriver:{
      name:label(ride.driver.name,'Driver'),plate:label(ride.driver.plate,'Unknown'),
    }}),
    ...(ride.noShow && {noShow:{arrivedAt:ride.noShow.arrivedAt,eligibleAt:ride.noShow.eligibleAt,reportedAt:ride.noShow.reportedAt},
      noShowChargeCents:ride.cancellation?.chargeCents??0,noShowWalletCents:ride.cancellation?.walletPaidCents??0,
      noShowDeferredCents:ride.cancellation?.deferredCents??0}),
    ...(ride.previousDrivers?.length && {cancelledDriverIds:ride.previousDrivers.map(d=>fleetDriverId(d.driverHash))}),
    ...(fare?.bookingTipCents && {bookingTipCents:fare.bookingTipCents}),
    ...(fare?.tipCents && {tipCents:fare.tipCents}),
    ...(fare?.driverTipCents!==undefined && {driverTipCents:fare.driverTipCents,driverTipPercent:fare.driverTipPercent}),
    ...(fare?.discountCents && {discountCents:fare.discountCents}),
    roundTrip,
    ...(fare?.returnWaitCents!=null && {returnWaitCents:fare.returnWaitCents,returnWaitMinutes:fare.returnWaitMinutes}),
    ...(adjustment && {minutes:fare.minutes,roundTripAdjustment:{
      estimatedMinutes:adjustment.estimatedMinutes,reservedWaitMinutes:adjustment.reservedWaitMinutes,
      travelSavingsCents:adjustment.travelSavingsCents,waitSavingsCents:adjustment.waitSavingsCents,
      walletReleasedCents:adjustment.walletReleasedCents,
    }}),
    ...(rental && {rental:{hours:ride.service.hours,
      ...(ride.service.overtime===true && {overtime:true,
        ...(status==='riding' && Number.isSafeInteger(ride.category?.perMinuteCents) && {perMinuteCents:ride.category.perMinuteCents})}),
      ...(Number.isSafeInteger(ride.service.startedAt) && {startedAt:ride.service.startedAt})}}),
    ...(rentalAdjustment && {minutes:fare.minutes,rentalAdjustment:{
      reservedMinutes:rentalAdjustment.reservedMinutes,savingsCents:rentalAdjustment.savingsCents,
      walletReleasedCents:rentalAdjustment.walletReleasedCents,
      ...(ride.service.overtime===true && rentalAdjustment.extraMinutes>0 &&
        {extraMinutes:rentalAdjustment.extraMinutes,extraCents:rentalAdjustment.extraCents}),
    }}),
    ...(fare?.waitingCents && {waitingCents:fare.waitingCents,waitingMinutes:fare.waitingMinutes}),
    totalCents,netCents:earnings?.netCents ?? fare?.subtotalCents ?? totalCents,
    commissionCents:earnings?.feeCents ?? 0,km:plan?.pickupOnly && !measured?undefined:fare?.km,
    ...(fare?.commissionCents && {riderCommissionCents:fare.commissionCents}),
    // Show the settled airport fees even when the category has since changed.
    ...(fare?.paidAt && fare.airportCents !== undefined && {
      riderAirportCents:fare.airportCents,riderAirportPercent:fare.airportPercent,
      driverAirportCents:earnings?.airportCents,driverAirportPercent:earnings?.airportPercent,
    }),
    walletReservedCents:status==='riding' ? ride.walletReservedCents : undefined,
    walletPaidCents:status==='completed' ? fare?.walletPaidCents : undefined,
    ...(status==='completed' && fare?.splitCashCents && {splitCashCents:fare.splitCashCents}),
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
  const refunded=new Set(wallet.topUps?.filter(t=>t.method==='refund').map(t=>t.rideId))
  for (const ride of withTips(rides,office)) {
    const {driverHash} = ride
    if (driverHash && !accounts.has(driverHash)) {
      const id = fleetDriverId(driverHash)
      accounts.set(driverHash,{id,driverHash,rides:[],payments:[],payouts:[]})
    }
    const account = accounts.get(driverHash)
    if (account) {
      account.rides.push(ride)
      if (ride.driver && (!account.last || (ride.acceptedAt ?? ride.createdAt) > (account.last.acceptedAt ?? account.last.createdAt))) {
        account.last = ride
      }
    }
    const summary=trip(ride,account?.id,now)
    const refundableCents=refundableFare(ride)
    if (refundableCents && !refunded.has(ride.id)) summary.refundableCents=refundableCents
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
  const {payments=[],cases=[],driverReports=[]} = office ?? {}
  const byId=driverReports.length ? new Map(trips.map(t=>[t.id,t])) : undefined
  const reports=driverReports.map(entry=>{
    const {riderId,rider}=byId.get(entry.rideId) ?? {}
    return {...driverReportView(entry),riderId,rider}
  })
  for (const entry of payments) accounts.get(entry.driverHash)?.payments.push(entry)
  const payouts=(office?.payouts ?? []).map(({driverHash,id,status,amountCents,createdAt,reviewedAt,reference})=>{
    const account=accounts.get(driverHash)
    const summary={id,status,amountCents,createdAt,reviewedAt,...(status==='confirmed' && {reference})}
    account?.payouts.push(summary)
    return {...summary,driverId:account?.id}
  })
  const drivers = Array.from(accounts.values(),account=>{
    const {id,last} = account
    const profile = last?.driver
    const {balanceCents,pendingCents,netCents} = driverFunds(account.rides,account.payments,now,account.payouts,{includeWallet:false})
    return {
      id,name:label(profile?.name,'Driver'),car:label(profile?.car,'Unknown'),
      plate:label(profile?.plate,'Unknown'),vehicle:profile?.vehicle ?? last?.plan?.vehicle ?? 0,
      dueCents:balanceCents,pendingCents,netCents,
      ...(office?.duesPolicy?.limitCents!=null && {duesPaused:duesPaused(office,account.driverHash)}),
    }
  })
  const availableDrivers=filterAvailability(office,now).filter(d=>Number.isFinite(d.lat))
    .map(d=>({driverId:fleetDriverId(d.driverHash),name:label(d.name,'Driver'),plate:label(d.plate,'Unknown'),at:d.at,lat:d.lat,lon:d.lon}))
  return {now,...(office?.duesPolicy && {duesPolicy:duesPolicy(office)}),...wallet,...adminPasses(office),...(availableDrivers.length && {availableDrivers}),...(payouts.length && {payouts}),...(reports.length && {driverReports:reports}),catalog:normalizeCatalog(catalog),rides:trips.sort((a,b)=>b.createdAt-a.createdAt),drivers,payments:payments.map(payment),cases:cases.map(report)}
}
