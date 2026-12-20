import {randomBytes} from 'node:crypto'
import {pakistanOffset} from './pakistan-time.mjs'
import {fleetDriverId,label} from './driver-safety.mjs'
import {asciiDigits} from './phone.mjs'
import {bankReferenceUsed,cashReferenceUsed} from './top-ups.mjs'
import {categoryProgress,categorySettings,saveCategoryChallenge} from './category-challenges.mjs'
import {challenge,reviewState,remaining,withdrawalView,requestWithdrawal,manageWithdrawal,
  withdrawalMinimum,saveWithdrawalMinimum} from './reward-withdrawals.mjs'

export const driverRewardActions=['driverRewards','requestRewardWithdrawal','submitDriverExpense','claimWeeklyReward','claimCategoryReward']
export const adminRewardActions=['adminRewards','saveWeeklyChallenge','saveCategoryChallenge','reviewDriverExpense','reviewDriverReward',
  'payDriverReward','rewardWithdrawalDetails','reviewRewardWithdrawal','payRewardWithdrawal','saveWithdrawalMinimum']
const day=86400000, week=7*day
const disabled={enabled:false,target:0,minRating:0,amountCents:0}
const validAmount=n=>Number.isSafeInteger(n) && n>0 && n<=10_000_000
const invalid=error=>({error,status:400})
const conflict=error=>({error,status:409})
const refKey=s=>s.replace(/[._/-]/g,'').toLowerCase()
const validReference=s=>typeof s==='string' && /^[a-z0-9._/-]{3,48}$/i.test(s) && refKey(s).length>=3 &&
  !/pk\d{2}[a-z]{4}\w{16}|\d{13,}|^(?:0?3\d{9}|923\d{9})$/i.test(refKey(s))
const validNote=s=>typeof s==='string' && s.length<=240 &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f<>@\u2028-\u202e]|https?:\/\/|(?:\d[\s().+-]*){7,}|[\w-]{32,}/i.test(asciiDigits(s))

function monday(time) {
  const date=new Date(time+pakistanOffset)
  return date.setUTCHours(0,0,0,0) - (date.getUTCDay()+6)%7*day - pakistanOffset
}

// Keep historical terms for eligible drivers returning after a week has closed.
// The launch week counts only fares paid since activation. Subsequent weeks
// repeat until a new policy takes effect at midnight on Monday in Pakistan.
function terms(book,weekStart) {
  const rule=book.weeklyChallenges?.find(r=>r.weekStart<=weekStart)??disabled
  return {weekStart,weekEnd:weekStart+week,startsAt:Math.max(weekStart,rule.startsAt??0),
    enabled:rule.enabled,target:rule.target,minRating:rule.minRating,amountCents:rule.amountCents}
}
function saveChallenge(book,body,time) {
  const {revision,enabled,target,minRating,amountCents}=body
  const start=monday(time)
  if (revision!==(book.challengeRevision??0) || (body.weekStart!==undefined && body.weekStart!==start))
    return conflict('The weekly challenge changed. Refresh and review the terms.')
  if (typeof enabled!=='boolean' || (enabled && (
    !Number.isInteger(target) || target<1 || target>1000 || !validAmount(amountCents) ||
    typeof minRating!=='number' || !Number.isInteger(minRating*10) || (minRating!==0 && (minRating<1 || minRating>5))
  )))return invalid('Check the ride target, minimum rating and weekly reward.')
  const weekStart=terms(book,start).enabled || terms(book,start+week).enabled ? start+week : start
  const rule={weekStart,startsAt:Math.max(weekStart,time),...(enabled?{enabled,target,minRating,amountCents}:disabled)}
  book.weeklyChallenges=[rule,...(book.weeklyChallenges??[]).filter(r=>r.weekStart<weekStart)]
  book.challengeRevision=revision+1
}

