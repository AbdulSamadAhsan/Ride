import { pickupFields } from '../shared/pakistan-time.mjs'

const amount=n=>Number.isSafeInteger(n) && n>=0 ? n : 0
export const monthKey=time=>pickupFields(time).slice(0,7)
const validId=id=>typeof id==='string' && /^[0-9a-f]{16}$/i.test(id)
const validTime=time=>Number.isSafeInteger(time) && time>0 && time<8e15

// Never use a guest history token (a bearer credential) as a storage key.
export async function toolsScope(token) {
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('History unavailable.')
  const bytes=new TextEncoder().encode('roam:rider-tools:v1:'+token)
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return 'roam.rider.tools.1.'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
}

export function splitFare(cents,count) {
  if (!Number.isSafeInteger(cents) || cents<0 || !Number.isInteger(count) || count<2 || count>12) return []
  const share=Math.floor(cents/count)
  return Array.from({length:count},(_,i)=>share+(i<cents%count?1:0))
}

// Use a strictly limited projection even when reading untrusted browser data.
// Wallet change and top-ups are credits, not spending. A deferred fee already
// included on a later receipt only counts when that receipt is paid.
function clean(row) {
  if (!row || !validId(row.ref) || !validTime(row.at) || !['Ride','Cancellation','Penalty','Tip','Refund'].includes(row.kind)) return
  const total=amount(row.total)
  if (row.kind==='Refund') return total ? {ref:row.ref,at:row.at,kind:'Refund',total} : undefined
  const wallet=Math.min(total,amount(row.wallet))
  const paid=!!row.paid
  const cash=row.split ? Math.min(amount(row.cash),total-wallet) : 0
  return {ref:row.ref,at:row.at,kind:row.kind,total,wallet,paid,
    ...(row.split && {split:true,cash}),
    due:paid?0:total-wallet-cash,transfer:paid && row.transfer===true,
    earlier:Math.min(amount(row.earlier),total)}
}

// The wallet is debited at completion. Cash can be collected in another
// month, including before the last passenger settles a split receipt.
function bookingRows({fare,expiresAt,split},ref) {
  const completed=expiresAt ?? fare.paidAt
  const booker=split?.shares[0]
  const wallet=amount(booker ? booker.walletCents : fare.walletPaidCents)
  const tip=amount(fare.bookingTipCents)
  const base=(booker ? booker.amountCents : fare.totalCents)-tip
  const cash=booker ? booker.cashCents : fare.paidAt ? fare.totalCents-wallet : 0
  const cashAt=booker?.cashAt ?? fare.paidAt ?? completed
  const payments=new Map()
  function post(kind,at,total,fromWallet=0,due=0) {
    if (!total) return
    const key=kind+at
    const row=payments.get(key) ?? {ref,at,kind,total:0,wallet:0,cash:0,paid:true,
      split:!!split,transfer:fare.method==='transfer'}
    row.total+=total
    row.wallet+=fromWallet
    row.cash+=total-fromWallet-due
    if (due) row.paid=false
    payments.set(key,row)
  }
  // Allocate only the booker's own payments to the tip. Cash covering
  // another passenger's outstanding share is always a ride expense.
  function charge(kind,total,fromWallet,collected) {
    post(kind,completed,fromWallet,fromWallet)
    post(kind,cashAt,collected)
    const due=total-fromWallet-collected
    if (due>0) post(kind,completed,due,0,due)
  }
  const rideWallet=Math.min(wallet,base)
  const rideCash=Math.min(cash,base-rideWallet)
  charge('Ride',base,rideWallet,rideCash)
  charge('Tip',tip,wallet-rideWallet,cash-rideCash)
  for (const share of split?.shares ?? []) {
    if (share.covered) post('Ride',share.cashAt ?? fare.paidAt ?? completed,share.cashCents)
  }
  let earlier=amount(fare.priorFeeCents)
  for (const row of payments.values()) {
    if (row.kind!=='Ride') continue
    row.earlier=Math.min(earlier,row.total)
    earlier-=row.earlier
  }
  return [...payments.values()]
}

