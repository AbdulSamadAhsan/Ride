import {createHash, randomBytes} from 'node:crypto'
import {mobileRecipient,bankRecipient} from './change-recipient.mjs'
import {maxCashCents} from './totals.mjs'
import {tripFareCents} from './customer.mjs'
import {asciiDigits} from './phone.mjs'

const methods=['easypaisa','jazzcash','bank']
const label=value=>typeof value==='string' && value.trim().length<=80 && !/[\x00-\x1f\x7f-\x9f]/.test(value) ? value.trim() : ''
export const validAmount=amount=>Number.isSafeInteger(amount) && amount>0 && amount<=maxCashCents
export const cashEligible=ride=>ride?.status==='completed' && !!ride.fare?.paidAt && !!ride.driverHash && !ride.guest
export const validCollector=value=>value==='driver' || value==='company'
// Use the same receipt identity for submissions and company confirmation.
export const refKey=value=>asciiDigits(value).toLowerCase().replace(/[\s._/\p{Dash_Punctuation}]/gu,'')

// Salaries, weekly awards and reimbursements are settled externally. Their
// references are consumed across both payment methods, even when no payment
// method was supplied. Expense receipts themselves are not payment records.
function settlementUsed(book,key) {
  return book.driverRewardItems?.some(p=>p.status==='paid' && refKey(p.paymentReference)===key)
    || book.rewardWithdrawals?.some(p=>(p.paymentReference && refKey(p.paymentReference)===key) ||
      (p.offsetReference && refKey(p.offsetReference)===key))
    || book.busPayroll?.some(account=>account.payments?.some(p=>refKey(p.reference)===key))
}

// A bank transfer must reconcile either a driver's company balance or a
// wallet deposit, never both. Re-run under the same version lock on approval.
export function bankReferenceUsed(book,reference) {
  const key=refKey(reference)
  return !!key && (settlementUsed(book,key) || [book.topUps ?? [],book.payments??[],book.payouts ?? [],book.driverPasses??[]].some(entries=>entries.some(item=>
    item.status==='confirmed' && ['bank','transfer'].includes(item.method) && refKey(item.reference)===key)))
}

export function cashReferenceUsed(book,reference) {
  const key=refKey(reference)
  return !!key && (settlementUsed(book,key) || [book.payments??[],book.driverPasses??[]].some(entries=>entries.some(item=>
    item.status==='confirmed' && item.method==='cash' && refKey(item.reference)===key)))
}

// A rider sees a receipt. Only the fleet can see the internal note. The
// original balance is retained solely for checking a retry of the same ID.
function topUpView(entry,admin) {
  if (['split','splitRefund','bus','busRefund'].includes(entry.method)) {
    const {id,method,amountCents,status,reference,createdAt,reviewedAt}=entry
    return {id,method,amountCents,status,reference,createdAt,reviewedAt}
  }
  if (entry.method==='group') {
    const {id,method,groupName,counterpart,amountCents,status,reference,createdAt,reviewedAt}=entry
    return {id,method,groupName,counterpart,amountCents,status,reference,createdAt,reviewedAt}
  }
  const {profile,note,expectedBalanceCents,...transfer}=entry
  if (!admin) return entry.distributedCents
    ? {...transfer,amountCents:entry.amountCents-entry.distributedCents} : transfer
  const riderId=createHash('sha256').update('roam:admin:rider:'+profile).digest('hex').slice(0,16)
  return {...transfer,riderId,...(note && {note})}
}

// Use the same receipt ID for an automatic refund before and after the
// unstarted departure is persisted as cancelled.
export function busRefund(debit,time) {
  const id=createHash('sha256').update('roam:bus-refund:'+debit.id).digest('hex').slice(0,32)
  return {id,profile:debit.profile,ticketId:debit.ticketId,reference:debit.reference,method:'busRefund',
    amountCents:-debit.amountCents,status:'confirmed',createdAt:time,reviewedAt:time}
}

// Never expose the wallet owner hash as an account identifier, even to admin.
export function transferView(office,profile,now=Date.now()) {
  if (!office?.topUpAccounts && !office?.topUps?.length) return {}
  const entries=(office.topUps ?? []).filter(t=>profile ? t.profile===profile : !['group','riderPass','split','splitRefund','bus','busRefund'].includes(t.method))
  if(profile) {
    const expired=entries.filter(t=>t.method==='bus' && now>t.autoRefundAt)
    for(const debit of expired)entries.push(busRefund(debit,debit.autoRefundAt))
    // Earlier pass purchases were appended. Sort the rider's copy only,
    // keeping historical entries and the original ledger order intact.
    entries.sort((a,b)=>b.createdAt-a.createdAt)
  }
  return {topUpAccounts:office.topUpAccounts,topUps:entries.map(t=>topUpView(t,!profile))}
}

