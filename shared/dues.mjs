import {driverFunds} from './funds.mjs'
import {withTips} from './totals.mjs'

// The dispatch index is a projection of settled company balances, never a
// second payment ledger. It is private and is absent until an owner opts in.
export function duesPolicy(office) {
  const rule=office?.duesPolicy
  return {limitCents:rule?.limitCents??null,revision:rule?.revision??0}
}
export function duesPaused(office,owner) {
  return office?.duesPolicy?.drivers?.[owner]?.paused===true
}
export function duesStatus(office,owner) {
  const rule=office?.duesPolicy
  if(rule?.limitCents==null)return
  return {limitCents:rule.limitCents,paused:duesPaused(office,owner),
    balanceCents:rule.drivers?.[owner]?.balanceCents??0}
}

export function saveDuesLimit(office,{limitCents,revision},fail) {
  if(limitCents!==null && (!Number.isSafeInteger(limitCents) || limitCents<1 || limitCents>1_000_000_000))
    return fail('Enter a dues limit from Rs 0.01 to Rs 10,000,000 or turn the limit off.')
  if(revision!==duesPolicy(office).revision)return fail('The dues limit changed. Refresh and review it again.',409)
  const next={limitCents,revision:revision+1}
  if(limitCents!==null)next.drivers=office.duesPolicy?.drivers??{}
  office.duesPolicy=next
}

// Changing the limit checks all balances, including archived receipts. Later
// transactions only need the affected driver's history. Polls use the index.
function affectedDriver(snapshot,office,{action,id}) {
  switch(action) {
    case 'saveDuesLimit':return null
    case 'reviewPayment':return office.payments.find(p=>p.id===id)?.driverHash
    case 'reviewPayout':return office.payouts?.find(p=>p.id===id)?.driverHash
    case 'reviewRewardWithdrawal':return office.rewardWithdrawals?.find(w=>w.id===id)?.driverHash
    case 'paySplit':return snapshot.rides.find(r=>r.id===office.topUps?.[0]?.rideId)?.driverHash
    case 'reviewCashTopUp':case 'collect':case 'collectSplit':case 'finish':case 'adminFinish':
      return snapshot.rides.find(r=>r.id===id)?.driverHash
  }
}

export async function refreshDues(snapshot,body,read,time,withdrawOffers) {
  const root=snapshot?.duesRoot??snapshot
  const office=root?.office
  const rule=office?.duesPolicy
  if(rule?.limitCents==null)return
  const owner=affectedDriver(snapshot,office,body)
  if(owner===undefined)return
  let rides=snapshot.rides
  if(root.archives?.length) {
    const history=await read(false,owner===null ? {action:'adminOverview'} : {action:'driverHistory',owner})
    // The current version of a changed receipt isn't persisted yet.
    const ids=new Set(rides.map(r=>r.id))
    rides=rides.concat(history.rides.filter(r=>!ids.has(r.id)))
  }
  const accounts=new Map()
  function group(entries,key) {
    for(const entry of entries??[]) {
      const driver=entry.driverHash
      if(!driver || (owner!==null && driver!==owner))continue
      if(!accounts.has(driver))accounts.set(driver,{rides:[],payments:[],payouts:[]})
      accounts.get(driver)[key].push(entry)
    }
  }
  group(withTips(rides,office),'rides')
  group(office.payments,'payments')
  group(office.payouts,'payouts')
  const previous=rule.drivers
  if(owner===null)rule.drivers={}
  for(const [driver,rows] of accounts) {
    const {balanceCents}=driverFunds(rows.rides,rows.payments,time,rows.payouts,{includeWallet:false})
    // A partial payment or higher limit must not lift an existing pause.
    const held=previous[driver]?.paused===true
    const paused=balanceCents>rule.limitCents || (held && balanceCents>0)
    if(balanceCents)rule.drivers[driver]={balanceCents,paused}
    else delete rule.drivers[driver]
    if(paused&&!held)withdrawOffers(root,driver,time)
  }
}
