import {adminPassengerReports,guestBlocked,passengerReport,passengerReportView} from './passenger-safety.mjs'
import {recentActivity} from './audit.mjs'
import {randomBytes} from 'node:crypto'
import {recordContradicts,reviewCase} from './case-review.mjs'
import {walletState,withTips,maxCashCents} from './totals.mjs'
import {tripFareCents} from './customer.mjs'
import {duesStatus,saveDuesLimit} from './dues.mjs'
import {driverFunds} from './funds.mjs'
import {rewardWallet} from './driver-rewards.mjs'
import {asciiDigits} from './phone.mjs'
import {driverPassView,requestPass,reviewPass} from './passes.mjs'
import {bankReferenceUsed,cashReferenceUsed,cashEligible,refKey,refundableFare,refundRide,updateTransfers,validAmount,validCollector} from './top-ups.mjs'
import {withRewards} from './rewards.mjs'
import {adminOverview} from './admin.mjs'
import {groupActions,riderGroups} from './groups.mjs'
import {buyRiderPass} from './rider-pass.mjs'
import {addDriverReport,fleetDriverId,safetyView,setDriverPreference} from './driver-safety.mjs'

export {isDriverBlocked,isDriverFavourite} from './driver-safety.mjs'

export const companyActions=['saveDuesLimit','reviewPassengerReport','setGuestBlock','staffQueue','office','reviewCase','adminRefundRide','reviewDriverReport','reviewPayment','reviewDriverPass','reviewPayout','adminOverview','reviewTopUp','reviewCashTopUp','saveTopUpAccounts','publishBulletin','clearBulletin']
export const driverOfficeActions=['passengerReports','reportPassenger','driverCases','driverFunds','payCompany','requestDriverPass','requestPayout','caseReply']
const safetyActions=['driverSafety','reportDriver','setDriverBlock','setDriverFavourite']
export const riderOfficeActions=['reportRide','resolveItem','requestTopUp','tipDriver','buyRiderPass',...safetyActions,...groupActions]
const topics={ride:['pickup','route','service'],fare:['wallet','amount','promo'],lost:['item']}
const ref=()=>randomBytes(16).toString('hex')
const text=(s,min,max)=>typeof s==='string' && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s) && s.trim().length>=min && s.trim().length<=max
const personal=s=>/(?:[\w.-]+@[\w.-]+\.\w+|(?:\d[\s()+.-]*){7,}|\b\d{4,6}\b|https?:\/\/|[\w-]{32,})/i.test(asciiDigits(s))
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}})
const fail=(error,status=400)=>reply({error},status)
const unavailable=()=>fail('This record is unavailable.',404)
const notOpen=()=>fail('This report has already been updated. Refresh to see the result.',409)

// These notices are public. The audience is a display filter, never an
// authorization boundary. Return only the active, user-facing fields.
export function readBulletin(office,audience,now) {
  const item=office?.bulletin
  if (!['rider','driver','all'].includes(audience) || !item || !(item.expiresAt>now)
    || (audience!=='all' && item.audience!=='all' && item.audience!==audience)) return {bulletin:null}
  const {id,message,createdAt,expiresAt}=item
  return {bulletin:{id,message,audience:item.audience,createdAt,expiresAt}}
}

const publicCase=({driverHash,plate,fareCents,penalty,...report},driver=false)=>driver ? report : {...report,...(penalty && {penalty})}
function refundRate(snapshot) {
  const percent=snapshot.catalog?.rules?.refundPercent
  return Number.isInteger(percent) && percent>0 && percent<=100 ? percent : 0
}