// Refunds are tied to the original wallets, including when suspended.
// Never infer a wallet from an email, name or trip session.
export function refundableFare(ride) {
  const fare=ride?.fare
  if (ride?.status!=='completed' || !Number.isSafeInteger(fare?.paidAt) || fare.paidAt<=0
      || !['cash','wallet','transfer'].includes(fare.method)
      || typeof ride.historyOwner!=='string' || !/^[a-f0-9]{64}$/.test(ride.historyOwner)) return 0
  // The settled total already includes wallet + cash, discounts and waiting.
  // Exclude earlier debt and never use overpayments or separate cash deposits.
  const {totalCents,priorFeeCents=0,walletPaidCents=0}=fare
  if (![totalCents,priorFeeCents,walletPaidCents].every(n=>Number.isSafeInteger(n) && n>=0)
      || priorFeeCents>=totalCents || walletPaidCents>totalCents
      || (fare.method==='wallet' && walletPaidCents!==totalCents)) return 0
  const eligible=tripFareCents(fare)
  return Number.isSafeInteger(eligible) && eligible>0 && eligible<=totalCents-priorFeeCents ? eligible : 0
}

export function refundRide(book,ride,amountCents,reason,time,automatic=false) {
  const maximum=refundableFare(ride)
  if (!maximum) return {error:'This ride needs a completed payment and an original rider wallet.',status:409}
  const entries=book.topUps ??= []
  if (entries.some(t=>t.method==='refund' && t.rideId===ride.id)) {
    return {error:'This ride has already been refunded. Check the wallet history.',status:409}
  }
  if (!Number.isSafeInteger(amountCents) || amountCents<=0 || amountCents>maximum) {
    return {error:'Enter a refund up to the amount paid for this ride.',status:400}
  }
  const profile=ride.historyOwner
  const credits=entries.reduce((sum,t)=>t.profile===profile && t.status==='confirmed'?sum+t.amountCents-(t.distributedCents??0):sum,0)
  if (!Number.isSafeInteger(credits+amountCents)) return {error:'This refund exceeds the wallet limit.',status:409}
  const entry={id:randomBytes(16).toString('hex'),profile,method:'refund',rideId:ride.id,
    amountCents,reason,automatic,reference:'Ride #'+ride.id.slice(0,8).toUpperCase(),
    status:'confirmed',createdAt:time,reviewedAt:time}
  // Keep a single full refund for admin reporting and duplicate detection.
  // Return each wallet's proportional part to its original payer. The
  // booking wallet gets the rest, including the portion settled in cash.
  const returns=[]
  if (ride.fare.passengerWalletCents) {
    const payments=entries.filter(t=>t.method==='split' && t.rideId===ride.id && t.status==='confirmed')
      .sort((a,b)=>a.number-b.number)
    let paid=0,distributed=0
    for (const payment of payments) {
      paid-=payment.amountCents
      const running=Number((BigInt(paid)*BigInt(amountCents)+BigInt(Math.floor(maximum/2)))/BigInt(maximum))
      if (running>distributed) returns.push({
        id:randomBytes(16).toString('hex'),profile:payment.profile,method:'splitRefund',rideId:ride.id,
        amountCents:running-distributed,reference:payment.reference,status:'confirmed',createdAt:time,reviewedAt:time,
      })
      distributed=running
    }
    if (paid!==ride.fare.passengerWalletCents || paid>maximum) return {error:'Check the passenger payments before refunding.',status:409}
    if (distributed) entry.distributedCents=distributed
  }
  entries.unshift(entry,...returns)
  return {ok:true,credit:topUpView(entry,true)}
}

