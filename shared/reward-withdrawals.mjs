import {createHash,randomBytes} from 'node:crypto'
import {bankRecipient,mobileRecipient,withdrawalName} from './change-recipient.mjs'
import {fleetDriverId,label} from './driver-safety.mjs'
import {driverFunds} from './funds.mjs'
import {withTips} from './totals.mjs'
import {bankReferenceUsed,cashReferenceUsed,refKey} from './top-ups.mjs'

const invalid=error=>({error,status:400})
const conflict=error=>({error,status:409})
const id=()=>randomBytes(16).toString('hex')
export const challenge=item=>item.kind==='weekly' || item.kind==='category'
// Automatic approvals predate admin review. They cannot fund a withdrawal.
export function reviewState(item) {
  return challenge(item) && item.status==='approved' && !Number.isSafeInteger(item.reviewedAt)
    ? 'pending' : item.status
}
export const remaining=item=>item.amountCents-(item.withdrawnCents??0)-(item.offsetCents??0)

// This fleet setting has its own revision so editing a challenge cannot
// invalidate the minimum or restore an older value during a concurrent save.
export const withdrawalMinimum=book=>book.withdrawalMinimum??{minimumCents:0,revision:0}

export function saveWithdrawalMinimum(book,{minimumCents,revision}) {
  if (!Number.isSafeInteger(minimumCents) || minimumCents<0)
    return invalid('Enter a nonnegative withdrawal minimum in whole paisa.')
  if (revision!==withdrawalMinimum(book).revision)
    return conflict('The withdrawal minimum changed. Close this window and refresh driver rewards.')
  book.withdrawalMinimum={minimumCents,revision:revision+1}
}

// Only the owner's explicit details request can include the destination.
// Completed and rejected requests retain just the method and last four digits.
export function withdrawalView(row) {
  const {id,driverHash,driverName,plate,amountCents,method,accountLast4,status,createdAt,
    reviewedAt,reviewNote,approvedAt,offsetCents,offsetReference,transferCents,paidAt,paymentReference}=row
  return {id,driverId:fleetDriverId(driverHash),driverName,plate,amountCents,method,accountLast4,
    status,createdAt,reviewedAt,reviewNote,approvedAt,offsetCents,offsetReference,transferCents,paidAt,paymentReference}
}

export function requestWithdrawal(book,body,{owner,driver},items,time) {
  const {amountCents,method,requestId}=body
  if (!Number.isSafeInteger(amountCents) || amountCents<1 || typeof requestId!=='string' || !/^[a-f0-9]{64}$/.test(requestId))
    return invalid('Check the withdrawal amount and try again.')
  if (!['easypaisa','jazzcash','bank'].includes(method))return invalid('Select a withdrawal method.')
  const accountTitle=withdrawalName(body.accountTitle)
  const bankName=method==='bank'?withdrawalName(body.bankName):''
  const accountNumber=(method==='bank'?bankRecipient:mobileRecipient)(body.accountNumber)
  if (!accountTitle || (method==='bank' && !bankName) || !accountNumber)
    return invalid('Check your account title and payment details.')
  const destination={accountNumber,accountTitle,bankName}
  const fingerprint=createHash('sha256').update(JSON.stringify([requestId,method,amountCents,destination])).digest('hex')
  const entries=book.rewardWithdrawals??=[]
  const prior=entries.find(row=>row.driverHash===owner && row.requestId===requestId)
  if (prior)return prior.fingerprint===fingerprint ? {retry:true} : conflict('This withdrawal request already has different details.')

  // Honor accepted requests on retry. The limit applies to the requested
  // amount before any company dues are calculated at approval.
  if (amountCents<withdrawalMinimum(book).minimumCents)
    return conflict('This request is below the current withdrawal minimum. Check your wallet and edit the amount.')

  // A hold pins specific rewards so an ordinary direct payment cannot also
  // spend them. Oldest approvals are used first, including partial rewards.
  const claims=items.filter(item=>challenge(item) && reviewState(item)==='approved')
    .reverse().sort((a,b)=>a.reviewedAt-b.reviewedAt || a.createdAt-b.createdAt)
  let left=amountCents
  const parts=[]
  for (const claim of claims) {
    const held=claim.reservedCents??0
    const cents=Math.min(left,remaining(claim)-held)
    if (cents<=0)continue
    parts.push({claimId:claim.id,cents})
    claim.reservedCents=held+cents
    left-=cents
    if (!left)break
  }
  if (left)return conflict('This exceeds your available rewards. Refresh your wallet.')
  entries.unshift({id:id(),driverHash:owner,driverName:label(driver?.name,'Driver'),plate:label(driver?.plate,'Unknown'),
    requestId,fingerprint,amountCents,method,accountLast4:accountNumber.slice(-4),destination,parts,
    offsetCents:0,transferCents:amountCents,status:'pending',createdAt:time})
}

