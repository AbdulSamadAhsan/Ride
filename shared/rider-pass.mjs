import {createHash} from 'node:crypto'
import {walletState} from './totals.mjs'

const duration=30*24*60*60*1000
const fail=(error,status=409)=>({error,status})

// The debit is also the purchase receipt. A price or benefit change affects
// only later purchases, even if new passes are disabled while one is active.
export function riderPassView(book,profile,rules,time) {
  if (!profile) return
  const pass=book?.topUps?.find(t=>t.method==='riderPass' && t.status==='confirmed' && t.profile===profile
    && t.createdAt<=time && t.expiresAt>time)
  if (pass) return {active:true,amountCents:-pass.amountCents,percent:pass.percent,expiresAt:pass.expiresAt,
    offer:{code:'PASS',percent:pass.percent,cap:Number.MAX_SAFE_INTEGER,first:false}}
  const amountCents=rules?.riderPassCents,percent=rules?.riderPassPercent
  if (Number.isInteger(amountCents) && amountCents>0 && amountCents<=99999999 &&
    Number.isInteger(percent) && percent>0 && percent<100) return {active:false,amountCents,percent}
}

export function buyRiderPass({book,profile,rules,time,body,rides}) {
  const {amountCents,percent,expectedBalanceCents,requestId}=body
  if (body.confirmed!==true || typeof requestId!=='string' || !/^[a-f0-9]{32}$/.test(requestId)
    || !Number.isSafeInteger(expectedBalanceCents) || expectedBalanceCents<0)
    return fail('Review the monthly pass and confirm the wallet payment.',400)
  const id=createHash('sha256').update('roam:pass:'+profile+':'+requestId).digest('hex').slice(0,32)
  const previous=book.topUps?.find(t=>t.id===id)
  const pass=riderPassView(book,profile,rules,time)
  const {walletBalanceCents}=walletState(rides,time,book.topUps,profile)
  if (previous) {
    if (previous.profile!==profile || previous.method!=='riderPass' || previous.percent!==percent ||
      previous.amountCents!==-amountCents || previous.expectedBalanceCents!==expectedBalanceCents)
      return fail('This payment reference is already used. Check your wallet.')
    return {duplicate:true,riderPass:pass,walletBalanceCents}
  }
  if (pass?.active) return fail('You already have an active pass. Check your wallet.')
  if (!pass || pass.amountCents!==amountCents || pass.percent!==percent)
    return fail('Pass availability or terms changed. Refresh your wallet before buying.')
  if (walletBalanceCents!==expectedBalanceCents || walletBalanceCents<amountCents)
    return fail('Check your available wallet balance and review the pass again.')
  const entries=book.topUps??=[]
  entries.unshift({id,profile,method:'riderPass',status:'confirmed',reference:'PASS-'+id.slice(0,16).toUpperCase(),
    amountCents:-amountCents,percent,expectedBalanceCents,createdAt:time,reviewedAt:time,expiresAt:time+duration})
  return {riderPass:riderPassView(book,profile,rules,time),walletBalanceCents:walletBalanceCents-amountCents}
}
