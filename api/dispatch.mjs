import {guestBlocked} from '../shared/passenger-safety.mjs'
import {protectDriver,changingDriver,changingRider,riderBookingError} from '../shared/fleet-guard.mjs'
import {beforeReturn,isRoundTrip,roundTripRoute} from '../shared/round-trip.mjs'
import {startMeter,updateMeter,decideMeter,meterPreview,meterView,checkMeterEnd} from '../shared/meter.mjs'
import {previewOvertime,settleTimedFare,startReturn} from '../shared/timed-settlement.mjs'
import {serviceError,normalizeService,serviceFare,serviceView} from '../shared/services.mjs'
import {validBid,bidFare} from '../shared/bids.mjs'
import {negotiationView,driverBidView,handleNegotiation,pruneCounters} from '../shared/negotiation.mjs'
import {reservedNext,nextEligible,queuedView,nextAction,resolveNext,releaseInvalidNext} from '../shared/next-ride.mjs'
import {splitRiderActions,splitDriverActions,handleSplit,splitView,completeSplit,prepareSplit} from '../shared/split-payments.mjs'
import {poolOffer,joinPool,poolView,poolMate,poolEligible,leavePool,advancePool,rejectPoolMate,poolPreview,findPools} from '../shared/pool.mjs'
import {driverIncidentActions,adminIncidentActions,handleIncidents} from '../shared/incidents.mjs'
import {shiftActions,handleShifts} from '../shared/shifts.mjs'
import {driverRewardActions,adminRewardActions,handleDriverRewards} from '../shared/driver-rewards.mjs'
import {dispatchQueue,makeEnqueue,nextDispatchAt} from '../shared/dispatch-wake.mjs'
import {handleServices,serviceActions} from '../shared/service-orders.mjs'
import {busActions,busPlateTaken,handleBus,expireBuses} from '../shared/bus.mjs'
import {nearbyDrivers} from '../shared/nearby-drivers.mjs'
import {duesPaused,duesStatus,refreshDues} from '../shared/dues.mjs'
import {withdrawDuesOffers,sessionId,onBusDuty,onDelivery,liveActions,manageDispatch,updateOnline,driverShift,setAvailability,pendingOffer,canReceiveOffer,releaseInvalidOffers,startAssignment,proposedRide,refreshPresence} from '../shared/live-dispatch.mjs'
import {schedulePickup,repeatView,cancelRepeat,dueRepeats,advanceRepeats} from '../shared/repeat-bookings.mjs'
import { editRoute, clearRouteRequest, routeView, riderRouteActions } from '../shared/route-change.mjs'
import { audit } from '../shared/audit.mjs'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { waitUntil } from '@vercel/functions'
import {makeRideNotifier,prepareRequest,requestDue,rideAlertState} from '../shared/ride-push.mjs'
import { pushService, sanitizeSubscription } from '../shared/call-push.mjs'
import { cashCollector, withTips, cashPortion, confirmedDriverCash, hasWalletCredit, maxCashCents, paidTotals, walletReservation, walletState } from '../shared/totals.mjs'
import { canCancelRide, chargeFor, cancellation, checkoutState, customerFare, withBookingTip, graceMs, isLiveRide, offerFor, promotionActive, searchesContinuously, expiredRideTime } from '../shared/customer.mjs'
import { cashEligible, creditWallet, transferView, validAmount, validCollector } from '../shared/top-ups.mjs'
import { settleWaiting } from '../shared/waiting.mjs'
import { noShowAt, noShowView } from '../shared/no-show.mjs'
import { driverFix, freshFix, pickupArrival, pickupOpensAt, sharingLead } from '../shared/arrival.mjs'
import { contactNumber } from '../shared/phone.mjs'
import { documentActions, maxDocumentBody } from '../shared/documents.mjs'
import { rulesForCategory, saveCategoryPrograms, replaceFleetRules } from '../shared/programs.mjs'
import { bookRewards, earningsWithBonus, rewardOffer, referralOverview, withRewards } from '../shared/rewards.mjs'
import { riderPassView } from '../shared/rider-pass.mjs'
import { accountActions, blobAccounts, makeAccounts } from '../shared/accounts.mjs'
import { makeStore, store } from '../shared/store.mjs'
import { bridgeRequest, databasePool, postgresIO } from '../shared/postgres.mjs'
import { driverPassRate } from '../shared/passes.mjs'
import { canMatch, mountMatch, updatePresence } from '../shared/matching.mjs'
import { validateRules, effectiveCategory, served, outdatedRuleEdit, driverOfferSeconds, riderCounterSeconds } from '../shared/rules.mjs'
import { companyActions, readBulletin, driverOfficeActions, riderOfficeActions, handleOffice, withCases } from '../shared/office.mjs'
import { isPakistanPoint } from '../shared/region.mjs'
import { airportRestricted } from '../shared/airport.mjs'
import { calculateFare, calculateLegacyFare, earningsFor, maxStops, routePoints, validRoute, supportsRoute, cityFor, estimatePlan } from '../shared/fare.mjs'
import { defaultCatalog, normalizeCatalog, saveCategory } from '../shared/catalog.mjs'

const minute = 60_000
const legacySearchWindow = 3 * minute
const hour = 60 * minute
const day = 24 * hour
const pageSize = 50
const hash = text => createHash('sha256').update(text).digest('hex')
const ongoing = status => ['accepted', 'arrived', 'riding'].includes(status)
const driverActions = [...splitDriverActions,'meterFix','stopMeter','acceptNext','releaseNext','counterFare','driverOffline','setDriverAvailability','decideRoute','presence','startReturn','stopReached', 'location', 'list', 'accept', 'reject', 'rateRider', 'arrive', 'start', 'finish', 'cancelDriver', 'reportNoShow', 'driverHistory', 'collect', 'messageDriver', 'callDriver', 'contactDriver', 'alertsDriver']
const readOnly = ['findPools','repeatBookings','quoteRoute','cashTopUpStatus','cancelQuote', 'list', 'status', 'wallet', 'riderHistory', 'driverHistory', 'followTrip', 'alertState']
const riderProfileActions = [...splitRiderActions,'nearbyDrivers','findPools','repeatBookings','cancelRepeat','cashTopUpStatus','requestCashTopUp','wallet','riderHistory','rate',...riderOfficeActions]
const validToken = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const closed = ride => ['completed','cancelled','expired'].includes(ride.status)
const okVehicle = (n,catalog) => Number.isInteger(n) && n >= 0 && n < catalog.categories.length
const clean = (s, max) => typeof s === 'string' && s.trim().length <= max && !/[\u0000-\u001f]/.test(s) ? s.trim() : ''

// An empty note is optional, an invalid note must be rejected.
function singleLine(value, max) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return null
  const text = value.trim()
  return text.length <= max ? text : null
}

// The owner's private hash is stable across polling and retries. Only the
// assigned rider receives the result. No PIN is written to dispatch storage.
function startPin(ride) {
  const digest = createHmac('sha256', Buffer.from(ride.owner, 'hex'))
    .update('roam:start-pin:v1:' + ride.id + (ride.pinNonce ?? '')).digest()
  return String(digest.readUIntBE(0, 6) % 10000).padStart(4, '0')
}

// The rider can reopen a valid code without persisting the digits or
// distributing them in status, sharing, chat or receipt responses.
function endCode(ride, admin=false) {
  const challenge = admin ? ride.adminEnd : ride.endChallenge
  const purpose = admin ? 'roam:admin-end:v1:' : 'roam:end-otp:v1:'
  const digest = createHmac('sha256', Buffer.from(ride.owner, 'hex'))
    .update(purpose + ride.id + ':' + challenge.salt).digest()
  return String(digest.readUIntBE(0, 6) % 1_000_000).padStart(6, '0')
}

// An admin can only replace the office code. Neither party's code can be
// submitted to the other verification flow, even if both are open at once.
function rotateEndCode(ride, time, admin=false) {
  const existing = [ride.endChallenge && endCode(ride), ride.adminEnd && endCode(ride,true)]
  const field = admin ? 'adminEnd' : 'endChallenge'
  const expiresAt = Math.min(time + 5*minute,ride.expiresAt ?? Infinity)
  do {
    ride[field] = {salt:randomBytes(32).toString('hex'),expiresAt}
  } while (existing.includes(endCode(ride,admin)))
}

function endCodeResponse(ride, time) {
  return reply({otp:endCode(ride), expiresAt:ride.endChallenge.expiresAt, now:time})
}

function clearCoordination(ride) {
  delete ride.counters
  if(closed(ride))delete ride.previousTripId
  delete ride.nextRide
  delete ride.deferredAlert
  delete ride.manualOffer
  delete ride.arrival
  delete ride.pickupNote
  delete ride.pinRequired
  delete ride.pinFailures
  delete ride.pinLockedUntil
  delete ride.pinNonce
  delete ride.searchStartedAt
  delete ride.offerDeadlines
  delete ride.rejectedBy
  if (closed(ride)) {
    clearRouteRequest(ride)
    delete ride.meter
    delete ride.routeOffer
    if(ride.service?.type==='parcel')ride.service={type:'parcel',size:ride.service.size}
    delete ride.adminPositionAt
    delete ride.assignedByAdmin
    delete ride.adminOfferAccepted
    delete ride.driverPosition
    delete ride.locationVersion
    delete ride.accountRequest
    if (ride.guest) delete ride.guest.phone
    delete ride.endChallenge
    delete ride.endFailures
    delete ride.endLockedUntil
    delete ride.adminEnd
    delete ride.adminEndFailures
    delete ride.adminEndLockedUntil
    delete ride.tripShare
    delete ride.shareVersion
    if (ride.status!=='completed' && ride.fare?.bookingTipCents) {
      const {bookingTipCents,driverTipCents,driverTipPercent,...fare}=ride.fare
      fare.totalCents-=bookingTipCents
      fare.price='Rs '+(fare.totalCents/100).toFixed(2)
      ride.fare=fare
      if (ride.earnings?.tipCents) {
        ride.earnings.netCents-=ride.earnings.tipCents
        delete ride.earnings.tipCents
        delete ride.earnings.driverTipPercent
      }
    }
    delete ride.walletReservedCents
    delete ride.legacyOwner
    delete ride.messages
    delete ride.call
    delete ride.callAttempts
    delete ride.alerts
    delete ride.phones
  }
}

// One booking owns the fare, wallet hold and promo across all assignments.
// A former driver gets only their own cancelled assignment in history.
function cancelledAssignment(ride,assignment) {
  const {id,plan,category,createdAt,riderName,riderScore,guest}=ride
  return {id,plan,category,createdAt,riderName,riderScore,
    guest:guest && {name:guest.name},status:'cancelled',...assignment}
}

function driverRecords(rides,owner) {
  const records=[]
  for(const ride of rides) {
    if(ride.driverHash===owner) records.push(ride)
    else {
      const previous=ride.previousDrivers?.find(d=>d.driverHash===owner)
      if(previous) records.push(cancelledAssignment(ride,previous))
    }
  }
  return records
}

function bookedEarnings(vehicle,fare,category) {
  const base=earningsFor(vehicle,fare.subtotalCents,fare.airportCents!==undefined,category)
  if (!fare.bookingTipCents) return base
  return {...base,tipCents:fare.driverTipCents,driverTipPercent:fare.driverTipPercent,
    netCents:base.netCents+fare.driverTipCents}
}

// A pass belongs to one driver. Restore the fare snapshot on reassignment.
function withPass(ride,book,owner,time) {
  const cap=driverPassRate(book,owner,time)
  if (cap==null || !ride.earnings || !ride.category || ride.earnings.percent<=cap) return ride
  const category={...ride.category,driverCommissionPercent:cap}
  return {...ride,category,priorTerms:{category:ride.category,earnings:ride.earnings},
    earnings:bookedEarnings(ride.plan.vehicle,ride.fare,category)}
}

// Passes can expire between rendering an offer and tapping Accept. Compare
// both carpool bookings at the new driver's rate on every write attempt.
function earningsReview(snapshot,ride,owner,time,body) {
  const deadline=pendingOffer(ride,time)?.expiresAt ?? offerWindow(ride,owner,time).acceptBy
  const windowStart=deadline-driverOfferSeconds(ride)*1000
  function review(booking,expected) {
    const preview=proposedRide(booking)
    const net=at=>earningsWithBonus(withPass(preview,snapshot.office,owner,at))?.netCents
    if(expected!==undefined) {
      if(expected!==net(time))return fail('Your earnings changed. Review the updated offer.',409)
    } else if(net(windowStart)>net(time)) {
      // Older dashboards omit the quote. A newly discounted offer is
      // safe, but never accept a lower net until the next offer window.
      return fail('Your commission pass expired. Refresh Roam and review the updated offer.',409)
    }
  }
  const mate=poolMate(snapshot,ride)
  return review(ride,body.expectedNetCents) || (mate && review(mate,body.expectedPartnerNetCents))
}

function reopenSearch(ride,time,reassigned=false) {
  clearRouteRequest(ride)
  if (ride.priorTerms) {
    Object.assign(ride,ride.priorTerms)
    delete ride.priorTerms
  }
  const {driverHash,driver,driverScore,arrivedAt}=ride
  const previous={driverHash,driver,driverScore,arrivedAt,expiresAt:time,...(reassigned && {reassigned:true})}
  ride.previousDrivers=[...(ride.previousDrivers??[]),previous]
  ride.rejectedBy=[...(ride.rejectedBy??[]),driverHash]
  delete ride.offerDeadlines
  if(ride.pinRequired) {
    const oldPin=startPin(ride)
    do { ride.pinNonce=':'+randomBytes(16).toString('hex') } while(startPin(ride)===oldPin)
  }
  // Never move a conversation, location, consent or fee clock to a new driver.
  for(const field of ['previousTripId','adminPositionAt','assignedByAdmin','adminOfferAccepted','manualOffer','driverHash','driver','driverScore','acceptedAt','arrivedAt','arrival','driverPosition','locationVersion',
      'feeStartsAt','messages','phones','call','callAttempts','pinFailures','pinLockedUntil']) delete ride[field]
  if(ride.alerts?.rider) ride.alerts={rider:ride.alerts.rider}
  else delete ride.alerts
  ride.shareVersion=(ride.shareVersion??0)+1
  delete ride.tripShare
  ride.status='searching'
  ride.searchStartedAt=time
  delete ride.expiresAt
  return driverView(cancelledAssignment(ride,previous))
}

