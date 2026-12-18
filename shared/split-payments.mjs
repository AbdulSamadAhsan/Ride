import {createHash,randomBytes} from 'node:crypto'
import {bookingWalletPaid,cashPortion,remainingCash,splitAmounts,splitWalletTotal,walletState} from './totals.mjs'
import {earningsWithBonus} from './rewards.mjs'
import {tripFareCents} from './customer.mjs'

export const splitRiderActions=['reviewSplit','paySplit']
export const splitDriverActions=['collectSplit','splitDriverStatus']
// A payment and the passenger's wallet debit must commit together. Codes
// expire before an unpaid receipt can move into a separate archive page.
const windowMs=30*60_000
const due=share=>share.amountCents-share.walletCents-share.cashCents
const idFor=(code,profile)=>createHash('sha256').update('roam:split:'+code+':'+profile).digest('hex').slice(0,32)

export function prepareSplit(ride,body) {
  const {fare,plan}=ride
  if (body.splitFare===undefined || body.splitFare===false) return {walletLimitCents:fare.totalCents}
  if (body.splitFare!==true || plan.riders<2 || body.repeat || body.pool || body.bidPercent!==undefined || body.service)
    return {error:'Split fare is available on individual ride bookings with at least two passengers.'}
  if (tripFareCents(fare)<plan.riders) return {error:'The fare is too small to split. Choose a single payment.'}
  ride.splitFare=true
  return {walletLimitCents:splitWalletTotal(fare,plan.riders)}
}

function settle(ride,time) {
  if (ride.fare.paidAt || ride.shares.some(share=>due(share)>0)) return
  const fare=ride.fare
  if (cashPortion(fare)!==(fare.splitCashCents??0)) throw new Error('Split payment mismatch')
  fare.method=fare.splitCashCents ? 'cash' : 'wallet'
  fare.paidAt=time
  if (ride.rewards?.driverBonusCents) ride.earnings=earningsWithBonus(ride)
}

export function completeSplit(ride,time) {
  if (!ride.splitFare || ride.shares) return
  const {fare}=ride
  const amounts=splitAmounts(fare,ride.plan.riders)
  // No new debit for a price increase. A lower final price releases any
  // excess reservation, even if the route changed shortly before drop-off.
  if (fare.walletPaidCents>amounts[0]) fare.walletPaidCents=amounts[0]
  ride.shares=amounts.map((amountCents,index)=>({
    amountCents,walletCents:index===0 ? bookingWalletPaid(fare) : 0,cashCents:0,
    ...(index && amountCents && {inviteCode:randomBytes(12).toString('base64url')}),
  }))
  settle(ride,time)
}

// Never expose passenger identities, wallet balances or codes on a driver
// receipt. Each invite allows a signed-in passenger to pay just one share.
export function splitView(ride,rider,time) {
  if (!ride.splitFare) return {}
  if (ride.status!=='completed' || !ride.shares) return {splitFare:true}
  const until=ride.expiresAt+windowMs
  const shares=ride.shares.map(({amountCents,walletCents,cashCents,cashAt,covered,inviteCode},index)=>({
    number:index+1,amountCents,walletCents,cashCents,...(covered && {covered}),
    ...(rider && (index===0 || covered) && cashAt && {cashAt}),
    ...(rider && inviteCode && time<until && !ride.fare.paidAt && {inviteCode}),
  }))
  return {splitFare:true,split:{shares,until}}
}

function collect(ride,body,time) {
  const {number,expectedCents,confirmed}=body
  if (confirmed!==true || !Number.isSafeInteger(expectedCents) || expectedCents<=0 ||
      !(number==='all' || Number.isInteger(number) && number>0 && number<=ride.shares.length))
    return {error:'Choose a share and confirm the cash received.',status:400}
  const all=number==='all'
  const selected=all ? ride.shares : [ride.shares[number-1]]
  const amount=all ? remainingCash(ride.fare) : due(selected[0])
  if (amount!==expectedCents || ride.fare.paidAt) {
    if (!all && !amount && selected[0].cashCents===expectedCents && !selected[0].covered)
      return {duplicate:true}
    return {error:'Payments changed. Check the updated balance before collecting cash.',status:409}
  }
  for (const share of selected) {
    const cash=due(share)
    if (!cash) continue
    share.cashCents+=cash
    share.cashAt=time
    if (all && share!==ride.shares[0]) share.covered=true
    delete share.inviteCode
  }
  ride.fare.splitCashCents=(ride.fare.splitCashCents??0)+amount
  return {}
}

