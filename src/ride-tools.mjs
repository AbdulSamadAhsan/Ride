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
  if (!row || !validId(row.ref) || !validTime(row.at) || !['Ride','Cancellation','Penalty','Tip'].includes(row.kind)) return
  const total=amount(row.total)
  const wallet=Math.min(total,amount(row.wallet))
  const paid=!!row.paid
  const cash=row.split ? Math.min(amount(row.cash),total-wallet) : 0
  return {ref:row.ref,at:row.at,kind:row.kind,total,wallet,paid,
    ...(row.split && {split:true,cash}),
    due:paid?0:total-wallet-cash,transfer:paid && row.transfer===true,
    earlier:Math.min(amount(row.earlier),total)}
}

export function financeRows(rides) {
  const rows=[]
  for (const ride of rides) {
    const ref=ride.id.slice(0,16)
    const fare=ride.fare
    if (ride.status==='completed' && fare) {
      // Split one payment for reporting. Apply wallet funds to the fare
      // first and allocate the remainder to the tip, including on mixed rides.
      const tip=amount(fare.bookingTipCents)
      const shares=ride.split?.shares
      const total=(shares ? shares[0].amountCents+shares.reduce((sum,s)=>s.covered?sum+s.cashCents:sum,0) : fare.totalCents)-tip
      const payment={ref,at:fare.paidAt || ride.expiresAt,paid:!!fare.paidAt,transfer:fare.method==='transfer'}
      const wallet=shares ? shares[0].walletCents : fare.walletPaidCents
      const cash=shares ? shares.reduce((sum,s,i)=>i===0||s.covered?sum+s.cashCents:sum,0) : 0
      rows.push({...payment,kind:'Ride',total,wallet,earlier:fare.priorFeeCents,...(shares && {split:true,cash})})
      if (tip) rows.push({...payment,kind:'Tip',total:tip,wallet:Math.max(0,amount(wallet)-total),
        ...(shares && {split:true,cash:Math.min(tip,Math.max(0,cash+amount(wallet)-total))})})
    }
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

export function savedTools(data) {
  const tags=Array.isArray(data?.tags) ? [...new Set(data.tags.filter(validId))] : []
  const snapshot=validTime(data?.savedAt) && Array.isArray(data.rows)
  return {tags,...(snapshot && {savedAt:data.savedAt,rows:data.rows.map(clean).filter(Boolean)})}
}

export function spending(rows,tags,month) {
  const result={rides:0,fees:0,business:0,total:0,wallet:0,due:0}
  for (const row of rows) {
    if (month && monthKey(row.at)!==month) continue
    const spent=row.total-row.due
    result.total+=spent
    result.wallet+=row.wallet
    result.due+=row.due
    if(row.kind==='Ride') {
      result.rides+=spent
      if(tags.includes(row.ref))result.business+=spent
    } else if(row.kind==='Tip')result.tips=(result.tips ?? 0)+spent
    else result.fees+=spent
  }
  return result
}

export function historyCSV(rows,tags) {
  // No address, name, report text, category or user-entered spreadsheet cells.
  const headings=['Date (PKT)','Reference','Type','Purpose','Status','Total PKR','Wallet PKR','Cash PKR','Transfer PKR','Due PKR']
  const fields=rows.map(clean).filter(Boolean).map(row=>{
    const external=row.total-row.due-row.wallet
    return [pickupFields(row.at).replace('T',' '),'Roam-'+row.ref.slice(0,8).toUpperCase(),row.kind,
      row.kind==='Ride' ? (tags.includes(row.ref)?'Business':'Personal') : '',row.paid?'Paid':'Due',
      ...[row.total,row.wallet,row.transfer?0:external,row.transfer?external:0,row.due].map(n=>(n/100).toFixed(2))]
  })
  return [headings,...fields].map(row=>row.join(',')).join('\r\n')+'\r\n'
}