// Both completion paths settle at most the credit held at checkout.
// Cash is a separate, driver-confirmed transaction.
async function completeRide(ride, time, snapshot, accounts) {
  settleTimedFare(ride,time,bookedEarnings)
  ride.status = 'completed'
  ride.expiresAt = time
  ride.fare ??= calculateLegacyFare(ride.plan)
  if (ride.walletReservedCents) {
    ride.fare.walletPaidCents = ride.walletReservedCents
    if (cashPortion(ride.fare) === 0) {
      ride.fare.method = 'wallet'
      ride.fare.paidAt = time
      if (ride.rewards?.driverBonusCents) ride.earnings=earningsWithBonus(ride)
    }
  }
  completeSplit(ride,time)
  return resolveNext(snapshot,ride,time,accounts)
}

async function adminCompletion({action,id,otp},read,write,now,accounts,notify) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) return fail('Select a valid ride.')
  const locked = () => fail('Too many attempts. Wait one minute before trying again.',429)
  for (let attempt=0;attempt<6;attempt++) {
    // Pending rides only live on the active queue. Never write to an archive.
    const snapshot = await read(true,{action:'list'})
    const {rides,version} = snapshot
    const ride = rides.find(r=>r.id===id)
    const time = now()
    if (!ride) return fail('Ride unavailable. Refresh the rides list.',404)
    if (ride.status!=='riding' || !ride.driverHash || !isLiveRide(ride,time)) {
      return fail('Only in-progress rides can be completed. Refresh the rides list.',409)
    }
    const meterIssue=checkMeterEnd(ride,fail)
    if(meterIssue)return meterIssue
    if (beforeReturn(ride.service)) return fail('The driver must start the return leg before completion.',409)
    if (ride.adminEndLockedUntil>time) return locked()
    if (action==='adminEndOtp') {
      delete ride.expiresAt
      rotateEndCode(ride,time,true)
      if (!await write(rides,version,snapshot)) continue
      return Response.json({otp:endCode(ride,true),now:time,expiresAt:ride.adminEnd.expiresAt},
        {headers:{'Cache-Control':'private, no-store'}})
    }
    if (typeof otp!=='string' || !/^\d{6}$/.test(otp)) return fail('Enter the six-digit admin OTP.')
    if (!(ride.adminEnd?.expiresAt>time)) return fail('Generate a new admin OTP for this ride.',409)
    if (!timingSafeEqual(Buffer.from(otp),Buffer.from(endCode(ride,true)))) {
      const failures = (ride.adminEndFailures ?? 0) + 1
      if (failures>=5) {
        ride.adminEndLockedUntil = time + minute
        delete ride.adminEndFailures
      } else ride.adminEndFailures = failures
      if (!await write(rides,version,snapshot)) continue
      return failures>=5 ? locked() : fail('Incorrect OTP. Enter the latest admin code for this ride.',409)
    }
    const reopened=await completeRide(ride,time,snapshot,accounts)
    clearCoordination(ride)
    ride.adminCompletedAt = time
    if (await write(rides,version,snapshot)) {
      if(reopened)await notify?.(snapshot,[{ride:reopened,kind:'request'}])
      return reply({id,status:ride.status,completedAt:time})
    }
  }
  return fail('Another update was saved. Refresh the rides list and try again.',409)
}

function parsePlan(plan, now, catalog, bookedCategory) {
  const {pickup, dropoff, stops = [], riders, vehicle, when} = plan ?? {}
  const place = p => {
    if (!clean(p?.name, 200) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)
      || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) return null
    return {name: p.name.trim(), address: clean(p.address, 300), lat:p.lat, lon:p.lon,
      ...(p.kind === 'airport' && {kind:'airport'})}
  }
  const from = place(pickup)
  const to = place(dropoff)
  const category=bookedCategory ?? (okVehicle(vehicle,catalog) && catalog.categories[vehicle])
  const pickupOnly=plan?.pickupOnly===true
  if (pickupOnly && (dropoff!==undefined || !Array.isArray(stops) || stops.length || bookedCategory)) return null
  if (!from || (!pickupOnly && !to) || !Number.isInteger(riders) || !category || category.id!==vehicle
    || riders < 1 || riders > category.seats) return null
  if (when !== null && (!Number.isSafeInteger(when) || when <= now || when - now > day * 30)) return null
  if (!Array.isArray(stops) || stops.length > maxStops) return null
  if (plan.intercity!==undefined && typeof plan.intercity!=='boolean') return null
  const route = {pickup:from, ...(plan.intercity && {intercity:true}), ...(pickupOnly ? {pickupOnly:true} : {dropoff:to}), ...(stops.length && {stops:stops.map(place)}), riders,vehicle,when}
  return validRoute(route) ? route : null
}

function callView(ride, role) {
  if (!ongoing(ride.status) || !ride.call) return
  const {id, from, answered, expiresAt, offer, answer} = ride.call
  return {id, from, answered, expiresAt, sdp:from === role ? answer : offer,
    ...(from !== role && ride.call.notice && {notice:ride.call.notice})}
}

function view(r, isRider = false, serverNow) {
  const {id, plan, status, createdAt, expiresAt, driver} = r
  const waiting = status === 'accepted' || status === 'arrived'
  const showPickup = waiting || (isRider && status === 'searching')
  return {id, plan, status, createdAt, expiresAt, driver,
    ...(plan?.intercity && {intercity:{from:cityFor(plan.pickup),to:cityFor(plan.dropoff),...estimatePlan(plan)}}),
    riderName:driver ? r.riderName : undefined,
    ...(r.meter && status==='riding' && {meter:meterView(r,serverNow,isRider)}),
    service:serviceView(r,isRider?'rider':'driver',serverNow),
    ...splitView(r,isRider,serverNow),
    ...poolView(r,isRider),
    ...noShowView(r,serverNow),
    ...negotiationView(r,isRider,serverNow),
    ...(isRider && reservedNext(r,serverNow) && {queuedDriver:r.nextRide.driver}),
    ...(searchesContinuously(r) && {searchStartedAt:r.searchStartedAt}),
    ...(isRider && status==='searching' && {driverOfferSeconds:r.driverOfferSeconds,dispatchAt:r.dispatchAt,priority:r.priority,womenOnly:r.womenOnly}),
    ...(isRider && closed(r) && {priority:r.priority,womenOnly:r.womenOnly}),
    ...(r.previousDrivers?.length && {matchRound:r.previousDrivers.length}),
    category:r.category ?? defaultCatalog.categories[plan?.vehicle],
    guest: r.guest && (isRider || driver) ? {name:r.guest.name,
      phone:!closed(r) && (isRider || ongoing(status)) ? r.guest.phone : undefined} : undefined,
    reachedStops:r.reachedStops,
    ...(ongoing(status) && r.assignedByAdmin && {assignedByAdmin:true}),
    ...(ongoing(status) && r.adminOfferAccepted && {adminOfferAccepted:true}),
    ...(isRider && r.repeat && {repeat:r.repeat}),
    ...(r.routeVersion && {routeVersion:r.routeVersion}),
    ...(ongoing(status) && r.routeDecision && {routeDecision:r.routeDecision}),
    ...(ongoing(status) && r.routeChange && {routeChange:routeView(r,isRider)}),
    acceptedAt: status === 'accepted' ? r.acceptedAt : undefined,
    feeStartsAt: waiting ? r.feeStartsAt : undefined,
    ...(r.arrivedAt!==undefined && {arrivedAt:r.arrivedAt}),
    ...(status==='arrived' && r.arrivedAt!==undefined && {serverNow}),
    ...(r.fare?.waitingCents && {waitingMinutes:r.fare.waitingMinutes,waitingCents:r.fare.waitingCents}),
    ...(r.fare?.returnWaitMinutes!=null && {returnWaitMinutes:r.fare.returnWaitMinutes,returnWaitCents:r.fare.returnWaitCents}),
    arrival: status === 'accepted' ? r.arrival : undefined,
    ...(ongoing(status) && driver && freshFix(r.driverPosition,serverNow) &&
      (isRider ? {driverPosition:r.driverPosition,serverNow} : {sharingLocation:true})),
    ...(!isRider && ongoing(status) && r.locationVersion && {locationVersion:r.locationVersion}),
    cancellation: isRider && closed(r) ? r.cancellation : undefined,
    riderScore:r.riderScore, driverScore:r.driverScore,
    pickupNote: showPickup ? r.pickupNote : undefined,
    pinRequired: showPickup ? r.pinRequired : undefined,
    startPin: isRider && waiting && r.pinRequired ? startPin(r) : undefined,
    messages: ongoing(status) ? r.messages : undefined,
    phones: ongoing(status) ? r.phones : undefined,
    call: callView(r, isRider ? 'rider' : 'driver'),
    walletReservedCents: !closed(r) && (isRider || driver) ? r.walletReservedCents : undefined,
    quoteCents: !closed(r) ? r.fare?.totalCents : undefined,
    ...(!closed(r) && r.fare?.bookingTipCents && {quoteTipCents:r.fare.bookingTipCents,
      quoteDriverTipCents:r.fare.driverTipCents,quoteDriverTipPercent:r.fare.driverTipPercent}),
    quotePromoCode: !closed(r) && (isRider || driver) ? r.fare?.promoCode : undefined,
    quoteDiscountCents: !closed(r) && (isRider || driver) ? r.fare?.discountCents : undefined,
    quotePriorFeeCents: !closed(r) && (isRider || driver) ? r.fare?.priorFeeCents : undefined,
    quotePriorPenaltyCents: !closed(r) && isRider ? r.fare?.priorPenaltyCents : undefined,
    quoteSubtotalCents: !closed(r) ? r.fare?.subtotalCents : undefined,
    quoteCommissionPercent: !closed(r) ? r.fare?.commissionPercent : undefined,
    quoteCommissionCents: !closed(r) ? r.fare?.commissionCents : undefined,
    quoteGstCents: !closed(r) ? r.fare?.gstCents : undefined,
    quoteGstPercent: !closed(r) ? r.fare?.gstPercent : undefined,
    quoteInsuranceCents: !closed(r) ? r.fare?.insuranceCents : undefined,
    quoteInsurancePercent: !closed(r) ? r.fare?.insurancePercent : undefined,
    quoteAirportCents: !closed(r) ? r.fare?.airportCents : undefined,
    quoteAirportPercent: !closed(r) ? r.fare?.airportPercent : undefined,
    ...(status==='completed' && r.cashTopUp && (isRider || confirmedDriverCash(r)) &&
      {cashTopUp:{...r.cashTopUp,collector:cashCollector(r.cashTopUp)}}),
    fare: status === 'completed' ? r.fare : undefined}
}

function previewFare(r,time) {
  return r.meter ? meterPreview(r,time,bookedEarnings) : previewOvertime(r,time,bookedEarnings)
}

function riderView(r,time) {
  const ride = view(previewFare(r,time),true,time)
  if (r.cases?.length) ride.cases=r.cases
  if (ride.fare?.paidAt && r.rewards) {
    const {loyaltyCents,referralCents}=r.rewards
    ride.fare={...ride.fare,loyaltyCents,referralRewardCents:referralCents}
  }
  if (!closed(r) && r.shareVersion) Object.assign(ride, shareState(r))
  if (r.status === 'completed' && r.rating) ride.rating = r.rating
  return ride
}

// The read-only link is independent of all login and ride credentials. Derive
// the same code on rider refresh without storing the raw bearer link.
function shareCode(ride) {
  return createHmac('sha256', Buffer.from(ride.owner, 'hex'))
    .update('roam:follow:v1:' + ride.id + ':' + ride.tripShare.salt).digest('hex')
}

function shareState(ride) {
  const share = ongoing(ride.status) ? ride.tripShare : undefined
  return {shareVersion:ride.shareVersion, tripShare:share && {
    code:shareCode(ride), expiresAt:share.expiresAt, positionAt:share.position?.at,
  }}
}

function revokeShare(ride) {
  delete ride.tripShare
  ride.shareVersion++
}

function changeShare(ride, body, time) {
  if (closed(ride)) return fail('This ride has ended.',409)
  // Riders can still revoke a link created during search by an earlier client.
  if (body.op !== 'stop' && !ongoing(ride.status)) return fail('Share your trip once a driver accepts.',409)
  // A retry from another tab must never re-enable a revoked link or post
  // coordinates to a new audience. The version is rechecked on every write.
  if (body.version !== (ride.shareVersion ?? 0)) return fail('Sharing changed. Check the current link and try again.',409)
  if (body.op === 'start') {
    if (ride.tripShare) return fail('This ride already has a link.',409)
    ride.shareVersion = body.version + 1
    ride.tripShare = {salt:randomBytes(32).toString('hex'), expiresAt:time + 12*hour}
    ride.tripShare.digest = hash('follow:' + shareCode(ride))
    return
  }
  if (!ride.tripShare) return fail('This link has ended.',409)
  if (body.op === 'stop') return revokeShare(ride)
  if (body.op !== 'position') return fail('Invalid trip sharing action.')
  const {lat,lon,accuracy} = body
  if (![lat,lon,accuracy].every(Number.isFinite) || Math.abs(lat)>90 || Math.abs(lon)>180
    || accuracy <= 0 || accuracy>1000) return fail('Couldn’t get a reliable location. Try again in an open area.')
  if (ride.tripShare.position && time - ride.tripShare.position.at < 10_000) return fail('Please wait before updating your location.',429)
  ride.tripShare.position = {lat:+lat.toFixed(5),lon:+lon.toFixed(5),accuracy:Math.ceil(accuracy),at:time}
}

function followTrip(rides, code, time) {
  const digest = hash('follow:' + code)
  const ride = rides.find(r=>r.tripShare?.digest === digest && ongoing(r.status))
  if (!ride) return fail('This trip link is unavailable.',404)
  // Allowlist fields instead of reusing either authenticated view.
  const {status,plan,reachedStops,driver,tripShare} = ride
  const {pickup,stops,dropoff,when,riders,vehicle} = plan
  const position = tripShare.position
  return reply({trip:{status,plan:{pickup,stops,dropoff,when,riders,vehicle,...(plan.pickupOnly && {pickupOnly:true})},reachedStops,
    driver:driver && {name:driver.name,car:driver.car,plate:driver.plate,vehicle:driver.vehicle},
    position:position && time - position.at < minute ? position : undefined,
    now:time,expiresAt:Math.min(tripShare.expiresAt,ride.expiresAt ?? Infinity)}})
}

function ratingSummary(history, field) {
  const scores = history.filter(r => r.status === 'completed').map(r => r[field])
    .filter(score => Number.isInteger(score) && score >= 1 && score <= 5)
  if (!scores.length) return undefined
  return {count:scores.length, average:Math.round(scores.reduce((sum,n)=>sum+n,0)*10/scores.length)/10}
}

// Match by stable account or history identity, never display name, plate or trip ID.
function belongsTo(r,query) {
  if(query.action==='driverHistory')return r.driverHash===query.owner
  return r.historyOwner ? r.historyOwner===query.profile : r.owner===query.owner
}

