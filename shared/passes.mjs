import {randomBytes} from 'node:crypto'
import {bankReferenceUsed,cashReferenceUsed,validAmount} from './top-ups.mjs'
import {fleetDriverId,label} from './driver-safety.mjs'

const term=30*86400000
const active=(entry,time)=>entry.status==='confirmed' && entry.reviewedAt<=time && time<entry.expiresAt
const validRate=n=>Number.isInteger(n)&&n>=0&&n<100

// A pass sets a ceiling, including zero. Never treat a zero cap as "no pass".
// Once paid, a term keeps the price and cap the driver agreed to.
export function driverPassRate(book,owner,time) {
  const entry=book?.driverPasses?.find(p=>p.driverHash===owner&&active(p,time))
  return entry&&validRate(entry.percent)?entry.percent:null
}
function offer(rules) {
  const {driverPassCents:feeCents,driverPassPercent:percent}=rules??{}
  return validAmount(feeCents)&&validRate(percent)?{feeCents,percent}:null
}
function receipt({id,method,reference,feeCents,percent,createdAt,status,reviewedAt,expiresAt}) {
  return {id,method,reference,feeCents,percent,createdAt,status,reviewedAt,expiresAt}
}
export function driverPassView(book,owner,rules,now) {
  const entries=(book.driverPasses??[]).filter(p=>p.driverHash===owner)
  const plan=offer(rules)
  if (!plan&&!entries.length) return {}
  return {driverPass:{plan,now,entries:entries.map(receipt)}}
}
export function adminPasses(book) {
  if (!book?.driverPasses?.length) return {}
  return {driverPasses:book.driverPasses.map(entry=>({...receipt(entry),driverId:fleetDriverId(entry.driverHash),
    plate:entry.plate,name:entry.name}))}
}
function alreadyUsed(book,method,reference) {
  return method==='transfer'?bankReferenceUsed(book,reference):cashReferenceUsed(book,reference)
}
const invalid=error=>({error,status:400})
const conflict=error=>({error,status:409})

export function requestPass(book,owner,driver,rules,body,time) {
  const {method,feeCents,percent,requestId}=body
  const reference=typeof body.reference==='string'?body.reference.trim():''
  const compact=reference.replace(/[._/-]/g,'')
  if(!['cash','transfer'].includes(method)||typeof requestId!=='string'||!/^[a-f0-9]{32}$/.test(requestId)||
    !/^[a-z0-9._/-]{4,48}$/i.test(reference)||compact.length<4||
    /^(?:PK\d{2}[A-Z]{4}\w{16}|\d{13,}|0?3\d{9}|923\d{9})$/i.test(compact)) {
    return invalid('Use only the payment reference, without bank or phone details.')
  }
  const entries=book.driverPasses??=[]
  const retry=entries.find(p=>p.driverHash===owner&&p.requestId===requestId)
  if(retry) {
    if(retry.method!==method||retry.reference!==reference||retry.percent!==percent||retry.feeCents!==feeCents)
      return conflict('This request already has different terms. Refresh your earnings.')
    return {retry:true}
  }
  const plan=offer(rules)
  if(!plan||plan.feeCents!==feeCents||plan.percent!==percent)return conflict('The pass offer changed. Refresh before submitting.')
  if(entries.some(p=>p.driverHash===owner&&(p.status==='pending'||active(p,time))))
    return conflict('You already have a pending or active driver pass.')
  if(alreadyUsed(book,method,reference))return conflict('This payment reference has already been confirmed.')
  entries.unshift({id:randomBytes(16).toString('hex'),driverHash:owner,requestId,
    name:label(driver?.name,'Driver'),plate:label(driver?.plate,'Unknown'),
    method,reference,feeCents,percent,createdAt:time,status:'pending'})
  return {ok:true}
}
export function reviewPass(book,body,time) {
  const {id,decision,feeCents,percent,verified}=body
  const pass=book.driverPasses?.find(p=>p.id===id)
  if(!pass)return {error:'Driver pass request not found.',status:404}
  if(pass.status!=='pending')return conflict('This pass request was already reviewed.')
  if(pass.feeCents!==feeCents||pass.percent!==percent)return conflict('Refresh and check the pass terms.')
  if(!['confirmed','rejected'].includes(decision)||verified!==true)return invalid('Verify the receipt and select a decision.')
  if(decision==='confirmed') {
    if(alreadyUsed(book,pass.method,pass.reference))return conflict('This payment reference has already been confirmed.')
    if(driverPassRate(book,pass.driverHash,time)!==null)return conflict('This driver already has an active pass.')
    pass.expiresAt=time+term
  }
  pass.status=decision
  pass.reviewedAt=time
  return {ok:true}
}