// The in-app office uses a compact decision queue. Show the refund amount
// before approval without sending any additional ride or wallet details.
async function officeView({cases,payments,topUps=[]},snapshot,read) {
  const reports=cases.filter(c=>c.type!=='lost').map(({driverHash,...report})=>report)
  const refunded=new Map(topUps.filter(t=>t.method==='refund').map(t=>[t.rideId,t.amountCents]))
  const rate=refundRate(snapshot)
  const open=new Set(reports.filter(r=>rate && r.status==='open' && !refunded.has(r.rideId)).map(r=>r.rideId))
  const archived=open.size && snapshot.archives?.some(a=>a.ids.some(id=>open.has(id)))
  const source=archived ? await read(false,{action:'adminOverview'}) : snapshot
  const receipts=new Map(source.rides.filter(r=>open.has(r.id)).map(r=>[r.id,r]))
  for (const entry of reports) {
    if (refunded.has(entry.rideId)) entry.refundedCents=refunded.get(entry.rideId)
    if (open.has(entry.rideId)) entry.expectedRefundCents=Math.round(refundableFare(receipts.get(entry.rideId))*rate/100)
  }
  return {cases:reports,payments:payments.map(({driverHash,...payment})=>payment)}
}

// Join the current ledger to an authorized history in memory. In particular,
// a dispute on an archived ride must never be copied into a second wallet.
export function withCases(rides,office) {
  rides=withTips(rides,office)
  if (!office?.cases?.length) return rides
  const byRide=new Map()
  for (const c of office.cases) {
    if (!byRide.has(c.rideId)) byRide.set(c.rideId,[])
    byRide.get(c.rideId).push(publicCase(c))
  }
  return rides.map(r=>byRide.has(r.id) ? {...r,cases:byRide.get(r.id)} : r)
}

// The receipt is the single ledger entry for cash. Update the original
// document (including archived pages) so approval cannot credit twice.
async function reviewCashTopUp(body,read,write,now) {
  const {action,id,decision,amountCents,collector}=body
  if (typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id) ||
      !['confirmed','rejected'].includes(decision) || !validAmount(amountCents) ||
      (!validCollector(collector) && !(collector===undefined && decision==='rejected'))) {
    return fail('Check the cash top-up amount, collector and decision.')
  }
  for (let attempt=0;attempt<6;attempt++) {
    const snapshot=await read(true,{action,id})
    const ride=snapshot.rides.find(r=>r.id===id)
    if (!cashEligible(ride) || !ride.cashTopUp) return unavailable()
    const deposit=ride.cashTopUp
    if (deposit.status!=='pending') return fail('This cash top-up has already been reviewed.',409)
    if (deposit.amountCents!==amountCents || (deposit.collector!==undefined && deposit.collector!==collector)) {
      return fail('The amount or collector differs from the receipt. Refresh and check the request.',409)
    }
    // Only an older request with no recorded recipient can be assigned here.
    if (decision==='confirmed') deposit.collector=collector
    deposit.status=decision
    deposit.reviewedAt=now()
    if (await write(snapshot.rides,snapshot.version,snapshot)) return reply({ok:true})
  }
  return fail('Another update was saved. Refresh and try again.',409)
}

// Archived receipts are read-only evidence. Only the root ledger changes,
// so a manual refund and a dispute approval always contend on the same write.
async function receipt(snapshot,read,id) {
  const page=snapshot.archives?.some(a=>a.ids.includes(id))
    ? await read(false,{action:'refundReceipt',id}) : snapshot
  return page.rides.find(r=>r.id===id)
}