export function financeRows(rides,topUps=[]) {
  const rows=[]
  // The same wallet entries can accompany each page of trip history.
  // Rider history already deducts refunded passenger shares from the booker's
  // credit. Use each wallet's own confirmed amount exactly once.
  const included=new Set()
  for (const entry of topUps) {
    if (entry.status!=='confirmed' || !/^[a-f0-9]{32}$/i.test(entry.id) || included.has(entry.id)) continue
    const debit=entry.method==='split'
    if (!debit && entry.method!=='refund' && entry.method!=='splitRefund') continue
    const total=amount(debit ? -entry.amountCents : entry.amountCents)
    const at=entry.reviewedAt ?? entry.createdAt
    if (!total || !validTime(at)) continue
    included.add(entry.id)
    // Passenger receipts omit the booking ID. Keep their short generated
    // reference and an opaque suffix, never the raw reference or reason.
    const code=/^Ride #([a-f0-9]{8}) · [2-6]$/i.exec(entry.reference)?.[1]
    const ref=entry.method==='refund' && /^[a-f0-9]{24}$/i.test(entry.rideId)
      ? entry.rideId.slice(0,16) : code ? code.toLowerCase()+entry.id.slice(0,8) : entry.id.slice(0,16)
    rows.push(debit ? {ref,at,kind:'Ride',split:true,total,wallet:total,paid:true}
      : {ref,at,kind:'Refund',total})
  }
  for (const ride of rides) {
    const ref=ride.id.slice(0,16)
    const fare=ride.fare
    if (ride.status==='completed' && fare) rows.push(...bookingRows(ride,ref))
    if (ride.status==='completed' && fare?.tipCents && fare.tippedAt) {
      rows.push({ref,kind:'Tip',at:fare.tippedAt,paid:true,total:fare.tipCents,wallet:fare.tipCents})
    }
    if (ride.status==='cancelled' && ride.cancellation?.walletPaidCents) {
      const total=ride.cancellation.walletPaidCents
      rows.push({ref,kind:'Cancellation',at:ride.expiresAt,paid:true,total,wallet:total})
    }
    for (const report of ride.cases ?? []) {
      const total=report.penalty?.walletPaidCents
      if (total) rows.push({ref,kind:'Penalty',at:report.resolvedAt ?? report.createdAt,paid:true,total,wallet:total})
    }
  }
  return rows.map(clean).filter(Boolean).sort((a,b)=>b.at-a.at)
}

// Keep a single business tag and reimbursement calculator per receipt,
// even if its payment entries are visible in two different months.
export function monthlyReceipts(rows,month) {
  const receipts=new Map()
  for(const row of rows) {
    if(row.kind!=='Ride')continue
    const receipt=receipts.get(row.ref) ?? {ref:row.ref,split:row.split,total:0,monthTotal:0,earlier:0,paid:true}
    receipt.total+=row.total
    receipt.earlier+=row.earlier
    if(!row.paid)receipt.paid=false
    if(monthKey(row.at)===month) {
      receipt.at??=row.at
      receipt.monthTotal+=row.total
    }
    receipts.set(row.ref,receipt)
  }
  // Use the lifetime refund for a ride's reimbursement request, even if
  // the refund was posted in a different month from the original payment.
  for (const row of rows) {
    if (row.kind!=='Refund')continue
    const receipt=receipts.get(row.ref)
    if (receipt)receipt.refunded=(receipt.refunded??0)+row.total
  }
  return [...receipts.values()].filter(r=>r.at).sort((a,b)=>b.at-a.at)
}

export function savedTools(data) {
  const tags=Array.isArray(data?.tags) ? [...new Set(data.tags.filter(validId))] : []
  const snapshot=validTime(data?.savedAt) && Array.isArray(data.rows)
  return {tags,...(snapshot && {savedAt:data.savedAt,rows:data.rows.map(clean).filter(Boolean)})}
}

export function spending(rows,tags,month) {
  const result={rides:0,fees:0,business:0,gross:0,refunds:0,wallet:0,due:0}
  for (const row of rows) {
    if (month && monthKey(row.at)!==month) continue
    if (row.kind==='Refund') {
      result.refunds+=row.total
      continue
    }
    const spent=row.total-row.due
    result.gross+=spent
    result.wallet+=row.wallet
    result.due+=row.due
    if(row.kind==='Ride') {
      result.rides+=spent
      if(tags.includes(row.ref))result.business+=spent
    } else if(row.kind==='Tip')result.tips=(result.tips ?? 0)+spent
    else result.fees+=spent
  }
  return {...result,total:result.gross-result.refunds}
}

export function historyCSV(rows,tags,includeRefunds=false) {
  // No address, name, report text, category or user-entered spreadsheet cells.
  const headings=['Date (PKT)','Reference','Type','Purpose','Status','Total PKR','Wallet PKR','Cash PKR','Transfer PKR','Due PKR']
  const fields=rows.map(clean).filter(row=>row&&(includeRefunds||row.kind!=='Refund')).map(row=>{
    const common=[pickupFields(row.at).replace('T',' '),'Roam-'+row.ref.slice(0,8).toUpperCase(),row.kind]
    if (row.kind==='Refund') {
      const credit=(-row.total/100).toFixed(2)
      return [...common,'','Credited',credit,credit,'0.00','0.00','0.00']
    }
    const external=row.total-row.due-row.wallet
    return [...common,
      row.kind==='Ride' ? (tags.includes(row.ref)?'Business':'Personal') : '',row.paid?'Paid':'Due',
      ...[row.total,row.wallet,row.transfer?0:external,row.transfer?external:0,row.due].map(n=>(n/100).toFixed(2))]
  })
  return [headings,...fields].map(row=>row.join(',')).join('\r\n')+'\r\n'
}