async function saveTarget(snapshot,read,body,time) {
  const book=snapshot.office
  const fleet=body.action==='saveWeeklyChallenge'
  const error=fleet?saveChallenge(book,body,time):saveCategoryChallenge(book,snapshot,body,time)
  if (error || !body.enabled)return error
  const rule=fleet?book.weeklyChallenges[0]:book.categoryChallenges[0]
  if (fleet && rule.startsAt!==time)return // Next Monday's first payment counts.
  // Already-completed rides may receive a payment on an archived page. Record
  // only IDs tied with activation, and never expose them in the public terms.
  if (!fleet && !snapshot.archives?.length)return // Category save covered the active queue.
  const history=snapshot.archives?.length?await read(false,{action:'adminOverview'}):snapshot
  const prior=history.rides.filter(r=>r.fare?.paidAt===time && (fleet || r.plan?.vehicle===rule.vehicle))
  if (prior.length)rule.paidBefore=prior.map(r=>r.id)
}

// Show extra precision only when normal rounding would imply qualification.
function ratingDisplay(average,minimum) {
  if (average==null)return
  for (let digits=2;digits<=5;digits++) {
    const shown=average.toFixed(digits)
    if (!minimum || average>=minimum || Number(shown)<minimum)return shown
  }
  return '< '+minimum.toFixed(2)
}

function progress(book,rides,items,time) {
  const current=monday(time)
  const groups=new Map([[current,[]]])
  for (const ride of rides) {
    const paidAt=ride.fare?.paidAt
    if (!Number.isSafeInteger(paidAt) || paidAt<=0 || paidAt>time)continue
    const start=monday(paidAt)
    if (!groups.has(start))groups.set(start,[])
    groups.get(start).push(ride)
  }
  const claimedWeeks=new Set(items.filter(i=>i.kind==='weekly').map(i=>i.weekStart))
  const challenges=[]
  for (const [start,group] of groups) {
    const plan=terms(book,start)
    if (!plan.enabled)continue
    const paidBefore=book.weeklyChallenges.find(rule=>rule.weekStart===start)?.paidBefore
    let count=0, stars=0, ratedCount=0
    for (const ride of group) {
      if (ride.fare.paidAt<plan.startsAt || (ride.fare.paidAt===plan.startsAt && paidBefore?.includes(ride.id)))continue
      count++
      if (Number.isInteger(ride.rating) && ride.rating>=1 && ride.rating<=5) {
        stars+=ride.rating
        ratedCount++
      }
    }
    const claimed=claimedWeeks.has(start)
    // Compare exact totals. Rounding a displayed average cannot qualify a driver.
    const eligible=!claimed && count>=plan.target &&
      (plan.minRating===0 || (ratedCount>0 && 10*stars>=plan.minRating*10*ratedCount))
    const avgRating=ratedCount?stars/ratedCount:null
    if (start===current || eligible)challenges.push({...plan,count,ratedCount,avgRating,
      ratingDisplay:ratingDisplay(avgRating,plan.minRating),claimed,eligible})
  }
  return challenges.sort((a,b)=>b.weekStart-a.weekStart)
}

function submit(book,body,identity,rides,items,time,catalog) {
  const {kind,rideId,amountCents,reference,note=''}=body
  const item={id:randomBytes(16).toString('hex'),driverHash:identity.owner,createdAt:time}
  let driver=identity.driver
  if (body.action==='claimCategoryReward') {
    const plan=categoryProgress(book,catalog,rides,items,time).find(row=>row.vehicle===body.vehicle &&
      row.period===body.period && row.periodStart===body.periodStart)
    if (!plan?.eligible || plan.amountCents!==amountCents)
      return conflict('This bonus changed, is unavailable or was already claimed. Refresh your progress.')
    const {vehicle,categoryTitle,period,periodStart,periodEnd,startsAt,target,count}=plan
    Object.assign(item,{kind:'category',status:'pending',vehicle,categoryTitle,period,periodStart,
      periodEnd,startsAt,target,count,amountCents:plan.amountCents})
  } else if (body.action==='claimWeeklyReward') {
    const plan=progress(book,rides,items,time).find(row=>row.weekStart===body.weekStart)
    if (!plan?.eligible)return conflict('This reward is unavailable or already claimed. Refresh your progress.')
    // Preserve the evidence the driver qualified with at submission.
    const {weekStart,target,minRating,amountCents,count,avgRating,ratedCount}=plan
    Object.assign(item,{kind:'weekly',status:'pending',weekStart,target,minRating,amountCents,count,avgRating,ratedCount})
  } else {
    if (!['toll','parking'].includes(kind) || !validAmount(amountCents))return invalid('Choose toll or parking and enter an amount up to Rs 100,000.')
    if (!validReference(reference))return invalid('Enter a receipt reference of 3–48 characters without personal or bank details.')
    if (!validNote(note))return invalid('Use a short note without links or contact details.')
    const ride=rides.find(r=>r.id===rideId)
    if (!ride)return {error:'Choose one of your completed rides.',status:404}
    if (items.some(i=>i.rideId===rideId && i.kind===kind && i.status!=='rejected'))
      return conflict('This expense type has already been submitted for that ride.')
    if (items.some(i=>i.reference && i.status!=='rejected' && refKey(i.reference)===refKey(reference)))
      return conflict('A claim already uses this receipt reference.')
    driver=ride.driver??driver
    Object.assign(item,{kind,rideId,amountCents,reference,note:note.trim(),status:'pending'})
  }
  item.driverName=label(driver?.name,'Driver')
  item.plate=label(driver?.plate,'Unknown')
  const entries=book.driverRewardItems??=[]
  entries.unshift(item)
}