// Ledger writes share the root queue's ETag with bookings and wallet holds.
// A losing write reloads balances and permissions, but reuses the provider
// verdict only if the receipt facts are unchanged.
export async function handleOffice({body,owner,profile,driver,staffRole,read,write,now,reviewEnv,reviewFetch,accountActivity,pendingDocuments,riderAccount,suspended,riderName,activeRider,registeredRider}) {
  const {action,id}=body
  if (action==='staffQueue') {
    if (!['finance','support'].includes(staffRole))return fail('Staff access required.',403)
    const overview=adminOverview(await read(false,{action:'adminOverview'}),now())
    const pending=rows=>(rows??[]).filter(row=>row.status==='pending')
    if (staffRole==='support')return reply({driverReports:pending(overview.driverReports)})
    // Explicitly select review fields. A future internal credit type or
    // staff-only note must never enter a finance reviewer's response.
    const topUps=pending(overview.topUps)
      .filter(row=>['bank','easypaisa','jazzcash','cashTopUp'].includes(row.method))
      .map(({id,method,rideId,riderId,rider,collector,plate,amountCents,createdAt,status,reference,account})=>({
        id,method,rideId,riderId,rider,collector,plate,amountCents,createdAt,status,reference,
        ...(account && {account:{title:account.title,bank:account.bank,number:account.number}}),
      }))
    return reply({payments:pending(overview.payments),topUps})
  }
  if (action==='adminOverview') {
    const snapshot=await read(false,{action})
    const time=now()
    const {bulletin}=readBulletin(snapshot.office,'all',time)
    const pendingMerchants=snapshot.office?.merchantApplications?.filter(a=>a.status==='pending').length
    return reply({...adminOverview(snapshot,time),...(pendingMerchants && {pendingMerchants}),...adminPassengerReports(snapshot.office),...recentActivity(snapshot.office,accountActivity),...(bulletin && {bulletin}),...(pendingDocuments>0 && {pendingDocuments})})
  }
  if (action==='reviewCashTopUp') return reviewCashTopUp(body,read,write,now)
  const groupAction=groupActions.includes(action)
  if (action==='buyRiderPass' && (!riderAccount || suspended)) return fail('Sign in to an active rider account to buy a pass.',403)
  if (groupAction && (!riderAccount || suspended)) return fail('Sign in to an active rider account to manage groups.',403)
  const writing=!['passengerReports','office','driverFunds','driverCases','driverSafety','riderGroups'].includes(action)
  let cached
  async function assess(report,ride) {
    const identity=JSON.stringify([ride.id,ride.fare,report.type,report.topic,report.description,report.driverReply?.answer,report.driverReply?.note])
    if (cached?.identity!==identity) {
      const assessment=await reviewCase({report,ride,env:reviewEnv,fetchImpl:reviewFetch})
      cached={identity,assessment}
    }
    return cached.assessment
  }
  for (let attempt=0;attempt<6;attempt++) {
    const snapshot=await read(writing,{action:'list'})
    const book=snapshot.office ?? {payments:[],cases:[]}
    const {payments,cases}=book
    const time=now()
    const history=async(driver,account=owner)=>{
      const query={action:driver?'driverHistory':'riderHistory',owner:account,profile}
      const {rides}=snapshot.archives?.length ? await read(false,query) : snapshot
      const owned=rides.filter(r=>driver ? r.driverHash===account : r.historyOwner ? r.historyOwner===profile : r.owner===owner)
      return driver ? withTips(owned,book) : withRewards(withCases(owned,book),rides,profile)
    }
    const fundsFor=(rides,driverHash)=>({
      ...driverFunds(rides,payments.filter(p=>p.driverHash===driverHash),time,book.payouts?.filter(p=>p.driverHash===driverHash)),
      duesStatus:duesStatus(book,driverHash),
      rewardWallet:rewardWallet(book,driverHash),
      ...driverPassView(book,driverHash,snapshot.catalog?.rules,time),
    })
    let result
    if (action==='saveDuesLimit') {
      if(staffRole)return fail('Fleet owner access required.',403)
      const error=saveDuesLimit(book,body,fail)
      if(error)return error
      snapshot.office=book
      if(await write(snapshot.rides,snapshot.version,snapshot))return reply({ok:true})
      continue
    }
    if (action==='office') return reply(await officeView(book,snapshot,read))
    if (action==='driverCases') return reply({cases:cases.filter(c=>c.driverHash===owner).map(c=>publicCase(c,true))})
    if (action==='passengerReports') {
      const reports=(book.passengerReports??[]).filter(r=>r.driverHash===owner && (id===undefined || r.rideId===id))
      return reply({reports:reports.map(passengerReportView)})
    }
    if (action==='reportPassenger') {
      if (typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id)) return fail('Select a valid ride.')
      const {topic,description}=body
      if (!['safety','conduct','damage','payment','other'].includes(topic)) return fail('Choose a passenger report topic.')
      if (!text(description,5,500) || personal(description)) return fail('Use 5–500 characters without contact details, codes or links.')
      const ride=await receipt(snapshot,read,id)
      if (!ride) return unavailable()
      const report=passengerReport(book,ride,owner,ref(),topic,description,time)
      if (report===false) return fail('You already reported this passenger for this ride.',409)
      if (!report) return unavailable()
      result={report:passengerReportView(report)}
    } else if (action==='reviewPassengerReport' || action==='setGuestBlock') {
      if (staffRole) return fail('Fleet owner access required.',403)
      const report=book.passengerReports?.find(r=>r.id===id)
      if (!report) return unavailable()
      if (action==='reviewPassengerReport') {
        if (report.status!=='pending') return notOpen()
        if (!['resolved','dismissed'].includes(body.decision) || !text(body.resolution,5,300) || personal(body.resolution))
          return fail('Choose a decision and explain it in 5–300 characters without personal details or codes.')
        Object.assign(report,{status:body.decision,resolution:body.resolution.trim(),reviewedAt:time})
      } else {
        const {blocked,reason}=body
        if (typeof blocked!=='boolean' || (blocked && (!text(reason,3,200) || personal(reason))))
          return fail('Enter a block reason of 3–200 characters without contact details, codes or links.')
        if (guestBlocked(book,report.profile)===blocked) return fail('Access changed. Refresh and try again.',409)
        if (blocked) {
          if (!registeredRider || await registeredRider(report.profile))
            return fail('This passenger has a registered account. Refresh and manage access in Accounts.',409)
          const blocks=book.guestBlocks??=[]
          blocks.push({profile:report.profile,reportId:id,reason:reason.trim(),blockedAt:time})
        } else book.guestBlocks=book.guestBlocks.filter(b=>b.profile!==report.profile)
      }
      result={ok:true}
    } else if (action==='buyRiderPass') {
      result=buyRiderPass({book,body,profile,time,rules:snapshot.catalog?.rules,rides:await history(false)})
      if (result.error) return fail(result.error,result.status)
      if (result.duplicate) return reply(result)
    } else if (groupAction) {
      result=await riderGroups({book,body,profile,riderName,time,rules:snapshot.catalog?.rules,rides:await history(false),activeRider})
      if (result.error) return fail(result.error,result.status)
      if (!writing || result.transfer?.duplicate) return reply(result)
    } else if (action==='publishBulletin' || action==='clearBulletin') {
      // One public banner at a time. On retries only replace or clear the
      // exact banner previewed by this admin, including the empty state.
      const current=readBulletin(book,'all',time).bulletin?.id ?? null
      if (id!==current || (action==='clearBulletin' && !current))
        return fail('The broadcast changed. Refresh and check the current message.',409)
      if (action==='clearBulletin') delete book.bulletin
      else {
        const {audience,message,minutes}=body
        if (!['rider','driver','all'].includes(audience)) return fail('Choose who should see the broadcast.')
        if (![15,60,360,1440].includes(minutes)) return fail('Choose a valid broadcast duration.')
        if (!text(message,3,240) || personal(message) || /[<>\u202a-\u202e]/u.test(message))
          return fail('Enter 3–240 characters of plain text without personal details, codes or links.')
        book.bulletin={id:ref(),message:message.trim().replace(/\s+/g,' '),audience,createdAt:time,expiresAt:time+minutes*60_000}
      }
      result={ok:true,...readBulletin(book,'all',time)}
    } else if (action==='adminRefundRide') {
      if (typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id)) return fail('Select a valid ride.')
      if (!text(body.reason,5,300) || personal(body.reason)) return fail('Explain the refund in 5–300 characters without contact details or codes.')
      const ride=await receipt(snapshot,read,id)
      if (!ride) return unavailable()
      result=refundRide(book,ride,body.amountCents,body.reason.trim(),time)
      if (result.error) return fail(result.error,result.status)
    } else if (safetyActions.includes(action)) {
      const {driverId,topic,description}=body
      const blocking=action==='setDriverBlock'
      const preference=blocking || action==='setDriverFavourite'
      const enabled=blocking ? body.blocked : body.favourite
      if (id!==undefined && (typeof id!=='string' || !/^[a-f0-9]{24}$/.test(id))) return fail('Select a valid ride.')
      if (preference && typeof enabled!=='boolean') return fail('Choose a driver preference.')
      if (writing && (typeof driverId!=='string' || !/^[a-f0-9]{16}$/.test(driverId))) return fail('Select a valid driver.')
      if (!id && (action==='reportDriver' || (preference && enabled))) return fail('Select a ride first.')
      // Read the actual assignment on every conditional retry. An old screen
      // must never target a replacement driver, even on the same ride ID.
      const ride=id ? (await history(false)).find(r=>r.id===id) : undefined
      if (id && !ride) return unavailable()
      if (!writing) return reply(safetyView(book,profile,ride))
      if (ride && (!ride.driverHash || fleetDriverId(ride.driverHash)!==driverId)) {
        return fail('The driver changed. Refresh the ride and check the assignment.',409)
      }
      if (preference) {
        if (!setDriverPreference(book,profile,owner,ride,driverId,blocking,enabled,time)) {
          return fail('Unblock this driver before adding them to favourites.',409)
        }
      } else {
        if (!['safety','conduct','vehicle','payment','other'].includes(topic)) return fail('Choose a driver report topic.')
        if (!text(description,5,500) || personal(description)) return fail('Use 5–500 characters without contact details, codes or links.')
        if (!addDriverReport(book,profile,ride,ref(),topic,description,time)) return fail('This driver was already reported for this ride.',409)
      }
      result=safetyView(book,profile,ride)
    } else if (action==='reviewDriverReport') {
      const report=book.driverReports?.find(r=>r.id===id)
      if (!report) return unavailable()
      if (report.status!=='pending') return notOpen()
      if (!['resolved','dismissed'].includes(body.decision) || !text(body.resolution,5,300) || personal(body.resolution)) {
        return fail('Choose a decision and explain it in 5–300 characters without personal details or codes.')
      }
      report.status=body.decision
      report.resolution=body.resolution.trim()
      report.reviewedAt=time
      result={ok:true}
    } else if (['requestTopUp','reviewTopUp','saveTopUpAccounts'].includes(action)) {
      result=updateTransfers(book,body,profile,time)
      if (result.error) return fail(result.error,result.status)
    } else if (action==='requestDriverPass') {
      if (suspended) return fail('This account is suspended. Contact Roam support.',403)
      const pass=requestPass(book,owner,driver,snapshot.catalog?.rules,body,time)
      if (pass.error) return fail(pass.error,pass.status)
      result=fundsFor(await history(true),owner)
      if (pass.retry) return reply(result)
    } else if (action==='reviewDriverPass') {
      result=reviewPass(book,body,time)
      if (result.error) return fail(result.error,result.status)
    } else if (action==='requestPayout') {
      const {amountCents,requestId}=body
      if (!validAmount(amountCents) || typeof requestId!=='string' || !/^[a-f0-9]{32}$/.test(requestId)) {
        return fail('Check the requested payout amount.')
      }
      const rides=await history(true)
      const current=fundsFor(rides,owner)
      const payouts=book.payouts ??= []
      const existing=payouts.find(p=>p.driverHash===owner && p.requestId===requestId)
      if (existing) {
        if (existing.amountCents!==amountCents) return fail('This request already has a different amount.',409)
        return reply(current)
      }
      if (current.pendingPayoutCents) return fail('Wait for your pending payout to be reviewed.',409)
      if (amountCents>(current.payoutAvailableCents ?? 0)) return fail('This amount exceeds your available payout. Refresh your balance.',409)
      payouts.unshift({id:ref(),requestId,driverHash:owner,amountCents,status:'pending',createdAt:time})
      result=fundsFor(rides,owner)
    } else if (action==='reviewPayout') {
      const payout=book.payouts?.find(p=>p.id===id)
      if (!payout) return unavailable()
      if (payout.status!=='pending') return fail('This payout has already been reviewed.',409)
      if (payout.amountCents!==body.amountCents) return fail('The payout amount changed. Refresh and check the request.',409)
      if (!['confirmed','rejected'].includes(body.decision)) return fail('Choose a payout decision.')
      if (body.decision==='confirmed') {
        const reference=typeof body.transferReference==='string' ? body.transferReference.trim() : ''
        const compact=reference.replace(/[._/-]/g,'')
        if (body.verified!==true || !/^[a-z0-9._/-]{4,48}$/i.test(reference) || compact.length<4 ||
          /^(?:PK\d{2}[A-Z]{4}\w{16}|\d{13,}|0?3\d{9}|923\d{9})$/i.test(compact)) {
          return fail('Verify the transfer and enter its reference only. Never enter bank or phone details.')
        }
        if (bankReferenceUsed(book,reference)) return fail('This transfer reference has already been confirmed.',409)
        // New collections between the request and review may reduce the debt.
        // Recompute against this driver's full history on every write retry.
        const current=fundsFor(await history(true,payout.driverHash),payout.driverHash)
        if (payout.amountCents > -current.balanceCents) return fail('The amount owed has decreased. Refresh and reconcile before recording a transfer.',409)
        payout.method='transfer'
        payout.reference=reference
      }
      payout.status=body.decision
      payout.reviewedAt=time
      result={ok:true}
    } else if (action==='driverFunds' || action==='payCompany') {
      const rides=await history(true)
      const funds=()=>fundsFor(rides,owner)
      const current=funds()
      if (action==='driverFunds') return reply(current)
      const {method,amountCents,reference}=body
      if (!['cash','transfer'].includes(method) || !text(reference,3,80) || /[\r\n\t]/.test(reference)) {
        return fail('Choose a payment method and enter a receipt or transfer reference.')
      }
      const receiptKey=refKey(reference.trim())
      if (!receiptKey) return fail('Enter a valid receipt or transfer reference.')
      // A rejection releases the reservation. Keep the original decision in
      // history so a correction with the real receipt can be reviewed again.
      const confirmed=method==='transfer' ? bankReferenceUsed(book,reference) : cashReferenceUsed(book,reference)
      if (confirmed || current.payments.some(p=>p.status!=='rejected' && refKey(p.reference)===receiptKey)) {
        return fail('This payment reference was already submitted. Check your payment history.',409)
      }
      if (!Number.isSafeInteger(amountCents) || amountCents<=0 || amountCents>maxCashCents || amountCents>current.availableCents) {
        return fail('Check the amount available to pay. Payments awaiting confirmation are already reserved.',409)
      }
      if (body.commissionOnly===true && amountCents>current.commissionWallet.payableCents) {
        return fail('Your unpaid commission changed. Refresh Company and check the amount.',409)
      }
      const last=rides.filter(r=>r.driver?.plate).sort((a,b)=>b.createdAt-a.createdAt)[0]
      payments.unshift({id:ref(),driverHash:owner,plate:last?.driver?.plate ?? 'Unknown',reference:reference.trim(),method,amountCents,status:'pending',createdAt:time})
      result=funds()
    } else if (action==='reviewPayment') {
      const payment=payments.find(p=>p.id===id)
      if (!payment) return unavailable()
      if (payment.status!=='pending') return fail('This payment has already been reviewed.',409)
      if (!['confirmed','rejected'].includes(body.decision)) return fail('Choose a payment decision.')
      if (body.decision==='confirmed' && payment.method==='transfer' && bankReferenceUsed(book,payment.reference)) {
        return fail('This bank reference has already been confirmed.',409)
      }
      if (body.decision==='confirmed' && payment.method==='cash' && cashReferenceUsed(book,payment.reference)) {
        return fail('This cash receipt has already been confirmed.',409)
      }
      payment.status=body.decision
      payment.reviewedAt=time
      result=staffRole ? {ok:true} : await officeView(book,snapshot,read)
    } else if (action==='reportRide') {
      const {type,topic,description}=body
      if (typeof type!=='string' || !Object.hasOwn(topics,type) || !topics[type].includes(topic)) return fail('Select a report topic.')
      if (body.consent!==true || !text(description,5,500) || personal(description)) return fail('Use 5–500 characters without contact details, long numbers, codes or links, and agree to share the report.')
      const rides=await history(false)
      const ride=rides.find(r=>r.id===id && r.status==='completed' && r.driverHash)
      if (!ride) return unavailable()
      if (cases.some(c=>c.rideId===id && (c.type==='lost')===(type==='lost'))) return fail('A report of this kind already exists for this ride.',409)
      const fareCents=Math.max(0,tripFareCents(ride.fare))
      const report={id:ref(),rideId:id,type,topic,description:description.trim(),createdAt:time,status:'open',
        driverHash:ride.driverHash,plate:ride.driver?.plate ?? 'Unknown',fareCents}
      report.assessment=await assess(report,ride)
      if (type==='fare' && report.assessment.source==='ai' && report.assessment.verdict==='contradicted' && recordContradicts(report,ride)) {
        const totalCents=Math.round(fareCents/10)
        const walletPaidCents=Math.min(walletState(rides,time,book.topUps,profile).walletBalanceCents,totalCents)
        report.penalty={totalCents,walletPaidCents,deferredCents:totalCents-walletPaidCents}
        report.status='false'
        report.resolution='The AI assessment and the paid receipt both contradict the selected claim.'
        report.resolvedAt=now()
      }
      cases.unshift(report)
      result={report:publicCase(report)}
    } else {
      const report=cases.find(c=>c.id===id)
      if (!report) return unavailable()
      const lost=report.type==='lost'
      if (action==='caseReply') {
        if (report.driverHash!==owner) return unavailable()
        if (report.driverReply || report.status!=='open') return notOpen()
        const {answer,note}=body
        if (body.consent!==true || !(lost ? ['found','not_found','unsure'] : ['agree','disagree','unsure']).includes(answer)
          || !text(note,3,300) || personal(note)) return fail('Choose a response and enter 3–300 characters without contact details, long numbers, codes or links.')
        const ride=(await history(true)).find(r=>r.id===report.rideId && r.status==='completed')
        if (!ride) return unavailable()
        report.driverReply={answer,note:note.trim(),at:time}
        report.assessment=await assess(report,ride)
        // A reply is additional evidence for the reviewer, never authority to debit.
        result={report:publicCase(report,true)}
      } else if (action==='resolveItem') {
        if (!lost || !(await history(false)).some(r=>r.id===report.rideId)) return unavailable()
        if (report.status!=='open') return notOpen()
        if (!['closed','returned'].includes(body.result)) return fail('Choose a lost item outcome.')
        report.status=body.result
        report.resolvedAt=time
        result={report:publicCase(report)}
      } else if (action==='reviewCase') {
        if (lost) return unavailable()
        if (report.status!=='open') return notOpen()
        if (body.replyAt!==(report.driverReply?.at ?? null)) return fail('The driver’s reply changed. Refresh and review it before deciding.',409)
        if (!['supported','inconclusive','false'].includes(body.decision) || !text(body.resolution,5,300) || personal(body.resolution)) {
          return fail('Choose a decision and explain it in 5–300 characters without personal details or codes.')
        }
        let credit
        if (body.decision==='supported' && ['fare','ride'].includes(report.type)) {
          const percent=refundRate(snapshot)
          const refunded=book.topUps?.some(t=>t.method==='refund' && t.rideId===report.rideId)
          const ride=percent && !refunded ? await receipt(snapshot,read,report.rideId) : undefined
          const amount=ride ? Math.round(refundableFare(ride)*percent/100) : 0
          if ((body.expectedRefundCents??0)!==amount) {
            return fail('The refund amount changed. Refresh and review the dispute again.',409)
          }
          if (amount>0) {
            const refund=refundRide(book,ride,amount,body.resolution.trim(),time,true)
            if (refund.error) return fail(refund.error,refund.status)
            credit=refund.credit
          }
        }
        report.status=body.decision
        report.resolution=body.resolution.trim()
        report.resolvedAt=time
        result={...await officeView(book,snapshot,read),...(credit && {credit})}
      } else return fail('Unknown office action.')
    }
    snapshot.office=book
    if (await write(snapshot.rides,snapshot.version,snapshot)) return reply(result)
  }
  return fail('Another update was saved. Refresh and try again.',409)
}
