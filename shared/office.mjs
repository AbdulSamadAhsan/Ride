import {randomBytes} from 'node:crypto'
import {recordContradicts,reviewCase} from './case-review.mjs'
import {walletState,maxCashCents} from './totals.mjs'
import {driverFunds} from './funds.mjs'
import {asciiDigits} from './phone.mjs'
import {bankReferenceUsed,cashEligible,updateTransfers,validAmount,validCollector} from './top-ups.mjs'
import {adminOverview} from './admin.mjs'

export const companyActions=['office','reviewCase','reviewPayment','adminOverview','reviewTopUp','reviewCashTopUp','saveTopUpAccounts']
export const driverOfficeActions=['driverCases','driverFunds','payCompany','caseReply']
export const riderOfficeActions=['reportRide','resolveItem','requestTopUp']
const topics={ride:['pickup','route','service'],fare:['wallet','amount','promo'],lost:['item']}
const ref=()=>randomBytes(16).toString('hex')
const text=(s,min,max)=>typeof s==='string' && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s) && s.trim().length>=min && s.trim().length<=max
const personal=s=>/(?:[\w.-]+@[\w.-]+\.\w+|(?:\d[\s()+.-]*){7,}|\b\d{4,6}\b|https?:\/\/|[\w-]{32,})/i.test(asciiDigits(s))
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}})
const fail=(error,status=400)=>reply({error},status)
const unavailable=()=>fail('This record is unavailable.',404)
const notOpen=()=>fail('This report has already been updated. Refresh to see the result.',409)
const publicCase=({driverHash,plate,fareCents,penalty,...report},driver=false)=>driver ? report : {...report,...(penalty && {penalty})}
const officeView=({cases,payments})=>({
  cases:cases.filter(c=>c.type!=='lost').map(({driverHash,...report})=>report),
  payments:payments.map(({driverHash,...payment})=>payment),
})

// Join the current ledger to an authorized history in memory. In particular,
// a dispute on an archived ride must never be copied into a second wallet.
export function withCases(rides,office) {
  if (!office?.cases.length) return rides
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

// Ledger writes share the root queue's ETag with bookings and wallet holds.
// A losing write reloads balances and permissions, but reuses the provider
// verdict only if the receipt facts are unchanged.
export async function handleOffice({body,owner,profile,read,write,now,reviewEnv,reviewFetch}) {
  const {action,id}=body
  if (action==='adminOverview') return reply(adminOverview(await read(false,{action}),now()))
  if (action==='reviewCashTopUp') return reviewCashTopUp(body,read,write,now)
  const writing=!['office','driverFunds','driverCases'].includes(action)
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
    const history=async(driver)=>{
      const query={action:driver?'driverHistory':'riderHistory',owner,profile}
      const {rides}=snapshot.archives?.length ? await read(false,query) : snapshot
      const owned=rides.filter(r=>driver ? r.driverHash===owner : r.historyOwner ? r.historyOwner===profile : r.owner===owner)
      return driver ? owned : withCases(owned,book)
    }
    let result
    if (action==='office') return reply(officeView(book))
    if (action==='driverCases') return reply({cases:cases.filter(c=>c.driverHash===owner).map(c=>publicCase(c,true))})
    if (['requestTopUp','reviewTopUp','saveTopUpAccounts'].includes(action)) {
      result=updateTransfers(book,body,profile,time)
      if (result.error) return fail(result.error,result.status)
    } else if (action==='driverFunds' || action==='payCompany') {
      const rides=await history(true)
      const funds=()=>driverFunds(rides,payments.filter(p=>p.driverHash===owner),time)
      const current=funds()
      if (action==='driverFunds') return reply(current)
      const {method,amountCents,reference}=body
      if (!['cash','transfer'].includes(method) || !text(reference,3,80) || /[\r\n\t]/.test(reference)) {
        return fail('Choose a payment method and enter a receipt or transfer reference.')
      }
      if (current.payments.some(p=>p.reference.toLowerCase()===reference.trim().toLowerCase())) {
        return fail('This payment reference was already submitted. Check your payment history.',409)
      }
      if (!Number.isSafeInteger(amountCents) || amountCents<=0 || amountCents>maxCashCents || amountCents>current.availableCents) {
        return fail('Check the amount available to pay. Payments awaiting confirmation are already reserved.',409)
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
      payment.status=body.decision
      payment.reviewedAt=time
      result=officeView(book)
    } else if (action==='reportRide') {
      const {type,topic,description}=body
      if (typeof type!=='string' || !Object.hasOwn(topics,type) || !topics[type].includes(topic)) return fail('Select a report topic.')
      if (body.consent!==true || !text(description,5,500) || personal(description)) return fail('Use 5–500 characters without contact details, long numbers, codes or links, and agree to share the report.')
      const rides=await history(false)
      const ride=rides.find(r=>r.id===id && r.status==='completed' && r.driverHash)
      if (!ride) return unavailable()
      if (cases.some(c=>c.rideId===id && (c.type==='lost')===(type==='lost'))) return fail('A report of this kind already exists for this ride.',409)
      const fareCents=Math.max(0,(ride.fare?.totalCents ?? 0) - (ride.fare?.priorFeeCents ?? 0))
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
        report.status=body.decision
        report.resolution=body.resolution.trim()
        report.resolvedAt=time
        result=officeView(book)
      } else return fail('Unknown office action.')
    }
    snapshot.office=book
    if (await write(snapshot.rides,snapshot.version,snapshot)) return reply(result)
  }
  return fail('Another update was saved. Refresh and try again.',409)
}