// Consume the held claims in the same conditional write as the corresponding
// company credit or external settlement. A rejection only releases open holds.
function applyHold(book,row,cents,kind,time,reference) {
  const claims=new Map(book.driverRewardItems.map(item=>[item.id,item]))
  for (const part of row.parts) {
    if (cents===0)break
    if (!part.cents)continue
    const claim=claims.get(part.claimId)
    if (!claim || claim.driverHash!==row.driverHash || reviewState(claim)!=='approved' ||
        !challenge(claim) || !(claim.reservedCents>=part.cents) || remaining(claim)<claim.reservedCents)
      return conflict('A reserved reward changed. Refresh the withdrawal.')
    const applied=Math.min(cents,part.cents)
    part.cents-=applied
    claim.reservedCents-=applied
    cents-=applied
    if (kind==='release')continue
    const field=kind==='company'?'offsetCents':'withdrawnCents'
    claim[field]=(claim[field]??0)+applied
    if (!remaining(claim)) Object.assign(claim,{status:'paid',paidAt:time,paymentReference:reference})
  }
  if (cents)return conflict('The reserved amount changed. Refresh the withdrawal.')
}

async function split(snapshot,read,row,time) {
  const {driverHash,amountCents}=row
  const book=snapshot.office
  const history=snapshot.archives?.length ? await read(false,{action:'driverHistory',owner:driverHash}) : snapshot
  const rides=withTips(history.rides.filter(ride=>ride.driverHash===driverHash),book)
  const owned=p=>p.driverHash===driverHash
  // Use the same amount as Pay company, excluding remittances under review.
  const {availableCents}=driverFunds(rides,book.payments.filter(owned),time,book.payouts?.filter(owned),{includeWallet:false})
  const offsetCents=Math.min(availableCents,amountCents)
  return {companyDueCents:availableCents,offsetCents,transferCents:amountCents-offsetCents}
}

export async function manageWithdrawal(snapshot,read,body,time,validNote,validReference) {
  const book=snapshot.office
  const row=book.rewardWithdrawals?.find(entry=>entry.id===body.id)
  if (!row)return {error:'Withdrawal not found.',status:404}
  const {action,decision,amountCents,note='',reference}=body
  if (!['approved','pending'].includes(row.status))return conflict('This withdrawal is closed.')
  if (action==='rewardWithdrawalDetails') {
    const preview=row.status==='pending'?await split(snapshot,read,row,time):{}
    return {withdrawal:{...withdrawalView(row),...row.destination,...preview}}
  }
  if (row.amountCents!==amountCents)return conflict('Refresh the withdrawal and check the amount.')
  // Free-text fields are retained in history. Do not copy a destination
  // back into them when entering a reason or a payment receipt.
  const entered=action==='payRewardWithdrawal'?reference:note
  if (typeof entered==='string' && refKey(entered).includes(refKey(row.destination.accountNumber)))
    return invalid('Leave account numbers out of notes and payment references.')
  if (action==='reviewRewardWithdrawal') {
    if (body.expectedStatus!==row.status)return conflict('This request changed. Refresh and check the status.')
    if (!['approved','rejected'].includes(decision) || !validNote(note) || (decision==='rejected' && note.trim().length<5))
      return invalid('To reject a withdrawal, enter a reason in 5–240 characters without personal details.')
    if (decision==='rejected') {
      const error=applyHold(book,row,row.transferCents,'release',time)
      if (error)return error
      row.status='rejected'
    } else {
      if (row.status!=='pending')return conflict('This withdrawal is already approved.')
      const {offsetCents,transferCents}=await split(snapshot,read,row,time)
      if (body.expectedOffsetCents!==offsetCents)
        return conflict('The amount due to Roam changed. Reopen the withdrawal to review the new split.')
      if (offsetCents) {
        const ref='RW-'+id().slice(0,16).toUpperCase()
        const error=applyHold(book,row,offsetCents,'company',time,ref)
        if (error)return error
        book.payments.unshift({id:id(),driverHash:row.driverHash,plate:row.plate,method:'reward',
          amountCents:offsetCents,reference:ref,status:'confirmed',createdAt:time,reviewedAt:time})
        row.offsetReference=ref
      }
      Object.assign(row,{offsetCents,transferCents,approvedAt:time,status:transferCents?'approved':'paid'})
      if (!transferCents)row.paidAt=time
    }
    Object.assign(row,{reviewNote:note.trim(),reviewedAt:time})
  } else if (action==='payRewardWithdrawal') {
    if (row.status!=='approved')return conflict('Approve this withdrawal before recording a transfer.')
    if (body.verified!==true || !validReference(reference))return invalid('Confirm the external transfer and enter its reference only.')
    if (bankReferenceUsed(book,reference) || cashReferenceUsed(book,reference))
      return conflict('This payment reference is already recorded.')
    const error=applyHold(book,row,row.transferCents,'transfer',time,reference)
    if (error)return error
    Object.assign(row,{status:'paid',paymentReference:reference,paidAt:time})
  }
  if (row.status==='paid' || row.status==='rejected') {
    delete row.destination
    delete row.parts
  }
}