function review(book,body,time) {
  const {id,amountCents,decision,note='',reference}=body
  const item=book.driverRewardItems?.find(i=>i.id===id)
  if (!item)return {error:'This record is unavailable.',status:404}
  const paying=body.action==='payDriverReward' && challenge(item)
  if (paying && item.reservedCents)return conflict('Review the withdrawal holding this reward before recording a separate payment.')
  if (amountCents!==(paying?remaining(item):item.amountCents))return conflict('Refresh and review the amount.')
  const status=reviewState(item)
  if (body.action==='reviewDriverExpense' || body.action==='reviewDriverReward') {
    const matches=body.action==='reviewDriverReward'?challenge(item):['toll','parking'].includes(item.kind)
    if (!matches || status!=='pending')return conflict('This claim is no longer available for this review.')
    if (!['approved','rejected'].includes(decision) || !validNote(note) || (decision==='rejected' && note.trim().length<5))
      return invalid('Choose a decision. For a rejection, give a reason in 5–240 characters without personal details.')
    Object.assign(item,{status:decision,reviewNote:note.trim(),reviewedAt:time})
  } else {
    if (status!=='approved')return conflict('Only an approved, unpaid item can be settled.')
    if (!validReference(reference))return invalid('Enter a payment reference of 3–48 characters without personal or bank details.')
    if (bankReferenceUsed(book,reference) || cashReferenceUsed(book,reference))
      return conflict('This payment reference is already recorded.')
    Object.assign(item,{status:'paid',paymentReference:reference,paidAt:time})
  }
}

function receipt(item) {
  const {id,driverHash,driverName,plate,createdAt,kind,amountCents,rideId,reference,note,
  reviewNote,reviewedAt,paymentReference,paidAt,weekStart,count,target,minRating,avgRating,ratedCount,
  vehicle,categoryTitle,period,periodStart,periodEnd,startsAt}=item
  const status=reviewState(item)
  return {id,driverId:fleetDriverId(driverHash),driverName,plate,createdAt,kind,status,amountCents,rideId,reference,note,
    ...(status!==item.status && {legacyReview:true}),
    ...(challenge(item) && status==='approved' && {remainingCents:remaining(item),reservedCents:item.reservedCents??0}),
    ...(item.offsetCents && {offsetCents:item.offsetCents}),
    vehicle,categoryTitle,period,periodStart,periodEnd,startsAt,
    reviewNote,reviewedAt,paymentReference,paidAt,weekStart,count,target,minRating,avgRating,ratedCount,
    ratingDisplay:ratingDisplay(avgRating,minRating)}
}