export function creditWallet(book,body,profile,balance,time) {
  const {id,amountCents,expectedBalanceCents,note=''}=body
  if (typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id) || !validAmount(amountCents) ||
      !Number.isSafeInteger(expectedBalanceCents) || expectedBalanceCents<0) {
    return {error:'Check the top-up amount and refresh the wallet balance.',status:400}
  }
  if (typeof note!=='string' || note.length>160 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(note))
    return {error:'Use a single line of up to 160 characters for the admin note.',status:400}
  const entries=book.topUps ??= []
  const previous=entries.find(t=>t.id===id)
  // Check for a committed request before checking the current balance, since
  // the rider may already have spent the credit when the response is retried.
  if (previous) {
    if (previous.method!=='admin' || previous.profile!==profile || previous.amountCents!==amountCents ||
        previous.expectedBalanceCents!==expectedBalanceCents || (previous.note ?? '')!==note.trim()) {
      return {error:'This top-up ID was already used. Check wallet activity before continuing.',status:409}
    }
    return {credit:topUpView(previous,true),duplicate:true}
  }
  if (balance.walletBalanceCents!==expectedBalanceCents)
    return {error:'The available balance changed. Refresh the wallet and review the amount again.',status:409}
  if (!Number.isSafeInteger(balance.walletBalanceCents+balance.walletReservedCents+amountCents))
    return {error:'This credit would exceed the wallet limit.',status:400}
  const reference='ADM-'+createHash('sha256').update('roam:admin:credit:'+id).digest('hex').slice(0,16).toUpperCase()
  const entry={id,profile,method:'admin',amountCents,expectedBalanceCents,reference,
    status:'confirmed',createdAt:time,reviewedAt:time,...(note.trim() && {note:note.trim()})}
  entries.unshift(entry)
  return {credit:topUpView(entry,true),duplicate:false}
}

// Called only inside the same conditional queue write used by bookings.
// A duplicate submission, approval or concurrent edit is rechecked on retry.
export function updateTransfers(book,body,profile,time) {
  const {action,method,amountCents,decision}=body
  const accounts=book.topUpAccounts ?? {revision:0}
  const invalid=error=>({error,status:400})
  const conflict=error=>({error,status:409})
  if (action==='saveTopUpAccounts') {
    const input=body.accounts
    if (!input || typeof input!=='object' || Array.isArray(input) ||
        Object.keys(input).some(key=>key!=='revision' && !methods.includes(key))) return invalid('Check the receiving accounts.')
    if (input.revision!==accounts.revision) return conflict('Receiving accounts changed. Refresh before saving.')
    const next={revision:accounts.revision+1}
    for (const channel of methods) {
      const entry=input[channel]
      if (entry===undefined) continue
      const title=label(entry?.title)
      const bank=channel==='bank' ? label(entry?.bank) : undefined
      const number=channel==='bank' ? bankRecipient(entry?.number) : mobileRecipient(entry?.number)
      if (!title || !number || (channel==='bank' && !bank)) return invalid('Enter the account title, a valid number and bank name for bank transfers.')
      next[channel]={title,number,...(bank && {bank})}
    }
    book.topUpAccounts=next
    return {accounts:next}
  }
  const entries=book.topUps ??= []
  if (action==='reviewTopUp') {
    const entry=entries.find(t=>t.id===body.id)
    if (!entry) return {error:'Transfer not found.',status:404}
    if (entry.status!=='pending') return conflict('This transfer has already been reviewed.')
    if (!['confirmed','rejected'].includes(decision)) return invalid('Select a transfer decision.')
    if (decision==='confirmed' && entry.method==='bank' && bankReferenceUsed(book,entry.reference))
      return conflict('This bank reference has already been confirmed.')
    entry.status=decision
    entry.reviewedAt=time
    return {ok:true}
  }
  if (action!=='requestTopUp' || !profile) return invalid('Sign in to request a transfer.')
  if (!methods.includes(method) || !accounts[method] || accounts.revision!==body.revision)
    return conflict('Payment details changed. Refresh your wallet and check the receiving account.')
  if (!validAmount(amountCents)) return invalid('Enter a valid top-up amount.')
  const reference=typeof body.reference==='string' ? body.reference.trim() : ''
  if (!/^[a-z0-9 ._/-]{3,64}$/i.test(reference) || !refKey(reference) || /^www\./i.test(reference) || /[\r\n\t]/.test(body.reference))
    return invalid('Check the transfer reference.')
  if ((method==='bank' && bankReferenceUsed(book,reference)) ||
      entries.some(t=>t.method===method && refKey(t.reference)===refKey(reference) && t.status!=='rejected'))
    return conflict('This reference was already submitted. Check your top-up history.')
  if (entries.filter(t=>t.profile===profile && t.status==='pending').length>=10)
    return conflict('Wait for the fleet to review your pending top-ups before submitting more.')
  entries.unshift({id:randomBytes(16).toString('hex'),profile,method,amountCents,reference,
    account:{...accounts[method]},status:'pending',createdAt:time})
  return {ok:true}
}