async function matchingRides(read, query, snapshot) {
  const driver = query.action === 'driverHistory'
  const {rides,office} = snapshot && !snapshot.archives?.length ? snapshot : await read(false,query)
  const owned=rides.filter(r=>belongsTo(r,query))
  return driver ? withTips(owned,office) : withRewards(withCases(owned,office),rides,query.profile)
}

// Use the same queue version as bookings, cancellations and transfer reviews.
// A concurrent write requires a fresh authorization and balance check.
async function adminWallet(body,recipient,read,write,now) {
  const writing=body.action==='adminCreditWallet'
  for (let attempt=0;attempt<6;attempt++) {
    const target=await recipient()
    if (target instanceof Response) return target
    const {owner,profile}=target
    if (!validToken(profile) || !validToken(owner)) return fail('Unable to verify the rider account.',409)
    const snapshot=await read(writing,{action:'list'})
    const book=snapshot.office ?? {cases:[],payments:[]}
    const rides=await matchingRides(read,{action:'riderHistory',owner,profile},snapshot)
    const time=now()
    const balance=walletState(rides,time,book.topUps,profile)
    const {accountId}=body
    if (!writing) return reply({accountId,...balance})
    const result=creditWallet(book,body,profile,balance,time)
    if (result.error) return fail(result.error,result.status)
    if (!result.duplicate) {
      snapshot.office=book
      if (!await write(snapshot.rides,snapshot.version,snapshot)) continue
    }
    return reply({ok:true,accountId,credit:result.credit,...walletState(rides,time,book.topUps,profile)})
  }
  return fail('Wallet activity changed. Refresh before trying again.',409)
}

async function scoreFor(read,query,snapshot,pending) {
  const driver=query.action==='driverHistory'
  if(!query.owner && (driver || !query.profile))return
  const source=snapshot && !snapshot.archived && !snapshot.archives?.length ? snapshot : await read(false,query)
  const records=source.rides.filter(r=>belongsTo(r,query))
  // A history read made before a queue commit still contains the old review.
  // Replace that one row, never average an already rounded score.
  const history=pending && source!==snapshot ? records.map(r=>r.id===pending.id?pending:r) : records
  return ratingSummary(history,driver?'rating':'riderRating')
}

// Receipts request the latest aggregate for the other participant only.
function counterpartQuery(receipt,isDriver) {
  return isDriver ? {action:'riderHistory',owner:receipt.owner,profile:receipt.historyOwner}
    : {action:'driverHistory',owner:receipt.driverHash}
}

// Refresh all affected offers, scheduled trips, active assignments and next
// pickups in one write. Polling the driver's inbox never scans the archives.
async function refreshLiveScore(read,snapshot,review,byDriver,pending=false) {
  const query=counterpartQuery(review,byDriver)
  const targets=[]
  for(const r of snapshot.rides) {
    if(closed(r))continue
    if(belongsTo(r,query))targets.push(r)
    if(!byDriver && r.nextRide && r.nextRide.owner===query.owner)targets.push(r.nextRide)
  }
  if(!targets.length)return
  const score=await scoreFor(read,query,snapshot,pending?review:undefined)
  if(!score)return
  for(const target of targets)target[byDriver?'riderScore':'driverScore']=score
  return score
}

// An in-flight booking may predate live rating updates. Repair its visible
// score from the queue in one pass when it contains the entire history.
// Never replace a complete average with a subset from one archive page.
function restoreLiveScores(snapshot,forDriver) {
  if(snapshot.archived || snapshot.archives?.length)return
  const field=forDriver?'riderRating':'rating'
  const key=r=>forDriver ? r.historyOwner??r.owner : r.driverHash
  const records=new Map()
  for(const r of snapshot.rides) {
    if(r.status!=='completed' || !r[field] || !key(r))continue
    if(!records.has(key(r)))records.set(key(r),[])
    records.get(key(r)).push(r)
  }
  for(const r of snapshot.rides) {
    if(closed(r))continue
    const history=records.get(key(r))
    if(history)r[forDriver?'riderScore':'driverScore']=ratingSummary(history,field)
  }
}

function driverView(r,time) {
  const preview=previewFare(r,time)
  const ride = view(preview,false,time)
  if (ride.status==='accepted' && ride.plan.when) ride.serverNow=time
  if (ride.fare?.priorPenaltyCents) {
    ride.fare={...ride.fare}
    delete ride.fare.priorPenaltyCents
  }
  if (r.status === 'completed' && r.riderRating) ride.riderRating = r.riderRating
  // No retroactive fees on pre-existing requests or receipts.
  if (r.earnings && (!closed(r) || r.status === 'completed')) ride.earnings = earningsWithBonus(preview)
  if (ride.service?.extraMinutes) ride.service.extraNetCents=preview.earnings.netCents-r.earnings.netCents
  return ride
}

function historyPage(history, cursor, isDriver, present, counterpartScore, walletOnly, wallet, transfers) {
  const activity = isDriver ? [] : history.filter(r => r.cashTopUp || hasWalletCredit(r)
    || r.cases?.some(c=>c.penalty)
    || (r.fare?.paidAt && r.rewards?.loyaltyCents)
    || (r.status === 'completed' && ((r.fare?.walletPaidCents??0)>(r.fare?.passengerWalletCents??0) || r.fare?.tipCents))
    || (r.status === 'cancelled' && r.cancellation?.walletPaidCents))
  const postedAt = r => r.fare?.tippedAt ?? r.cashTopUp?.reviewedAt ?? r.cashTopUp?.createdAt ?? r.fare?.paidAt ?? r.expiresAt
  const entries = walletOnly && !isDriver ? activity.sort((a,b)=>postedAt(b)-postedAt(a)) : history
  const offset = cursor === undefined ? 0 : entries.findIndex(r=>r.id===cursor) + 1
  if (cursor !== undefined && offset === 0) return fail('History position unavailable. Refresh to see the latest trips.')
  const page = entries.slice(offset, offset + pageSize)
  return reply({
    rides:page.map(r=>present(r)),
    nextCursor: offset + pageSize < entries.length ? page.at(-1).id : undefined,
    ...transfers,
    walletBalanceCents:activity.length || transfers?.topUps?.length || transfers?.referralCredits?.length || wallet?.walletReservedCents ? wallet.walletBalanceCents : undefined,
    walletReservedCents:wallet?.walletReservedCents || undefined,
    pendingFeeCents:wallet?.pendingFeeCents || undefined,
    pendingPenaltyCents:wallet?.pendingPenaltyCents || undefined,
    ratingSummary:isDriver ? ratingSummary(history,'rating') : undefined,
    riderRatingSummary:!isDriver ? ratingSummary(history,'riderRating') : undefined,
    counterpartScore,
    earningsSummary:isDriver && history.length > pageSize ? paidTotals(history) : undefined,
  })
}

// Store the first deadline once per driver. Subsequent windows follow server
// time without rewriting a booking, rotating its PIN or touching its wallet.
function offerWindow(ride,owner,time) {
  const acceptanceWindow=driverOfferSeconds(ride)*1000
  const first=ride.offerDeadlines?.[owner]
  if (first===undefined) {
    // A client without an inbox poll can only act during the initial window.
    const start=ride.searchStartedAt ?? (ride.expiresAt-legacySearchWindow)
    return {offerRound:0,acceptBy:start+acceptanceWindow}
  }
  const offerRound=searchesContinuously(ride) && time>=first
    ? 1+Math.floor((time-first)/acceptanceWindow) : 0
  return {offerRound,acceptBy:first+offerRound*acceptanceWindow}
}

function currentOffer(ride,owner,body,time) {
  if(ride.pool && body.poolRevision!==ride.pool.revision)return false
  const {offerRound,acceptBy}=offerWindow(ride,owner,time)
  return acceptBy>time && (body.offerRound ?? 0)===offerRound
    && (body.matchRound===undefined || body.matchRound===(ride.previousDrivers?.length ?? 0))
}

function offer(r,window,owner,time) {
  // A dashboard lists the general route. Only the assigned driver gets street details.
  const coarse = p => {
    const lat = Math.round(p.lat * 50) / 50
    const lon = Math.round(p.lon * 50) / 50
    const hidden = /\d|current location/i.test(p.name)
    return { lat, lon, name: hidden ? 'Near ' + lat + ', ' + lon : p.name, address: '' }
  }
  return {...driverView(r,time), ...(owner && driverBidView(r,owner,time)), ...window, plan: {...r.plan, pickup:coarse(r.plan.pickup),
    ...(r.plan.stops && {stops:r.plan.stops.map(coarse)}), ...(r.plan.dropoff && {dropoff:coarse(r.plan.dropoff)})}}
}

const reply = (body, status = 200) => Response.json(body, {status, headers:{'Cache-Control':'no-store'}})
const fail = (error, status = 400) => reply({error}, status)

// Saving a rate shares the queue's conditional write with new requests.
// A booking retry must therefore observe either the old or the new terms.
async function editCategory(body,read,write) {
  for (let attempt=0;attempt<6;attempt++) {
    const snapshot=await read(true,{action:'list'})
    const current=snapshot.catalog ?? defaultCatalog
    if (body.action==='saveRules' && outdatedRuleEdit(current.rules,body.rules)) return fail('Reload Roam Admin to keep the current offer timers, promo schedules, tip share and airport settings.',409)
    if (body.revision!==current.revision) return fail('Rates changed. Refresh the categories and review your changes.',409)
    try {
      const catalog=normalizeCatalog(current)
      if (body.action==='saveRules') snapshot.catalog=replaceFleetRules(catalog,validateRules(body.rules))
      else if (body.action==='saveCategoryPrograms') snapshot.catalog=saveCategoryPrograms(catalog,body.vehicle,body.programs)
      else snapshot.catalog=saveCategory(catalog,body.category)
    } catch (error) {
      return fail(error.message)
    }
    if (await write(snapshot.rides,snapshot.version,snapshot)) return reply({catalog:snapshot.catalog})
  }
  return fail('Dispatch is busy. Refresh the categories and try again.',409)
}

// Only relay a single DTLS audio session. The receiving browser also validates
// the SDP against its local offer and supported codecs before using it.
const maxSdp = 16_384
function voiceDescription(sdp) {
  if (typeof sdp !== 'string' || sdp.length > maxSdp) return false
  const lines = sdp.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  if (lines[0] !== 'v=0' || !lines[1]?.startsWith('o=') || !lines[2]?.startsWith('s=')
    || !lines.includes('t=0 0') || !lines.every(line => /^[a-z]=[ -~]+$/.test(line))) return false
  const media = lines.filter(line => line.startsWith('m='))
  return media.length === 1 && /^m=audio [1-9]\d{0,4} UDP\/TLS\/RTP\/SAVPF( \d{1,3})+$/.test(media[0])
    && lines.some(line => /^a=ice-ufrag:[a-zA-Z0-9+/]{4,256}$/.test(line))
    && lines.some(line => /^a=ice-pwd:[a-zA-Z0-9+/]{22,256}$/.test(line))
    && lines.some(line => /^a=fingerprint:sha-256 ([a-f0-9]{2}:){31}[a-f0-9]{2}$/i.test(line))
}

// Errors and retries return immediately. Mutations go through the same
// conditional write as ride transitions, including acceptance and cancellation.
function signalCall(ride, role, {op, callId, sdp, token, key}, time) {
  if (!ongoing(ride.status) || !ride.driverHash) return fail('Calls require an assigned ride.',409)
  if (!validToken(callId) || callId === token || callId === key) return fail('Invalid call ID.')
  if (!['offer','answer','end','keep'].includes(op)) return fail('Invalid call action.')
  if (op === 'offer' || op === 'answer') {
    if (!voiceDescription(sdp)) return fail('Invalid voice call details.')
  } else if (sdp !== undefined) return fail('Unexpected call details.')

  const call = ride.call
  const retry = () => reply({call:callView(ride,role)})
  if (op === 'offer') {
    if (call) {
      if (call.id === callId && call.from === role && call.offer === sdp) return retry()
      return fail('A call is already in progress.',409)
    }
    // Suppress delayed duplicate offers and repeated ringing without retaining
    // session descriptions or raw call IDs after hangup.
    const attempts = ride.callAttempts ?? []
    const digest = hash(callId)
    if (attempts.some(a => a.digest === digest)) return fail('This call has ended.',409)
    if (attempts.some(a => a.from === role && time - a.at < 5000)) return fail('Wait a few seconds before calling again.',429)
    ride.callAttempts = [...attempts.slice(-15), {from:role, at:time, digest}]
    ride.call = {id:callId, from:role, offer:sdp, answered:false, expiresAt:Math.min(ride.expiresAt ?? Infinity,time + 45_000)}
    return
  }
  if (!call && op === 'end') return reply({})
  if (call?.id !== callId) return fail('This call is no longer available.',409)
  if (op === 'end') {
    delete ride.call
    return
  }
  if (op === 'answer') {
    if (call.from === role) return fail('Only the other person can answer.',409)
    if (call.answered) return call.answer === sdp ? retry() : fail('This call was already answered.',409)
    call.answer = sdp
    call.answered = true
  } else {
    if (!call.answered) return fail('This call has not been answered.',409)
    // Both peers already have the descriptions once audio connects.
    delete call.offer
    delete call.answer
  }
  call.expiresAt = Math.min(ride.expiresAt ?? Infinity,time + 90_000)
}

function readyRepeats(snapshot,time,profile) {
  return dueRepeats(snapshot,time,profile)
    .filter(s=>!changingRider(snapshot,s.profile,time) && !guestBlocked(snapshot.office,s.profile))
}

async function runRepeats(snapshot,due,time,accounts,read) {
  const activeRider=accounts.repeatAccessFor ? await accounts.repeatAccessFor(due.map(s=>s.profile))
    : accounts.repeatAccess??accounts.activeRider
  return advanceRepeats({snapshot,due,time,activeRider,bookedEarnings,ratingSummary,
    history:(owner,profile)=>matchingRides(read,{action:'riderHistory',owner,profile},snapshot)})
}