// Only challenges credit this wallet. A reservation reduces availability,
// while a company offset or a confirmed external payment reduces the balance.
export function rewardWallet(book,driverHash) {
  const items=[]
  let balanceCents=0,pendingCents=0,paidCents=0,reservedCents=0,offsetCents=0
  for (const item of book.driverRewardItems??[]) {
    if (!driverHash || item.driverHash!==driverHash || !challenge(item))continue
    const row=receipt(item)
    offsetCents+=row.offsetCents??0
    if (row.status==='approved') {
      balanceCents+=row.remainingCents
      reservedCents+=row.reservedCents
      paidCents+=item.withdrawnCents??0
    }
    if (row.status==='pending')pendingCents+=row.amountCents
    if (row.status==='paid')paidCents+=row.amountCents-(row.offsetCents??0)
    items.push(row)
  }
  items.sort((a,b)=>(b.paidAt??b.reviewedAt??b.createdAt)-(a.paidAt??a.reviewedAt??a.createdAt))
  const withdrawals=(book.rewardWithdrawals??[]).filter(row=>row.driverHash===driverHash).map(withdrawalView)
  return {balanceCents,pendingCents,paidCents,offsetCents,reservedCents,availableCents:balanceCents-reservedCents,
    minimumCents:withdrawalMinimum(book).minimumCents,items,withdrawals}
}

// Reward claims, reservations and company settlements share one conditional
// write. Re-read the current balances before retrying after any contention.
export async function handleDriverRewards({body,identity,read,write,now,reply,fail}) {
  const {action}=body
  const admin=adminRewardActions.includes(action)
  const writing=!['driverRewards','adminRewards','rewardWithdrawalDetails'].includes(action)
  if (!identity || identity.staffRole || (admin ? identity.owner : !identity.owner || !driverRewardActions.includes(action)))
    return fail('Access denied.',403)
  if (identity.driver?.busOnly || (identity.suspended && writing))return fail('This account cannot submit claims.',403)
  for (let attempt=0;attempt<6;attempt++) {
    const snapshot=await read(writing,{action:'list'})
    const book=snapshot.office??={cases:[],payments:[]}
    const history=!admin && snapshot.archives?.length ? await read(false,{action:'driverHistory',owner:identity.owner}) : snapshot
    const rides=admin ? [] : history.rides.filter(r=>r.status==='completed' && r.driverHash===identity.owner)
    const visible=()=>(book.driverRewardItems??[]).filter(i=>admin || i.driverHash===identity.owner)
    const time=now()
    if (action==='rewardWithdrawalDetails') {
      const result=await manageWithdrawal(snapshot,read,body,time,validNote,validReference)
      return result.error?fail(result.error,result.status):reply(result)
    }
    if (writing) {
      const result=action==='requestRewardWithdrawal'?requestWithdrawal(book,body,identity,visible(),time)
        :action==='saveWithdrawalMinimum'?saveWithdrawalMinimum(book,body)
        :action==='reviewRewardWithdrawal'||action==='payRewardWithdrawal'?await manageWithdrawal(snapshot,read,body,time,validNote,validReference)
        :action==='saveWeeklyChallenge'||action==='saveCategoryChallenge'?await saveTarget(snapshot,read,body,time)
        :admin?review(book,body,time):submit(book,body,identity,rides,visible(),time,snapshot.catalog)
      if (result?.error)return fail(result.error,result.status)
      if (!result?.retry && !await write(snapshot.rides,snapshot.version,snapshot))continue
    }
    const start=monday(time)
    const items=visible()
    return reply({now:time,revision:book.challengeRevision??0,current:terms(book,start),next:terms(book,start+week),
      items:items.map(receipt),...(admin ? {
        ...categorySettings(book,snapshot.catalog,time),withdrawalMinimum:withdrawalMinimum(book),
        withdrawals:(book.rewardWithdrawals??[]).map(withdrawalView),
      } : {
        rewardWallet:rewardWallet(book,identity.owner),
        challenges:progress(book,rides,items,time),
        categoryChallenges:categoryProgress(book,snapshot.catalog,rides,items,time),
        rides:rides.sort((a,b)=>b.createdAt-a.createdAt).map(r=>({id:r.id,createdAt:r.createdAt,
          pickup:label(r.plan?.pickup?.name,'Pickup'),dropoff:label(r.plan?.dropoff?.name,r.plan?.pickupOnly?'Metered ride':'Drop-off'),
          plate:label(r.driver?.plate,'Unknown')}))})})
  }
  return fail('The record changed. Refresh before trying again.',409)
}