function receipt(entry) {
  return {payment:{reference:entry.reference,amountCents:-entry.amountCents,number:entry.number,
    paidAt:entry.createdAt,remainingCents:entry.remainingCents}}
}

export async function handleSplit({body,owner,profile,identity,riderAccount,read,write,now,matchingRides,fail,reply,driverView}) {
  const {action,id,inviteCode}=body
  const driver=splitDriverActions.includes(action)
  const writing=action==='paySplit' || action==='collectSplit'
  if (driver) {
    if (typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id)) return fail('Choose a completed ride.')
  } else {
    if (!riderAccount || !identity || identity.suspended) return fail('Sign in to an active rider account to pay a share.',403)
    if (typeof inviteCode!=='string' || !/^[a-zA-Z0-9_-]{16}$/.test(inviteCode)) return fail('Enter a valid share code.')
  }
  for(let attempt=0;attempt<6;attempt++) {
    const snapshot=await read(writing,driver ? {action,id} : {action:'list'})
    const {rides,version}=snapshot
    const time=now()
    if (driver) {
      const ride=rides.find(r=>r.id===id && r.driverHash===owner)
      if (!ride?.shares || ride.status!=='completed') return fail('This split receipt is unavailable.',404)
      const show=()=>reply({ride:driverView(ride,time)})
      if (!writing) return show()
      const result=collect(ride,body,time)
      if (result.error) return fail(result.error,result.status)
      if (result.duplicate) return show()
      settle(ride,time)
      if (await write(rides,version,snapshot)) return show()
      continue
    }
    const book=snapshot.office??={cases:[],payments:[]}
    const entries=book.topUps??=[]
    const debitId=idFor(inviteCode,profile)
    const previous=entries.find(t=>t.method==='split' && t.id===debitId && t.profile===profile)
    if (previous) return reply(receipt(previous))
    const ride=rides.find(r=>r.status==='completed' && r.splitFare && !r.fare?.paidAt
      && r.expiresAt+windowMs>time && r.shares?.some(s=>s.inviteCode===inviteCode))
    if (!ride) return fail('This code expired or the share was paid. Check with the booker.',404)
    if (ride.historyOwner===profile || ride.owner===owner)
      return fail('Your own share is on the booking receipt. Send this code to a fellow passenger.',403)
    if (entries.some(t=>t.method==='split' && t.rideId===ride.id && t.profile===profile))
      return fail('You already paid a share on this ride. Check your wallet activity.',409)
    const index=ride.shares.findIndex(s=>s.inviteCode===inviteCode)
    const share=ride.shares[index]
    const records=await matchingRides(read,{action:'riderHistory',owner,profile},snapshot)
    const {walletBalanceCents}=walletState(records,time,entries,profile)
    const amountCents=Math.min(due(share),walletBalanceCents)
    const remainingCents=due(share)-amountCents
    const number=index+1
    const reference='Ride #'+ride.id.slice(0,8).toUpperCase()+' · '+number
    if (!writing) return reply({quote:{reference,number,amountCents,remainingCents,walletBalanceCents,until:ride.expiresAt+windowMs}})
    if (body.confirmed!==true || !amountCents || amountCents!==body.expectedCents ||
        walletBalanceCents!==body.expectedBalanceCents || body.expectedRemainingCents!==remainingCents ||
        now()>=ride.expiresAt+windowMs)
      return fail('Review the current share and wallet balance before paying.',409)
    const entry={id:debitId,method:'split',rideId:ride.id,number,profile,reference,
      amountCents:-amountCents,remainingCents,status:'confirmed',createdAt:time,reviewedAt:time}
    entries.unshift(entry)
    share.walletCents=amountCents
    delete share.inviteCode
    ride.fare.walletPaidCents=(ride.fare.walletPaidCents??0)+amountCents
    ride.fare.passengerWalletCents=(ride.fare.passengerWalletCents??0)+amountCents
    settle(ride,time)
    if (await write(rides,version,snapshot)) return reply(receipt(entry))
  }
  return fail('Payments changed. Check the latest receipt before trying again.',409)
}