// A timer is a hint, never permission to dispatch a specific request. A
// concurrent driver poll, cancellation or second delivery can win this write.
export function makeDispatchWorker({read,write,accounts,push,background,now=Date.now,enqueue}) {
  return async function wake() {
    const tasks=[]
    const notify=makeRideNotifier({accounts,push,background:background??(job=>tasks.push(job)),now})
    for(let attempt=0;attempt<6;attempt++) {
      const snapshot=await read(true,{action:'list'})
      const time=now(),{rides}=snapshot
      let changed=expireBuses(snapshot.office,time)
      const before=rides.length
      const due=readyRepeats(snapshot,time)
      if(due.length && await runRepeats(snapshot,due,time,accounts,read))changed=true
      const batch=[]
      if(notify) {
        const waiting=rides.filter(r=>r.status==='searching' && isLiveRide(r,time) &&
          !pendingOffer(r,time) && !reservedNext(r,time) && (r.nextRide || r.deferredAlert))
        if((waiting.length || rides.length>before) && accounts?.offerDrivers)
          refreshPresence(snapshot,await accounts.offerDrivers(),time)
        for(const ride of waiting) {
          if(ride.nextRide) {
            delete ride.nextRide
            ride.deferredAlert={at:time}
          }
          if(!requestDue(snapshot,ride,time))continue
          delete ride.manualOffer
          batch.push(prepareRequest(snapshot,ride,time))
          changed=true
        }
        for(const ride of rides.slice(before))batch.push(prepareRequest(snapshot,ride,time))
      }
      if(changed && !await write(rides,snapshot.version,snapshot))continue
      if(batch.length)await notify(snapshot,batch)
      // A previous trip can still be active or the rider may be temporarily
      // suspended. Retry those series slowly, and drain full batches promptly.
      const next=nextDispatchAt(snapshot,time,!!notify,rides.length-before>=5?1000:undefined)
      await Promise.all([...tasks,...(next==null || !enqueue ? [] : [enqueue(next)])])
      return
    }
    throw new Error('Dispatch changed during scheduled processing')
  }
}

// One small, private queue with compare-and-swap. A stale write has to re-read and
// re-check all transitions, so two drivers cannot successfully claim the same trip.
export function makeDispatch({read:load, write:save, bindDues, enqueue, accounts, sourceSalt, incidentArchive, reviewEnv, reviewFetch, now = Date.now, push, background = waitUntil}) {
  const notify=makeRideNotifier({accounts,push,background,now})
  async function schedule(snapshot) {
    if(!enqueue || !snapshot || snapshot.archived)return
    try {
      const next=nextDispatchAt(snapshot,now(),!!notify)
      if(next!=null)await enqueue(next)
    } catch(error) {
      // A successful payment or booking must never appear to have failed.
      // Future catalog loads and commits repair failed timer submissions.
      console.warn('Dispatch scheduling unavailable',error?.name)
    }
  }
  async function read(...args) {
    const snapshot=await load(...args)
    // Include overdue ticket credits even on the first wallet read after
    // an outage. The next conditional write persists these same credits.
    expireBuses(snapshot.office,now())
    return snapshot
  }
  async function commit(rides,version,snapshot) {
    const ok=await save(rides,version,snapshot)
    if(ok)await schedule(snapshot?.duesRoot??snapshot)
    return ok
  }
  const protect=protectDriver(read,commit,now)
  // Every assignment path uses the same pass, earnings, rating, contact
  // reset, PIN and cancellation rules, in the same queue write.
  async function assign(snapshot,ride,owner,driver,time,mode,paired=false) {
    // Matched bookings share a driver and move through pickup in one
    // conditional write. Each retains its own payment, history and end OTP.
    const peer=!paired && poolMate(snapshot,ride)
    if(peer)await assign(snapshot,peer,owner,driver,time,mode,true)
    delete ride.counters
    const score=await scoreFor(read,{action:'driverHistory',owner},snapshot)
    if(ride.driverHash)reopenSearch(ride,time,true)
    if(score)ride.driverScore=score
    startAssignment(snapshot,ride,owner)
    Object.assign(ride,withPass(ride,snapshot.office,owner,time))
    ride.driverHash=owner
    delete ride.offerDeadlines
    delete ride.searchStartedAt
    delete ride.deferredAlert
    ride.driver={name:driver.name,car:driver.car,plate:driver.plate,vehicle:driver.vehicle}
    ride.status='accepted'
    ride.acceptedAt=time
    if(mode==='direct')ride.assignedByAdmin=true
    if(mode==='offer')ride.adminOfferAccepted=true
    if(ride.cancellationTerms)ride.feeStartsAt=time+graceMs
    ride.expiresAt=Math.max(ride.plan.when??time,time)+6*hour
  }

  // Commit the shift change in the same queue as assignments. Recheck the
  // session and other devices on every retry before the browser signs out.
  async function closeDriverSession(body,request) {
    for(let attempt=0;attempt<6;attempt++) {
      const auth=await accounts.authorize('driver',body,request)
      if(auth instanceof Response)return auth
      const snapshot=await read(true,{action:'list'})
      const time=now()
      if(snapshot.rides.some(r=>r.driverHash===auth.owner && isLiveRide(r,time)))
        return fail('Finish your current ride before signing out.',409)
      if(!setAvailability(snapshot,auth,time,false,{signingOut:true}))return fail('Sign in again.',401)
      if(await commit(snapshot.rides,snapshot.version,snapshot))return
    }
    return fail('Dispatch changed. Try signing out again.',409)
  }

  return async function dispatch(request) {
    if (request.method !== 'POST') return fail('Use POST.',405)
    if (!request.headers.get('content-type')?.startsWith('application/json')) return fail('Expected JSON.',415)
    // Browser logins use host-only cookies. Do not allow a different site
    // (including a sibling subdomain) to start or change a session.
    const site=request.headers.get('sec-fetch-site')
    const origin=request.headers.get('origin')
    if ((site && !['same-origin','none'].includes(site)) ||
        (origin && site!=='same-origin' && origin!==new URL(request.url).origin)) return fail('Open Roam to continue.',403)
    const text = await request.text()
    if (text.length > maxDocumentBody) return fail('Request too large.',413)
    let body
    try { body = JSON.parse(text) } catch {
      return text.length > 6000 ? fail('Request too large.',413) : fail('Invalid request.')
    }
    const {action, token, key, id} = body ?? {}
    const sharing = action === 'contactDriver' || action === 'contactRider'
    const signalling = action === 'callDriver' || action === 'callRider'
    const alerts = action === 'alertsRider' || action === 'alertsDriver'
    const fromAlert = action === 'alertCall' || action === 'alertState'
    const evidenceUpload=action==='uploadDocument' || action==='reportIncident'
    if (!evidenceUpload && text.length>maxSdp+6000) return fail('Request too large.',413)
    if (documentActions.includes(action)) {
      if (action!=='uploadDocument' && text.length>6000) return fail('Request too large.',413)
      try {return await accounts.documents(body,request)}
      catch {return fail('Document service unavailable. Refresh your status before retrying.',503)}
    }
    if (!evidenceUpload && text.length > (action==='saveCategory'?20000:6000) && !(signalling && ['offer','answer'].includes(body.op)) && !(action === 'alertCall' && body.op === 'answer')) return fail('Request too large.',413)
    if(shiftActions.includes(action)) {
      try {return await handleShifts({body,request,accounts,read,write:commit,now,fail,reply})}
      catch {return fail('Shift scheduling is unavailable. Refresh your schedule before retrying.',503)}
    }
    if(serviceActions.includes(action)) {
      try {return await handleServices({body,request,accounts,read,write:commit,now,fail,reply})}
      catch {return fail('Service unavailable. Refresh your requests before trying again.',503)}
    }
    if(busActions.includes(action)) {
      try {return await handleBus({body,request,accounts,read,write:commit,now,fail,reply,matchingRides})}
      catch {return fail('Bus service unavailable. Refresh your trips before retrying.',503)}
    }
    if (action === 'pushKey') return reply({publicKey:push?.publicKey ?? null})
    if (action==='rideAlerts' || action==='rideAlertState') {
      try {
        if(action==='rideAlerts')return accounts?.rideAlerts ? await accounts.rideAlerts(body,request,!!push) : fail('Sign in as a driver.',401)
        return reply(notify ? await rideAlertState(body,accounts,read,now) : {available:false})
      } catch {return fail('Ride alerts are temporarily unavailable.',503)}
    }
    if (action==='bulletin') {
      try {
        const snapshot=await read(false,{action:'list'})
        const time=now()
        return reply({...readBulletin(snapshot.office,body.audience,time),now:time})
      } catch {return fail('Notices are unavailable.',503)}
    }
    if (action === 'catalog') {
      try {
        const snapshot=await load(false,{action:'list'})
        await schedule(snapshot)
        return reply({catalog:normalizeCatalog(snapshot.catalog)})
      } catch {
        return fail('Ride categories are unavailable. Please retry shortly.',503)
      }
    }
    if (fromAlert && (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || !['driver','rider'].includes(body.role)
      || typeof body.notice !== 'string' || !/^[a-f0-9]{32}$/.test(body.notice))) return fail('Invalid call alert.')
    if (action === 'alertCall' && (!validToken(body.instance) || !['read','answer','keep','end'].includes(body.op))) return fail('Invalid call action.')
    const adminRide=action==='adminEndOtp' || action==='adminFinish'
    const management=action==='adminAccounts' || action==='setSuspension' || action==='adminRegisterDriver'
    const walletAdmin=action==='adminWallet' || action==='adminCreditWallet'
    const catalogEdit=['saveCategory','saveRules','saveCategoryPrograms'].includes(action)
    const liveAdmin=liveActions.includes(action)
    const company=adminIncidentActions.includes(action) || adminRewardActions.includes(action) || liveAdmin || management || walletAdmin || adminRide || catalogEdit || companyActions.includes(action)
    const officeAction=company || driverOfficeActions.includes(action) || riderOfficeActions.includes(action)
    const ip = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]
    const isDriver = driverIncidentActions.includes(action) || driverRewardActions.includes(action) || driverActions.includes(action) || driverOfficeActions.includes(action)
    const accountAction=accountActions.includes(action)
    const riderAccount=!company && !isDriver && !fromAlert && action!=='followTrip'
      && (body?.riderId!==undefined || body?.riderKey!==undefined)
    const byProfile=riderProfileActions.includes(action)
    if (!accountAction && !company && action!=='alertState' && !validToken(token)) return fail('Invalid session.',401)
    if (!accountAction && !officeAction && !isDriver && !alerts && !fromAlert && ![...splitRiderActions,'nearbyDrivers','findPools','takeCounter','declineCounter','repeatBookings','cancelRepeat',...riderRouteActions,'decideMeter','create','status','cancel','cancelQuote','wallet','riderHistory','cashTopUpStatus','requestCashTopUp','rate','messageRider','callRider','contactRider','shareTrip','followTrip','endOtp'].includes(action)) return fail('Unknown action.')
    if (action === 'create' && body.historyToken !== undefined && !validToken(body.historyToken)) return fail('Invalid history session.',401)
    let identity
    const write=async(rides,version,snapshot)=>{
      if(company) {
        const book=(snapshot.duesRoot??snapshot).office??={cases:[],payments:[]}
        audit(book,body,now(),identity)
      }
      // A newly triggered pause and the payment that caused it must win
      // the same conditional write as any simultaneous ride acceptance.
      if(action==='saveDuesLimit' && body.revision===0 && snapshot.archives?.length &&
        bindDues && !await bindDues(snapshot.archives))return false
      if((snapshot.duesRoot??snapshot).office?.duesPolicy?.limitCents!=null)
        await refreshDues(snapshot,body,read,now(),withdrawDuesOffers)
      return commit(rides,version,snapshot)
    }
    try {
      // Custom categories come from the live fleet. For admin registrations
      // the directory calls this only after verifying the owner's session.
      const driverCatalog=async()=>Number.isInteger(body.driver?.vehicle) && body.driver.vehicle>=defaultCatalog.categories.length
        ? (await read(false,{action:'list'})).catalog : undefined
      if (liveAdmin) {
        if(!accounts.dispatchDrivers)return fail('Sign in to Roam Admin.',401)
        return await manageDispatch({body,request,accounts,read,write,now,assign,notify,fail,reply})
      }
      const reservedBusPlate=async plate=>busPlateTaken((await read(false,{action:'list'})).office,plate,now())
      if (management) return await accounts.manage(body,request,driverCatalog,reservedBusPlate,protect)
      if (walletAdmin) return await adminWallet(body,()=>accounts.walletRecipient(body,request),read,write,now)
      if (accountAction) {
        if(action==='logoutDriver' && body.sessionAvailability===true) {
          const error=await closeDriverSession(body,request)
          if(error)return error
        }
        const catalog=action==='registerDriver'||action==='addVehicle'||action==='updateDriver' ? await driverCatalog() : undefined
        const result=await accounts.handle(body,ip,async owner=>{
          const {rides}=await read(false,{action:'list'})
          return rides.some(r=>r.driverHash===owner && ongoing(r.status) && isLiveRide(r,now()))
        },async ({profile,owner})=>{
          const {rides}=await read(false,{action:'list'})
          return rides.find(r=>isLiveRide(r,now())
            && (r.historyOwner ? r.historyOwner===profile : r.owner===owner))
        },request,catalog,reservedBusPlate,protect,async profile=>{
          const {office}=await read(false,{action:'list'})
          return !!(office?.businesses?.some(s=>s.manager===profile) ||
            office?.merchantApplications?.some(a=>a.profile===profile))
        })
        // A refused resume discards the local handle. Its old shift must
        // not become assignable again when the suspension expires.
        if(action==='resumeDriver' && result.status===403) {
          const error=await closeDriverSession(body,request)
          if(error)return error
        }
        return result
      }
      // The rider session and trip nonce are different credentials. Never
      // accept the public account ID alone as proof of wallet ownership.
      if (riderAccount && ((byProfile && token!==body.riderId) ||
        (action==='create' && body.historyToken!==undefined && body.historyToken!==body.riderId))) {
        return fail('This ride belongs to another profile.',403)
      }
      identity = await (company || isDriver ? accounts.authorize(company?'admin':'driver',body,request)
        : riderAccount ? accounts.authorize('rider',{action,token:body.riderId,key:body.riderKey},request) : undefined)
      if (company || isDriver || riderAccount) {
        if (identity instanceof Response) return identity
        if (!identity || (isDriver && !validToken(identity.owner))
          || (riderAccount && (!validToken(identity.owner) || !validToken(identity.profile)))) return fail('Sign in again.',401)
      } else if ((byProfile || action==='create') && accounts.claimed &&
        await accounts.claimed(action==='create' ? body.historyToken ?? token : token)) {
        return fail('These guest rides are linked to a rider account. Sign in to continue.',401)
      }
    } catch {
      return fail('The account service is temporarily unavailable. Try again shortly.',503)
    }
    // Check restrictions on every use of an existing session. Active rides
    // retain status, contact, safety, completion and payment capabilities.
    if (driverIncidentActions.includes(action) || adminIncidentActions.includes(action))
      return handleIncidents({body,identity,read,write,now,archive:incidentArchive})
    if (isDriver && identity?.driver?.busOnly) return fail('Open Bus departures to manage your assigned buses.',403)
    const restricted = () => fail('This account is suspended. Contact Roam support.',403)
    if (identity?.suspended && [...splitRiderActions,'nearbyDrivers','findPools','acceptNext','counterFare','takeCounter','create','accept','reject','requestTopUp','tipDriver','requestCashTopUp','requestPayout','presence'].includes(action)) return restricted()
    // Use the registered profile for offers and assignments. A stale page
    // cannot choose a different driver, plate or vehicle on acceptance.
    const driver = identity?.driver ?? body.driver
    const vehicle = identity?.driver?.vehicle ?? body.vehicle
    const present = isDriver ? driverView : riderView
    const owner = isDriver || (riderAccount && byProfile) ? identity.owner
      : riderAccount ? hash('account-ride:'+identity.owner+':'+token) : hash('rider:' + token)
    const profile = riderAccount ? identity.profile : hash('history:' + token)
    const inRiderHistory = r => r.historyOwner ? r.historyOwner === profile : r.owner === owner
    const targetId = ['create','cancel','cancelQuote','status'].includes(action) ? hash('trip:' + (riderAccount?owner:token)).slice(0,24)
      : ['findPools','driverOffline','setDriverAvailability','list','wallet','riderHistory','driverHistory','followTrip','repeatBookings','cancelRepeat'].includes(action) ? undefined : id
    try {
      // Older clients may still offer a transfer on a receipt. A closed
      // trip is read-only for tipping, including retries from those clients.
      if (action==='tipDriver') return fail('Choose a tip before requesting your ride.',riderAccount ? 409 : 403)
      if (action==='requestTopUp' && !riderAccount) return fail('Sign in to top up by transfer.',403)
      if ((action==='repeatBookings'||action==='cancelRepeat') && !riderAccount) return fail('Sign in to manage repeat bookings.',403)
      if (splitRiderActions.includes(action) || splitDriverActions.includes(action))
        return await handleSplit({body,owner,profile,identity,riderAccount,read,write,now,matchingRides,fail,reply,riderView,driverView})
      if(action==='nearbyDrivers') {
        const snapshot=await read(false,{action:'list'})
        if(guestBlocked(snapshot.office,profile) || guestBlocked(snapshot.office,owner))return restricted()
        return await nearbyDrivers({snapshot,body,owner,profile,accounts,now,fail,reply})
      }
      if(action==='findPools' && !riderAccount)return fail('Sign in to browse carpools.',403)
      if (catalogEdit) return await editCategory(body,read,write)
      if (adminRide) return await adminCompletion(body,read,write,now,accounts,notify)
      if (driverRewardActions.includes(action) || adminRewardActions.includes(action))
        return await handleDriverRewards({body,identity,read,write,now,reply,fail})
      if (officeAction) return await handleOffice({body,owner,profile,read,write,now,reviewEnv,reviewFetch,riderAccount,suspended:identity?.suspended,riderName:identity?.name,accountActivity:identity?.accountActivity,pendingDocuments:identity?.pendingDocuments,staffRole:identity?.staffRole,activeRider:accounts.activeRider,registeredRider:accounts.registeredRider,driver:identity?.driver})
      // Polling stays read-only unless this driver has a new offer. Re-read
      // with a version before reserving all new deadlines in a single write.
      let recordOffers = false, dispatchedBatch = false
      // A concurrent start can lose five writes before observing the PIN lock.
      for (let attempt=0; attempt < 6; attempt++) {
        // A concurrent login can add another active shift between an
        // offline decision and its retry. Include it in the confirmed stop.
        if(attempt && action==='setDriverAvailability') {
          identity=await accounts.authorize('driver',body,request)
          if(identity instanceof Response)return identity
          if(identity?.owner!==owner)return fail('Sign in again.',401)
        }
        const queryAction = action === 'wallet' ? 'riderHistory' : action
        let delivery,reopened
        const snapshot = await read(recordOffers || (!readOnly.includes(action) && !(fromAlert && body.op === 'read')), {action:queryAction,id:targetId,owner,profile})
        if(riderAccount && (action==='create' || action==='takeCounter')) {
          const error=await riderBookingError({snapshot,identity,body,request,accounts,time:now(),fail})
          if(error)return error
        }
        // The queue version must predate the account check. Vehicle edits
        // and suspensions reserve this driver in that same queue before
        // writing the directory. Every lost queue write repeats both checks.
        if(['accept','acceptNext','counterFare'].includes(action) && duesPaused(snapshot.office,owner))
          return fail('New rides are paused. Clear your full Due to Roam balance to resume.',403)
        if(['accept','acceptNext','counterFare'].includes(action) && identity?.driver) {
          if(changingDriver(snapshot,owner,now()))return fail('Driver details are changing. Refresh the offer.',409)
          const latest=await accounts.authorize('driver',body,request)
          if(latest instanceof Response)return latest
          if(latest.suspended)return restricted()
          if(latest.owner!==owner || ['name','plate','car','vehicle'].some(k=>latest.driver?.[k]!==driver[k]))
            return fail('Your vehicle changed. Refresh your requests.',409)
          identity=latest
        }
        const catalog=action==='create' ? normalizeCatalog(snapshot.catalog) : snapshot.catalog ?? defaultCatalog
        const time = now()
        const rides = snapshot.rides
        // Retire the old cutoff only for started trips that are still live during
        // the upgrade. Persist once on the next queue poll or normal write.
        // History pages combine multiple archives and must stay read-only.
        const legacyTrips=rides.filter(r=>r.status==='riding' && r.expiresAt>time)
        if(legacyTrips.length) {
          const polling=action==='list' || action==='status'
          if(polling && !recordOffers) {recordOffers=true;continue}
          for(const trip of legacyTrips)delete trip.expiresAt
          if(polling) {
            await write(rides,snapshot.version,snapshot)
            continue
          }
        }
        if(body.includeScore===true && (action==='list' || action==='status'))restoreLiveScores(snapshot,isDriver)
        let reviewedScore
        const receiptView=r=>present(r.fare?.paidAt ? withTips([r],snapshot.office)[0] : r,time)
        async function updatedReceipt(r) {
          const result=receiptView(r)
          if(body.includeScore===true && r.status==='completed' && r.driverHash && r.owner) {
            try {
              result[isDriver?'riderScore':'driverScore']=reviewedScore ?? await scoreFor(read,counterpartQuery(r,isDriver),snapshot)
            } catch { /* A history read failure cannot undo a saved review or payment. */ }
          }
          return result
        }
        for (const r of rides) {
          if (!closed(r) && !isLiveRide(r,time)) {
            r.cancellation = cancellation(r,'expiry')
            r.status = 'expired'
          }
          if (r.status === 'expired') {
            r.expiresAt=expiredRideTime(r)
            clearCoordination(r)
          }
          if (r.driverPosition && (!ongoing(r.status) || !freshFix(r.driverPosition,time))) {
            delete r.driverPosition
            delete r.adminPositionAt
          }
          if(r.nextRide && !reservedNext(r,time)) {
            delete r.nextRide
            // An expired reservation invalidated the original push. Claim
            // the replacement once on the next dispatch poll.
            if(notify && r.status==='searching')r.deferredAlert={at:time}
          }
          if(r.manualOffer && !pendingOffer(r,time))delete r.manualOffer
          if (r.tripShare?.expiresAt <= time) revokeShare(r)
          if (r.tripShare?.position && (!ongoing(r.status) || time - r.tripShare.position.at >= minute)) delete r.tripShare.position
          if (r.call?.expiresAt <= time) delete r.call
        }
        // Reconcile stale GPS positions and proposals with the latest
        // active drivers before matching, alerting or displaying offers.
        const polling=action==='list' || action==='status'
        const reviewOffers=polling && rides.some(r=>(action==='list' || r.owner===owner) && pendingOffer(r,time))
        const reviewNext=polling && rides.some(r=>reservedNext(r,time))
        const bids=polling || ['counterFare','declineCounter','takeCounter'].includes(action)
          ? rides.filter(r=>r.status==='searching' && r.counters?.length &&
            (action==='list' || (action==='status' ? r.owner===owner : r.id===id))) : []
        const matching=snapshot.office?.available?.length && (polling ||
          ['create','accept','reject','acceptNext','counterFare','takeCounter','declineCounter','cancel','repeatBookings'].includes(action))
        if(accounts?.offerDrivers && (matching || reviewOffers || reviewNext || bids.length)) {
          // Reuse the session lookup on read-only polls, recheck against a
          // fresh directory before committing a change or retrying a write.
          const directory=!recordOffers && identity?.offerDrivers ? identity.offerDrivers() : await accounts.offerDrivers()
          refreshPresence(snapshot,directory,time)
          const released=reviewOffers ? releaseInvalidOffers(snapshot,directory,time) : []
          if(reviewNext)released.push(...releaseInvalidNext(snapshot,directory,time))
          const stale=bids.length && pruneCounters(snapshot,bids,directory,time,bookedEarnings,withPass)
          if(released.length || (polling && stale)) {
            if(!recordOffers) {recordOffers=true;continue}
            const events=notify && released.filter(r=>r.status==='searching').map(r=>prepareRequest(snapshot,r,time))
            if(await write(rides,snapshot.version,snapshot))await notify?.(snapshot,events)
            continue
          }
        }
        if(notify && ['status','list','repeatBookings'].includes(action)) {
          // A private offer temporarily pauses public dispatch. Keep the
          // handoff pending until it expires or is withdrawn.
          const due=rides.filter(r=>r.status==='searching' && r.deferredAlert &&
            !pendingOffer(r,time) && !reservedNext(r,time) && requestDue(snapshot,r,time))
          if(due.length) {
            if(!recordOffers) {recordOffers=true;continue}
            const batch=due.map(r=>prepareRequest(snapshot,r,time))
            if(await write(rides,snapshot.version,snapshot))await notify(snapshot,batch)
            continue
          }
        }
        if(action==='findPools')return findPools(snapshot,body,profile,time,fail,reply)
        if (action==='cancelRepeat') {
          const error=cancelRepeat(snapshot,profile,body,fail)
          if(error)return error
          if(await write(rides,snapshot.version,snapshot))return reply(repeatView(snapshot,profile,time))
          continue
        }
        if (action==='repeatBookings' || (action==='list' && !dispatchedBatch && !identity.suspended && !body.tripOnly) ||
            (action==='create' && riderAccount && !rides.some(r=>r.owner===owner))) {
          const due=readyRepeats(snapshot,time,action==='list'?undefined:profile)
          if (due.length) {
            if(!recordOffers && readOnly.includes(action)) {
              recordOffers=true
              continue
            }
            const before=rides.length
            const changed=await runRepeats(snapshot,due,time,accounts,read)
            if(changed) {
              const batch=notify && rides.slice(before).map(r=>prepareRequest(snapshot,r,time))
              if(!await write(rides,snapshot.version,snapshot))continue
              await notify?.(snapshot,batch)
            }
            if(changed && action!=='repeatBookings') {
              dispatchedBatch=true
              continue
            }
          }
          if(action==='repeatBookings')return reply(repeatView(snapshot,profile,time))
        }
        if (action === 'followTrip') return followTrip(rides,token,time)
        // An alert grants no ride access. Its random, single-call reference and
        // the enrolled browser's separate secret are both required to answer.
        if (fromAlert) {
          const {role, notice, op} = body
          const target = rides.find(r => r.id === id && ongoing(r.status) && r.call?.notice === notice
            && r.call.from !== role && r.alerts?.[role]?.deviceHash === r.call.deviceHash)
          if (action === 'alertState') return reply({ringing:!!target && !target.call.answered})
          // A second copy of the same notification must not hang up the
          // connection already answered in another tab on this device.
          const instance = hash('call-window:'+body.instance)
          if (!target || target.call.deviceHash !== hash('call-device:'+token)
            || (target.call.answered && target.call.alertWindow !== instance)) return fail('This call is no longer available.',404)
          const result = () => reply({call:callView(target,role), name:role === 'driver' ? target.riderName : target.driver?.name})
          if (op === 'read') return result()
          const response = signalCall(target,role,body,time)
          if (response) return response
          if (op === 'answer') target.call.alertWindow = instance
          if (await write(rides,snapshot.version,snapshot)) return result()
          continue
        }
        if (queryAction === 'riderHistory' || queryAction === 'driverHistory') {
          const records=isDriver ? driverRecords(rides,owner) : rides.filter(inRiderHistory)
          const receipt = body.detailsId && action!=='wallet' && records.find(r => r.id === body.detailsId && r.status === 'completed')
          const counterpartScore = receipt && receipt.driverHash && receipt.owner
            ? await scoreFor(read,counterpartQuery(receipt,isDriver)) : undefined
          if(action!=='wallet' && body.scoresOnly===true) return reply({
            [isDriver?'ratingSummary':'riderRatingSummary']:ratingSummary(records,isDriver?'rating':'riderRating'),
            // The selected completed receipt belongs to this account. Return
            // only the stars the caller submitted, never the other review.
            submittedRating:receipt?.[isDriver?'riderRating':'rating'],
            counterpartScore,
          })
          const owned = isDriver ? withTips(records,snapshot.office) : withRewards(withCases(records,snapshot.office),rides,profile)
          const wallet = isDriver ? undefined : walletState(owned,time,snapshot.office?.topUps,profile)
          const checkout=action==='wallet'&&body.checkout===true
          if (checkout && body.vehicle!==undefined && !okVehicle(body.vehicle,catalog)) return fail('Choose a valid ride category.')
          const rewards=!riderAccount ? undefined : checkout
            ? rewardOffer(rulesForCategory(catalog,body.vehicle),profile,owned,time)
            : referralOverview(catalog,profile,owned,time)
          const riderPass=riderAccount ? riderPassView(snapshot.office,profile,catalog.rules,time) : undefined
          if (wallet) {
            if (riderPass) wallet.riderPass=riderPass
            const {pendingFeeCents,pendingPenaltyCents,welcomeEligible} = checkoutState(owned,time)
            if (pendingFeeCents) wallet.pendingFeeCents = pendingFeeCents
            if (pendingPenaltyCents) wallet.pendingPenaltyCents = pendingPenaltyCents
            if (action === 'wallet') {
              const favourites=body.checkout===true&&snapshot.office?.driverFavourites?.some(f=>f.profile===profile)
              return reply(body.checkout === true ? {...wallet,welcomeEligible,rewards,...(favourites && {favourites:true})} : wallet)
            }
          }
          const history = owned.filter(closed)
            .reverse().sort((a,b) => b.expiresAt - a.expiresAt)
          let transfers
          if(!isDriver && !body.cursor) {
            const profileTransfers=transferView(snapshot.office,profile,time)
            if (riderAccount) {
              const credits=owned.filter(r=>r.status==='referral').sort((a,b)=>b.createdAt-a.createdAt)
              if (credits.length) profileTransfers.referralCredits=credits
              if (rewards) profileTransfers.rewards=rewards
              if (riderPass) profileTransfers.riderPass=riderPass
            }
            const refunds=profileTransfers.topUps?.filter(t=>t.method==='refund')
            transfers=riderAccount ? profileTransfers : refunds?.length ? {topUps:refunds} : undefined
          }
          return historyPage(history, body.cursor, isDriver, r=>present(r,time), counterpartScore, body.walletOnly === true, wallet,
            transfers)
        }
        const assignedToMe=r=>r.driverHash===owner && ongoing(r.status)
        const current = (action==='list' && body.previousId && rides.find(r=>r.id===body.previousId && assignedToMe(r))) ||
          rides.find(assignedToMe)
        const shift=isDriver && driverShift(snapshot,identity,time)
        const deliveryDuty=isDriver && onDelivery(snapshot,owner)
        const busDuty=isDriver && onBusDuty(snapshot,owner,driver?.plate)
        const busVehicleBusy=busDuty && !onBusDuty(snapshot,owner)
        if(busDuty && ['accept','counterFare','acceptNext'].includes(action))
          return fail(busVehicleBusy?'This vehicle is on a bus trip. Switch vehicles before accepting a ride.':
            'Complete the bus departure before accepting a ride.',409)
        if (action==='setDriverAvailability') {
          if(typeof body.online!=='boolean')return fail('Choose online or offline.')
          if(identity.suspended && body.online)return restricted()
          if(current)return fail('Finish your current ride before changing availability.',409)
          if(body.online && body.expectedPlate!==undefined && body.expectedPlate!==driver?.plate)
            return fail('Your vehicle changed. Refresh the driver dashboard.',409)
          if(!setAvailability(snapshot,identity,time,body.online))return fail('Sign in again.',401)
          if(await write(rides,snapshot.version,snapshot))return reply({online:body.online})
          continue
        }
        if (shift?.online===false && !current && ['accept','reject','counterFare','presence'].includes(action))
          return fail('You’re offline. Go online to receive requests.',409)
        if (action==='driverOffline') {
          if(!updateOnline(snapshot,identity,body.onlineInstance,time,false))return reply({ok:true})
          if(await write(rides,snapshot.version,snapshot))return reply({ok:true})
          continue
        }
        if (action==='presence') {
          if(busDuty)return reply({ok:true})
          const book=snapshot.office??={payments:[],cases:[]}
          // A delayed GPS check-in from before assignment must not restore
          // customer visibility after the trip without a fresh opt-in.
          const presence=current ? {...body,riderMap:false} : body
          const session=identity.sessionHash && sessionId(identity.sessionHash)
          if(!updatePresence(book,owner,driver,presence,time,session))return fail('Check your matching preferences and location.')
          if(await write(rides,snapshot.version,snapshot))return reply({ok:true})
          continue
        }
        if (action === 'list') {
          if (identity.suspended && !current) return restricted()
          if (!okVehicle(vehicle,catalog)) return fail('Choose a valid vehicle type.')
          const previous = body.previousId && (!current || current.previousTripId===body.previousId ||
            current.pool?.peer===body.previousId) ? rides.find(r=>r.id===body.previousId
            && r.driverHash===owner && r.status==='completed') : undefined
          const reassigned=!current && body.previousId && rides.some(r=>r.id===body.previousId &&
            r.previousDrivers?.some(d=>d.driverHash===owner && d.reassigned))
          // A background or rider-mode refresh does not end availability.
          // A history-only login must never start it or reserve offer timers.
          const offline=shift?.online===false
          const heartbeat=!current && !body.tripOnly && !offline &&
            (body.expectedPlate===undefined || body.expectedPlate===driver?.plate) &&
            (body.sessionAvailability===true ? setAvailability(snapshot,identity,time)
              : !body.countOnly && updateOnline(snapshot,identity,body.onlineInstance,time,true))
          const queued=rides.find(r=>reservedNext(r,time)?.owner===owner)
          const peer=current && poolMate(snapshot,current)
          const browseNext=body.includeNext===true && !identity.suspended && current?.status==='riding' &&
            body.previousId===current.id && !queued && !body.countOnly && !body.tripOnly
          const dues=duesStatus(snapshot.office,owner)
          const eligible = dues?.paused || busDuty || (current && !browseNext) || body.tripOnly===true || offline ? [] : rides.filter(r=>{
            if(reservedNext(r,time) || (browseNext && !nextEligible(current,r,time)))return false
            if(pendingOffer(r,time))return canReceiveOffer(snapshot,r,owner,driver,time)
            return r.status === 'searching' && r.plan.vehicle === vehicle && !r.rejectedBy?.includes(owner)
              && !airportRestricted(r.plan,r.category) && canMatch(snapshot,r,owner,time) && poolEligible(snapshot,r,owner,time)
              && (searchesContinuously(r) || (r.offerDeadlines?.[owner] ?? r.expiresAt)>time)
          })
          // Rider mode shows only a badge. Start the clock on first delivery
          // to the driver's inbox, using the account across sessions and tabs.
          const inbox = body.countOnly===true ? [] : eligible
          const fresh = inbox.filter(r=>!pendingOffer(r,time) && r.offerDeadlines?.[owner]===undefined)
          if (fresh.length || heartbeat) {
            if (!recordOffers) {
              recordOffers = true
              continue
            }
            for (const request of fresh) {
              const acceptanceWindow=driverOfferSeconds(request)*1000
              request.offerDeadlines ??= {}
              request.offerDeadlines[owner] = searchesContinuously(request) ? time+acceptanceWindow
                : Math.min(time+acceptanceWindow,request.expiresAt)
            }
            if (!await write(rides,snapshot.version,snapshot)) continue
          }
          const sentAt = now()
          return reply({
            ...(dues && {duesStatus:dues}),
            rides: inbox.flatMap(r=>{
              const targeted=pendingOffer(r,time)
              if(targeted) {
                if(targeted.expiresAt<=sentAt)return []
                const preview=withPass(proposedRide(r),snapshot.office,owner,sentAt)
                return [offer(preview,{manualOfferId:targeted.id,offerRound:0,acceptBy:targeted.expiresAt,...poolPreview(snapshot,r,owner,sentAt,withPass)},owner,sentAt)]
              }
              const window=offerWindow(r,owner,sentAt)
              return window.acceptBy>sentAt ? [offer(withPass(r,snapshot.office,owner,sentAt),{...window,...poolPreview(snapshot,r,owner,sentAt,withPass)},owner,sentAt)] : []
            }),
            ...(inbox.length && {now:sentAt}),
            ...(body.countOnly===true && {offerCount:eligible.length}),
            ...(body.sessionAvailability===true && {online:!!current || (!offline && (!body.tripOnly || !!shift))}),
            ...(snapshot.office?.serviceOrders?.length && {deliveryCount:snapshot.office.serviceOrders.filter(o=>
              o.driverHash===owner && ['assigned','collecting','delivering'].includes(o.status)).length}),
            ...(deliveryDuty && {deliveryDuty:true}),
            ...(busDuty && {busDuty:true,...(busVehicleBusy && {busVehicleBusy:true})}),
            ride: current && driverView(current,time),
            ...(peer && peer.driverHash===owner && ongoing(peer.status) && {poolRide:driverView(peer,time)}),
            ...(queued && {queuedRide:queuedView(queued,offer)}),
            completedRide: previous && await updatedReceipt(previous),
            ...(reassigned && {reassigned:true}),
            driver: identity.driver,
          })
        }
        let ride = rides.find(r => ['rate','requestCashTopUp','cashTopUpStatus'].includes(action) ? r.id === id && inRiderHistory(r) :
          isDriver ? r.id === id : r.owner === owner && (!(alerts || sharing || signalling || action==='takeCounter' || action==='declineCounter' || riderRouteActions.includes(action) || action==='decideMeter' || action === 'messageRider' || action === 'shareTrip' || action === 'endOtp') || r.id === id))
        if (action === 'create') {
          if (ride) return reply({ride:receiptView(ride)})
          if (riderAccount) {
            const active=rides.find(r=>!closed(r) && r.historyOwner===profile)
            if (active) return reply({error:'You have a ride in progress.',activeToken:active.accountRequest},409)
          }
          if (body.useWallet !== undefined && typeof body.useWallet !== 'boolean') return fail('Choose a payment option.')
          if (body.expectedWalletCents !== undefined && (!Number.isSafeInteger(body.expectedWalletCents)
            || body.expectedWalletCents < 0)) return fail('Invalid wallet amount.')
          if (body.requirePin !== undefined && typeof body.requirePin !== 'boolean') return fail('Choose whether to require a start PIN.')
          const note = body.pickupNote === undefined ? '' : singleLine(body.pickupNote, 200)
          if (note === null) return fail('Use a single line of up to 200 characters for the pickup note.')
          let guest
          if (body.guest !== undefined) {
            const name = singleLine(body.guest?.name,40)
            const phone = contactNumber(body.guest?.phone)
            if (!name || (body.guest?.phone !== undefined && !phone)) {
              return fail('Check the passenger’s first name and optional phone number.')
            }
            guest = {name,...(phone && {phone})}
          }
          if ((body.catalogRevision ?? 0)!==catalog.revision) {
            return reply({error:'Ride categories or prices changed. Review the updated fare and confirm again.',catalog},409)
          }
          const outbound = parsePlan(body.plan, time,catalog)
          if (!outbound) return fail('Check your locations, group size and pickup time. You can book up to 30 days ahead.')
          if(!supportsRoute(outbound,catalog.categories[outbound.vehicle]))
            return fail('This category is unavailable for city-to-city rides. Choose another ride type.')
          if(outbound.pickupOnly && (body.service!==undefined || body.pool!==undefined || body.bidPercent!==undefined ||
              body.repeat!==undefined || body.splitFare===true))
            return fail('Add a destination to use this booking option.')
          const invalidService=serviceError(body.service,outbound,time)
          if(invalidService)return fail(invalidService)
          const service=normalizeService(body.service,outbound,time)
          if(isRoundTrip(service) && body.expectedWaitMinutes!==undefined &&
              (!Number.isSafeInteger(body.expectedWaitMinutes) || service.reservedWaitMinutes>body.expectedWaitMinutes))
            return fail('Your return wait changed. Check your return time and confirm again.',409)
          const plan=isRoundTrip(service) ? roundTripRoute(outbound) : outbound
          if (!routePoints(plan).every(isPakistanPoint)) return fail('Choose a pickup, stops and destination in Pakistan.')
          if(!served(plan.pickup,catalog.rules))return fail('Choose a pickup within a supported service area.')
          const category={...effectiveCategory(catalog.categories[plan.vehicle],plan,catalog.rules,time)}
          if (airportRestricted(plan,category)) return fail('This category is unavailable for airport trips. Review the available ride types.')
          const bidding=body.bidPercent!==undefined
          const pooling=body.pool!==undefined
          const special=body.service!==undefined
          if([outbound.intercity,bidding,pooling,special,body.repeat!==undefined,body.splitFare===true].filter(Boolean).length>1)
            return fail('Choose one booking option at a time.')
          if(((special && !isRoundTrip(service)) || bidding || pooling) && guest)return fail('Choose a personal booking for this service.')
          if(bidding && (!validBid(body.bidPercent) || plan.when))return fail('Choose a fare from 80% to 120% for an immediate request.')
          if(pooling && !riderAccount)return fail('Sign in to book a carpool.',403)
          if(pooling && (body.requirePin || body.promoCode!==undefined))return fail('Carpools use the shared discount and separate end codes.')
          const source = ip ? hash(sourceSalt + Math.floor(time / day) + ip) : null
          if (source && rides.filter(r => r.source === source && r.createdAt > time - minute * 10).length >= 12) {
            return fail('Several rides were requested recently. Try again in a few minutes.',429)
          }
          // Continuous searches do not expire. Never make one rider's
          // admission depend on other people's unresolved bookings.
          const history = body.historyToken ?? token
          const legacyOwner = riderAccount ? identity.owner : hash('rider:' + history)
          const historyOwner = riderAccount ? profile : hash('history:' + history)
          if (guestBlocked(snapshot.office,historyOwner) || guestBlocked(snapshot.office,owner)) return restricted()
          const records = await matchingRides(read, {action:'riderHistory',
            owner:legacyOwner, profile:historyOwner}, snapshot)
          const {pendingFeeCents,pendingPenaltyCents,welcomeEligible,welcomeHeld,feeHeld} = checkoutState(records,time)
          if (welcomeHeld || feeHeld) return fail('Finish or cancel the active booking on this profile first.',409)
          if ((body.expectedPriorFeeCents ?? 0) !== pendingFeeCents) {
            return fail('Your outstanding fees changed. Review the new total and confirm again.',409)
          }
          const programs=rulesForCategory(catalog,plan.vehicle)
          const usingPass=typeof body.promoCode==='string' && body.promoCode.trim().toUpperCase()==='PASS'
          const offer = pooling ? poolOffer : usingPass ? (riderAccount && riderPassView(snapshot.office,profile,catalog.rules,time)?.offer)
            : offerFor(body.promoCode,programs)
          if (usingPass && !offer) return fail('PASS requires an active rider pass. Refresh your wallet and review the fare.',409)
          if (body.promoCode !== undefined && !offer) return fail('Enter a valid promo code.')
          if (offer && !promotionActive(offer,time)) return fail('This code is no longer available. Choose another offer or review the fare without a promo.',409)
          if (offer?.first && !welcomeEligible) return fail(offer.code+' is only available on your first ride. Check the current offers.',409)
          const base=bidding ? bidFare(plan,category,body.bidPercent) : serviceFare(plan,category,service)
          let fare = customerFare(base,offer,pendingFeeCents,pendingPenaltyCents)
          if (body.tipCents!==undefined && body.tipCents!==0) {
            const {tipCents,expectedDriverTipPercent,expectedTotalCents,expectedWalletCents}=body
            if (!validAmount(tipCents)) return fail('Enter a valid tip amount.')
            const {tipLimitCents,driverTipPercent=100}=catalog.rules ?? {}
            if (!validAmount(tipLimitCents)) return fail('Tips are currently unavailable.',409)
            if (tipCents>tipLimitCents || !Number.isInteger(driverTipPercent) || driverTipPercent<1 ||
                driverTipPercent>100 || driverTipPercent!==expectedDriverTipPercent ||
                !Number.isSafeInteger(expectedTotalCents) || !Number.isSafeInteger(expectedWalletCents)) {
              return fail('Review the updated tip limit and driver share.',409)
            }
            fare=withBookingTip(fare,tipCents,driverTipPercent)
            if (!fare.driverTipCents) return fail('Enter a valid tip amount.')
          }
          if (body.expectedTotalCents !== undefined && body.expectedTotalCents !== fare.totalCents) {
            return fail('The trip total changed. Please review the price and confirm again.',409)
          }
          ride = { id:targetId, owner, source, plan, category, status:'searching', cancellationTerms:true, legacyOwner,
            historyOwner:riderAccount || body.historyToken ? historyOwner : undefined,
            ...(riderAccount && {accountRequest:token}),
            ...(service && {service}),
            ...(offer && {routeOffer:{code:offer.code,percent:offer.percent,cap:offer.cap}}),
            ...(offer?.first && {firstPromo:true}),
            fare, earnings:bookedEarnings(plan.vehicle,fare,category),
            riderName:clean(riderAccount ? identity.name : body.riderName,40) || undefined,
            createdAt:time, searchStartedAt:time }
          // Freeze both windows when the booking is created. A catalog edit
          // cannot renumber an existing offer round or reset a countdown.
          ride.driverOfferSeconds=driverOfferSeconds(category,catalog.rules)
          if(validBid(fare.bidPercent))ride.riderCounterSeconds=riderCounterSeconds(category,catalog.rules)
          const program=await bookRewards({rules:programs,profile:riderAccount ? profile : undefined,
            guest,records,time,code:body.referralCode,resolve:accounts.referrer})
          if (program.error) return fail(program.error)
          if (program.rewards) ride.rewards=program.rewards
          mountMatch(ride,body,time)
          if(pooling) {
            const error=joinPool(snapshot,ride,body,time,fail)
            if(error)return error
          }
          const score = ratingSummary(records,'riderRating')
          if (score) ride.riderScore = score
          // Holds, releases and debits all commit on the active queue. Archive
          // updates can only add credits. A lost queue write recalculates funds.
          const {walletBalanceCents:available} = walletState(records,time,snapshot.office?.topUps,historyOwner)
          const split=prepareSplit(ride,body)
          if(split.error)return fail(split.error)
          const walletLimit=split.walletLimitCents??fare.totalCents
          const reserve = walletReservation(available, walletLimit, {forGuest:!!guest, useWallet:body.useWallet === true})
          if ((body.useWallet && (!available || (!guest && available < walletLimit)))
            || (body.expectedWalletCents !== undefined && reserve !== body.expectedWalletCents)) {
            return fail('Your wallet balance changed. Check the payment details and confirm again.',409)
          }
          if (reserve) ride.walletReservedCents = reserve
          if (note) ride.pickupNote = note
          if (guest) ride.guest = guest
          if (body.requirePin) ride.pinRequired = true
          if(body.repeat!==undefined || (riderAccount && plan.when!==null)) {
            const error=schedulePickup({snapshot,ride,body,time,profile,riderAccount,fail})
            if(error)return error
          }
          rides.push(ride)
        } else {
          if (!ride) return fail('This ride is no longer available.',404)
          if (body.syncTrip===true && ['arrive','start','stopReached'].includes(action)) {
            if (ride.driverHash!==owner) return fail('This ride is no longer assigned to you.',403)
            if (body.matchRound!==(ride.previousDrivers?.length??0) ||
                body.routeVersion!==(ride.routeVersion??0) || ride.routeChange || ride.pool ||
                (action==='stopReached' && isRoundTrip(ride.service) && body.stopNumber===ride.plan.stops.length) ||
                (action==='start' && (ride.plan.pickupOnly || ride.pinRequired || ride.category?.waitPerMinuteCents>0 || ride.service?.type==='rental' || isRoundTrip(ride.service)))) {
              return fail('The trip changed or requires an online check. Review your current ride.',409)
            }
          }
          // A delayed form submit or retry for a previous driver must never
          // send a phone number, call or chat message to their replacement.
          if (!isDriver && (action==='messageRider' || sharing || signalling) &&
              (body.matchRound??0)!==(ride.previousDrivers?.length??0)) {
            return fail('Your driver changed. Check the new assignment and try again.',409)
          }
          if (action==='cashTopUpStatus') {
            if (ride.status!=='completed' || !ride.cashTopUp) return fail('No top-up found.',404)
            return reply({ride:receiptView(ride)})
          }
          if (action === 'status') return reply({ride:await updatedReceipt(ride),...(searchesContinuously(ride) && {now:time})})
          if (action==='acceptNext'||action==='releaseNext') {
            const error=await nextAction({snapshot,current,ride,driver,owner,body,time,currentOffer,assign,fail})
            if(error)return error
            if(action==='releaseNext')delete ride.deferredAlert
            if(!await write(rides,snapshot.version,snapshot))continue
            if(action==='releaseNext')await notify?.(snapshot,[{ride,kind:'request'}])
            return reply({ok:true})
          }
          if (['accept','reject','counterFare'].includes(action) && (reservedNext(ride,time) ||
              (ride.pool && (body.poolRevision!==ride.pool.revision || !poolEligible(snapshot,ride,owner,time)))))
            return fail('This request changed. Refresh your available rides.',409)
          if (['counterFare','takeCounter','declineCounter'].includes(action)) {
            const error=await handleNegotiation({snapshot,ride,body,owner,identity,time,assign,accounts,current,currentOffer,bookedEarnings,fail,reply,withPass,matchingRides,read})
            if(error)return error
            if(!await write(rides,snapshot.version,snapshot))continue
            if(action==='takeCounter')await notify?.(snapshot,[{ride,kind:'assigned'}])
            return reply(isDriver?{sent:true}:{ride:riderView(ride,time)})
          }
          if(action==='decideMeter') {
            const error=decideMeter(ride,body,time,bookedEarnings,fail)
            if(error)return error
          } else if (action==='meterFix' || action==='stopMeter') {
            if(ride.driverHash!==owner)return fail('You are not assigned to this ride.',403)
            const error=updateMeter(ride,body,time,bookedEarnings,fail)
            if(error)return error
          } else if (riderRouteActions.includes(action) || action==='decideRoute') {
            const response=editRoute({ride,body,owner,parsePlan,bookedEarnings,fail,reply})
            if (response) return response
          } else if (action === 'endOtp') {
            if (ride.status !== 'riding') return fail('The end ride OTP is available only during a ride.',409)
            const meterIssue=checkMeterEnd(ride,fail)
            if(meterIssue)return meterIssue
            if (beforeReturn(ride.service)) return fail('Show the OTP after the driver starts your return trip.',409)
            if (ride.endChallenge?.expiresAt > time) return endCodeResponse(ride,time)
            rotateEndCode(ride,time)
          } else if (action === 'shareTrip') {
            const response = changeShare(ride,body,time)
            if (response) return response
          } else if (action === 'startReturn') {
            if (ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            if (ride.status !== 'riding' || !isRoundTrip(ride.service) || ride.service.waitingSince==null)
              return fail('Mark arrival at the round-trip destination first.',409)
            if (body.syncTrip===true) return fail('Reconnect before starting the return trip.',409)
            if (!beforeReturn(ride.service)) return reply({ride:driverView(ride,time)})
            startReturn(ride,time)
          } else if (action === 'stopReached') {
            if (ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            if (ride.status !== 'riding') return fail('Stops can only be marked during the trip.',409)
            if((body.routeVersion??0)!==(ride.routeVersion??0))return fail('Your route changed. Check the next stop.',409)
            const {stopNumber} = body
            if (!Number.isInteger(stopNumber) || stopNumber < 1 || stopNumber > (ride.plan.stops?.length ?? 0)) {
              return fail('Choose a stop on this ride.')
            }
            const reached = ride.reachedStops ?? 0
            if (stopNumber <= reached) return reply({ride:driverView(ride,time)})
            if (stopNumber !== reached+1) return fail('Mark the next stop in order.',409)
            ride.reachedStops = stopNumber
            if (isRoundTrip(ride.service) && stopNumber===ride.plan.stops.length) ride.service.waitingSince=time
            if (ride.routeChange) clearRouteRequest(ride)
          } else if (action === 'location') {
            if (ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            if (body.live===true) {
              if (!ongoing(ride.status)) return fail('This assignment has ended.',409)
              if (body.version!==(ride.locationVersion ?? 0)) return fail('Location sharing changed. Refresh your dashboard.',409)
              if (body.stop===true) {
                // A delayed fix from a second tab cannot restart sharing.
                ride.locationVersion=body.version+1
                delete ride.adminPositionAt
                delete ride.driverPosition
              } else {
                if (ride.status==='accepted' && ride.plan.when>time+sharingLead)
                  return fail('Location sharing opens 30 minutes before pickup.',409)
                const fix=driverFix(body,time)
                if (!fix || !isPakistanPoint(fix) || body.minutes!==undefined)
                  return fail('Check your location and GPS accuracy.')
                if (ride.driverPosition && time-ride.driverPosition.at<10000)
                  return fail('Please wait before sharing another location.',429)
                ride.driverPosition=fix
                // Only clients that disclose sharing with fleet dispatch
                // can opt into the admin map. An ETA is never a GPS fix.
                if(body.shareWithAdmin===true)ride.adminPositionAt=fix.at
                else delete ride.adminPositionAt
              }
            } else if (ride.status !== 'accepted') return fail('ETA updates end at arrival.',409)
            else if (body.stop === true) {
              if (!ride.arrival) return reply({updated:true})
              delete ride.arrival
            } else {
              const arrival = pickupArrival(ride.plan,body,time)
              if (!arrival) return fail('Check your pickup time and location accuracy, or enter minutes manually.')
              if (!arrival.manual && ride.arrival && !ride.arrival.manual && time-ride.arrival.updatedAt < 10000) {
                return fail('Please wait before refreshing the ETA.',429)
              }
              ride.arrival = arrival
            }
          } else if (sharing) {
            if (isDriver && ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            if (!ongoing(ride.status) || !ride.driverHash) return fail('Phone sharing requires an assigned ride.',409)
            const role = isDriver ? 'driver' : 'rider'
            const phone = body.phone === null ? null : contactNumber(body.phone)
            if (phone === '') {
              return fail('Enter a valid phone number with 7 to 15 digits.')
            }
            // No profile or booking field opts anyone into phone sharing.
            if ((ride.phones?.[role] ?? null) === phone) return reply({phones:ride.phones})
            if (phone) ride.phones = {...ride.phones,[role]:phone}
            else {
              delete ride.phones[role]
              if (!Object.keys(ride.phones).length) delete ride.phones
            }
          } else if (alerts) {
            if (isDriver && ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            // A rider may close Roam before the match. Calls still require an assignment.
            if ((isDriver || ride.status !== 'searching') && (!ongoing(ride.status) || !ride.driverHash)) return fail('Alerts require an active ride.',409)
            if (!validToken(body.device) || body.device === token || body.device === key) return fail('Invalid device.')
            const role = isDriver ? 'driver' : 'rider'
            const deviceHash = hash('call-device:'+body.device)
            const previous = ride.alerts?.[role]
            if (body.subscription === null) {
              if (!previous || previous.deviceHash !== deviceHash) return reply({enabled:false})
              delete ride.alerts[role]
              if (!Object.keys(ride.alerts).length) delete ride.alerts
            } else {
              if (!push) return fail('Call alerts are unavailable.',503)
              const subscription = sanitizeSubscription(body.subscription)
              if (!subscription) return fail('Unsupported push subscription.')
              if (previous?.deviceHash === deviceHash && JSON.stringify(previous.subscription) === JSON.stringify(subscription)) return reply({enabled:true})
              ride.alerts = {...ride.alerts, [role]:{deviceHash,subscription}}
            }
          } else if (signalling) {
            if (isDriver && ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            const response = signalCall(ride,isDriver ? 'driver' : 'rider',body,time)
            if (response) return response
            const role = isDriver ? 'rider' : 'driver'
            const recipient = ride.alerts?.[role]
            if (body.op === 'offer' && recipient && push) {
              const notice = randomBytes(16).toString('hex')
              Object.assign(ride.call,{notice,deviceHash:recipient.deviceHash})
              const payload = {type:'roam-call', role, rideId:ride.id, notice, expiresAt:ride.call.expiresAt}
              delivery = () => push.send(recipient.subscription,payload)
            }
          } else if (action === 'messageRider' || action === 'messageDriver') {
            if (isDriver && ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            if (!ongoing(ride.status) || !ride.driverHash) return fail('Chat is available only during an assigned ride.',409)
            const {messageId} = body
            if (!validToken(messageId) || messageId === token || (isDriver && messageId === key)) return fail('Invalid message ID.')
            const message = singleLine(body.text, 300)
            if (!message) return fail('Send a single line of 1 to 300 characters.')
            const from = isDriver ? 'driver' : 'rider'
            const messages = ride.messages ?? []
            if (messages.some(m => m.from === from && m.id === messageId)) return reply({ride:receiptView(ride)})
            if (messages.some(m => m.from === from && time - m.at < 1000)) return fail('Wait a second before sending again.',429)
            ride.messages = [...messages.slice(-39), {id:messageId, from, text:message, at:time}]
          } else if (action==='requestCashTopUp') {
            if (!cashEligible(ride))
              return fail('Cash top-ups are available after payment on personal rides only.',409)
            if (ride.cashTopUp) return fail('A cash top-up has already been requested on this ride.',409)
            if (!validAmount(body.amountCents)) return fail('Enter a valid top-up amount.')
            // Older clients don't send a collector. Keep those requests
            // unassigned until an admin checks the actual cash receipt.
            const {collector}=body
            if (collector!==undefined && !validCollector(collector)) return fail('Choose who received the cash.')
            ride.cashTopUp={amountCents:body.amountCents,collector,createdAt:time,status:'pending'}
          } else if (action === 'rate' || action === 'rateRider') {
            if (isDriver && ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            if (ride.status !== 'completed') return fail('Only completed rides can be rated.',409)
            if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) return fail('Choose one to five stars.')
            const field = isDriver ? 'riderRating' : 'rating'
            if (ride[field] === body.rating) return reply({ride:await updatedReceipt(ride)})
            ride[field] = body.rating
            if(!snapshot.archived) {
              try { reviewedScore=await refreshLiveScore(read,snapshot,ride,isDriver,true) }
              catch { /* A temporary archive outage must not prevent saving the review. */ }
            }
          } else if (action === 'cancel' || action === 'cancelQuote' || action === 'reportNoShow') {
            const reporting = action==='reportNoShow'
            const eligibleAt = reporting ? noShowAt(ride) : undefined
            if (reporting) {
              if (ride.driverHash!==owner) return fail('You are not assigned to this ride.',403)
              if (ride.noShow) return reply({ride:receiptView(ride)})
              if (eligibleAt===undefined) return fail('Only report a missing passenger after arriving at pickup.',409)
              if (time<eligibleAt) return fail('Wait until the pickup timer ends before reporting a no-show.',409)
            }
            if (ride.status === 'riding') return fail('This ride has already started.',409)
            if (!canCancelRide(ride.status)) {
              if (action === 'cancelQuote') return fail('This request is already closed.',409)
              return reply({ride:receiptView(ride)})
            }
            const chargeCents = chargeFor(ride,time)
            let available = 0
            if (chargeCents > (ride.walletReservedCents ?? 0)) {
              const records = await matchingRides(read, {action:'riderHistory',
                owner:ride.legacyOwner ?? ride.owner,profile:ride.historyOwner}, snapshot)
              available = walletState(records,time,snapshot.office?.topUps,ride.historyOwner).walletBalanceCents
            }
            const amounts = cancellation(ride,reporting?'noShow':'rider',chargeCents,available)
            if (action === 'cancelQuote') return reply({cancellation:amounts,
              feeStartsAt:ride.status === 'accepted' ? ride.feeStartsAt : undefined,now:time})
            // A lost write, an old tab or the end of the free period must
            // never silently change the amount the rider agreed to pay.
            // Confirm the fee with the driver, but keep the rider's actual
            // wallet payment and carry-over private, even on a write retry.
            if (reporting) {
              if (body.expectedChargeCents!==chargeCents) return fail('Review the current cancellation fee before reporting.',409)
              ride.noShow={reportedAt:time,arrivedAt:ride.arrivedAt,eligibleAt}
            } else if ((body.expectedChargeCents ?? 0) !== chargeCents
              || (body.expectedWalletPaidCents ?? 0) !== amounts.walletPaidCents) {
              return fail('Your cancellation amount changed. Review the fee before cancelling.',409)
            }
            if(ride.pool)reopened=leavePool(snapshot,ride,time)
            ride.cancellation = amounts
            ride.status = 'cancelled'
            ride.expiresAt = time
          } else if (['accept','reject'].includes(action) && (pendingOffer(ride,time) || body.manualOfferId!==undefined)) {
            if(action==='accept' && current?.id===ride.id)return reply({ride:driverView(ride,time)})
            const targeted=pendingOffer(ride,time)
            if(current || !targeted || targeted.id!==body.manualOfferId || (body.offerRound??0)!==0 || !canReceiveOffer(snapshot,ride,owner,driver,time) ||
                (body.expectedPlate!==undefined && driver.plate!==body.expectedPlate) ||
                (body.matchRound??0)!==(ride.previousDrivers?.length??0)) {
              return fail('This admin offer is no longer available. Check your requests.',409)
            }
            if(action==='reject') {
              delete ride.manualOffer
              ride.rejectedBy=[...(ride.rejectedBy??[]),owner]
              rejectPoolMate(snapshot,ride,owner)
            } else {
              const changed=earningsReview(snapshot,ride,owner,time,body)
              if(changed)return changed
              await assign(snapshot,ride,owner,driver,time,'offer')
            }
          } else if (action === 'reject') {
            if (current || ride.status !== 'searching' || !canMatch(snapshot,ride,owner,time) || !okVehicle(vehicle,catalog)
              || ride.plan.vehicle !== vehicle || airportRestricted(ride.plan,ride.category)) return fail('This request is no longer available.',409)
            if (ride.rejectedBy?.includes(owner)) return reply({rejected:true})
            if (!currentOffer(ride,owner,body,time)) return fail('This offer has expired. Check your latest requests.',409)
            ride.rejectedBy = [...(ride.rejectedBy ?? []), owner]
            if(ride.counters)ride.counters=ride.counters.filter(c=>c.owner!==owner)
            rejectPoolMate(snapshot,ride,owner)
          } else if (action === 'accept') {
            if (current?.id === ride.id) return reply({ride:driverView(ride,time)})
            if (body.expectedPlate!==undefined && body.expectedPlate!==driver?.plate) return fail('Your vehicle changed. Refresh your requests.',409)
            if (current || ride.status !== 'searching' || !canMatch(snapshot,ride,owner,time) || ride.rejectedBy?.includes(owner) || airportRestricted(ride.plan,ride.category)) return fail('This request is no longer available.',409)
            if (!currentOffer(ride,owner,body,time)) return fail('This offer has expired. Check your latest requests.',409)
            const name = clean(driver?.name,40)
            const car = clean(driver?.car,60)
            const plate = clean(driver?.plate,16)
            if (!name || !car || !plate || driver?.vehicle !== ride.plan.vehicle) return fail('Check your driver and vehicle details.')
            const changed=earningsReview(snapshot,ride,owner,time,body)
            if(changed)return changed
            await assign(snapshot,ride,owner,{name,car,plate,vehicle:driver.vehicle},time)
          } else if (action === 'cancelDriver') {
            if (ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            if (!['accepted','arrived'].includes(ride.status)) return fail('The ride status changed. Please refresh.',409)
            const peer=poolMate(snapshot,ride)
            if(peer)reopenSearch(peer,time)
            const cancelled=reopenSearch(ride,time)
            if (!await write(rides,snapshot.version,snapshot)) continue
            await notify?.(snapshot,[{ride:peer?.pool?.leader?peer:ride,kind:'request'}])
            return reply({ride:cancelled,rematching:true})
          } else if (action === 'collect') {
            if (ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            if (ride.status !== 'completed' || !ride.fare) return fail('Only a completed ride with a fare can be paid.',409)
            if(ride.splitFare && !ride.fare.paidAt)return fail('Use Split fare to collect each passenger share or the outstanding balance.',409)
            if (!['cash','transfer'].includes(body.method)) return fail('Select a payment method.')
            // The fare is fixed at booking. A retried confirmation can never
            // change its amount, payment method or original collection time.
            if (ride.fare.paidAt) return reply({ride:await updatedReceipt(ride)})
            if (ride.fare.walletPaidCents && body.method !== 'cash') return fail('Collect the remaining balance in cash.')
            const due = cashPortion(ride.fare)
            const {cashReceivedCents} = body
            if (cashReceivedCents !== undefined) {
              if (body.method !== 'cash') return fail('Only cash payments can include change.')
              if (!Number.isSafeInteger(cashReceivedCents) || cashReceivedCents < due
                || cashReceivedCents > maxCashCents) return fail('Check the total cash received. It must cover the cash due.')
            }
            const extra = (cashReceivedCents ?? due) - due
            const returned = body.passengerChange
            // A guest's cash never funds the booking account. Only record a
            // driver's confirmation, never the recipient's payment details.
            const thirdParty=ride.guest || ride.service?.type==='parcel'
            if (thirdParty && extra > 0) {
              if (!returned || typeof returned !== 'object' || Array.isArray(returned)
                || Object.keys(returned).some(key=>!['method','amountCents','confirmed'].includes(key))
                || !['easypaisa','jazzcash','bank'].includes(returned.method)
                || returned.confirmed !== true || returned.amountCents !== extra) {
                return fail('Return the change to the passenger and confirm the transfer. Guest change cannot go to the booking wallet.')
              }
            } else if (returned !== undefined) {
              return fail('A passenger change transfer requires extra cash on a ride booked for someone else.')
            }
            ride.fare = {...ride.fare, paidAt:time, method:body.method}
            if (ride.rewards?.driverBonusCents) ride.earnings=earningsWithBonus(ride)
            if (extra > 0) {
              ride.fare.cashReceivedCents = cashReceivedCents
              if (thirdParty) ride.fare.passengerChange = {method:returned.method,amountCents:extra}
              else ride.fare.walletCreditCents = extra
            }
          } else {
            if (ride.driverHash !== owner) return fail('You are not assigned to this ride.',403)
            const [required,next] = ({
              arrive:[['accepted'],'arrived'], start:[['arrived'],'riding'],
              finish:[['riding'],'completed'],
            })[action]
            if (ride.status === next) return reply({ride:driverView(ride,time)})
            if (!required.includes(ride.status)) return fail('The ride status changed. Please refresh.',409)
            if ((action==='arrive' || action==='start') && time<pickupOpensAt(ride.plan)) {
              return fail('Mark arrival and start the ride no earlier than 15 minutes before the scheduled pickup.',409)
            }
            if (action === 'finish') {
              if (beforeReturn(ride.service)) return fail('Start the return trip before finishing the ride.',409)
              if((body.routeVersion??0)!==(ride.routeVersion??0))return fail('Your route changed. Check the destination first.',409)
              const meterIssue=checkMeterEnd(ride,fail)
              if(meterIssue)return meterIssue
              if (ride.endLockedUntil > time) return fail('Too many attempts. Wait one minute before trying again.',429)
              if (typeof body.otp !== 'string' || !/^\d{6}$/.test(body.otp)) return fail('Enter the rider’s six-digit end ride OTP.',400)
              if (!ride.endChallenge || ride.endChallenge.expiresAt <= time) {
                return fail('Ask the rider to tap Show OTP on their active ride for a valid code.',409)
              }
              if (!timingSafeEqual(Buffer.from(body.otp),Buffer.from(endCode(ride)))) {
                const attempts = (ride.endFailures ?? 0) + 1
                if (attempts >= 5) {
                  ride.endLockedUntil = time + minute
                  delete ride.endFailures
                } else ride.endFailures = attempts
                // Never acknowledge a failed guess before its attempt is
                // committed. A racing finish must recheck the lock and OTP.
                if (!await write(rides,snapshot.version,snapshot)) continue
                return attempts >= 5 ? fail('Too many attempts. Wait one minute before trying again.',429)
                  : fail('Incorrect OTP. Check the six digits with the rider.',403)
              }
            }
            if (action === 'start' && ride.pinRequired) {
              if (ride.pinLockedUntil > time) return fail('Too many attempts. Please wait one minute before trying again.',429)
              if (typeof body.pin !== 'string' || !/^\d{4}$/.test(body.pin)) return fail('Enter the four-digit start PIN.')
              if (!timingSafeEqual(Buffer.from(body.pin), Buffer.from(startPin(ride)))) {
                delete ride.pinLockedUntil
                ride.pinFailures = (ride.pinFailures ?? 0) + 1
                if (ride.pinFailures === 5) {
                  delete ride.pinFailures
                  ride.pinLockedUntil = time + minute
                }
                // Commit failed attempts with the same version check as a start.
                // A lost race must recheck the ride, lock and attempt count.
                if (!await write(rides,snapshot.version,snapshot)) continue
                return fail('Incorrect PIN. Check the four digits with your rider.',403)
              }
            }
            if (next === 'arrived') ride.arrivedAt = time
            if (next === 'riding') {
              if(ride.routeChange)clearRouteRequest(ride)
              if(ride.plan.pickupOnly) {
                const error=startMeter(ride,body,time,fail)
                if(error)return error
              }
              settleWaiting(ride,time)
            }
            if (next === 'arrived' && ride.feeStartsAt) ride.feeStartsAt = Math.min(ride.feeStartsAt,time)
            delete ride.arrival
            if (next === 'completed') reopened=await completeRide(ride,time,snapshot,accounts)
            else ride.status = next
            if (next === 'riding') {
              delete ride.expiresAt
              if(['rental','roundTrip'].includes(ride.service?.type))ride.service.startedAt=time
            }
            if(ride.pool && (next==='arrived'||next==='riding'))advancePool(snapshot,ride,time,clearCoordination)
            if (next==='arrived') {
              // Keep a full five-minute reporting window after both parties
              // become eligible, even just before the usual assignment cutoff.
              const peer=poolMate(snapshot,ride)
              const deadline=Math.max(noShowAt(ride)??0,peer ? noShowAt(peer)??0 : 0)
              if (deadline) {
                ride.expiresAt=Math.max(ride.expiresAt,peer?.expiresAt??0,deadline+5*minute)
                if (peer) peer.expiresAt=ride.expiresAt
              }
            }
          }
        }
        if (closed(ride) || ride.status === 'riding') clearCoordination(ride)
        const event=notify && (reopened || action==='create' || (action==='reject' && ride.deferredAlert)) &&
          prepareRequest(snapshot,reopened ?? ride,time)
        if (await write(rides,snapshot.version,snapshot)) {
          // An archived receipt commits independently from the active queue.
          // Re-read the latest aggregate on every retry so an older edit can
          // never overwrite a newer one. A cache failure cannot undo a review.
          if(snapshot.archived && (action==='rate' || action==='rateRider')) {
            try {
              for(let retry=0;retry<3;retry++) {
                const active=await read(true,{action:'list'})
                reviewedScore=await refreshLiveScore(read,active,ride,isDriver)
                if(!reviewedScore || await write(active.rides,active.version,active))break
              }
            } catch { /* Receipt and account summaries read the original reviews. */ }
          }
          if(event)await notify(snapshot,[event])
          // Notify only the winning write. Provider failures cannot undo a call.
          if (delivery) {
            const task = Promise.resolve().then(delivery).catch(()=>{})
            try { background(task) } catch { /* local runtime without waitUntil */ }
          }
          if (alerts) return reply({enabled:body.subscription !== null})
          if (action === 'endOtp') return endCodeResponse(ride,time)
          if (action === 'shareTrip') return reply(shareState(ride))
          if (action === 'location') return reply({updated:true})
          if (action === 'reject') return reply({rejected:true})
          return reply(sharing ? {phones:ride.phones} : signalling ? {call:callView(ride,isDriver ? 'driver' : 'rider')} : {ride:await updatedReceipt(ride)})
        }
      }
      return fail('Another request just changed this ride. Please try again.',409)
    } catch (error) {
      console.warn('Dispatch storage error', error?.name)
      return fail('Dispatch is temporarily unavailable. Please try again.',503)
    }
  }
}

// The admin gateway uses this same handler. A single choice covers both
// accounts and dispatch for the lifetime of each incoming request.
export function productionDispatch(env,connect=databasePool,handler=makeDispatch) {
  const push=pushService()
  const enqueue=env.VERCEL_ENV==='production' ? makeEnqueue(dispatchQueue) : undefined
  const build=io=>handler({
    enqueue,
    accounts:makeAccounts({storage:blobAccounts(io),adminEmail:env.ROAM_ADMIN_EMAIL,adminPassword:env.ROAM_ADMIN_PASSWORD_HASH}),
    sourceSalt:env.ROAM_REQUEST_SALT,push,...(io ? makeStore(io) : store),
  })
  const mode=env.ROAM_STORAGE ?? (env.ROAM_DATABASE_URL ? 'unconfigured' : 'blob')
  if(mode==='blob') return build()
  const legacy=mode==='bridge' ? build() : null
  let pool, postgres
  return async request=>{
    try {
      if(mode!=='bridge'&&mode!=='postgres') throw new Error('Unknown storage mode')
      pool??=connect(env)
      if(legacy) return await bridgeRequest(pool,(phase,client)=>
        (phase==='staged'?legacy:build(postgresIO(client)))(request))
      postgres??=build(postgresIO(pool))
      return await postgres(request)
    } catch {
      return fail('Dispatch is temporarily unavailable. Please try again.',503)
    }
  }
}
export const POST=productionDispatch(process.env)
