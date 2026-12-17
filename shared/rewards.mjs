import {createHash} from 'node:crypto'
import {isLiveRide} from './customer.mjs'

// Codes identify a registered profile, never a login or a ride credential.
const digest=value=>createHash('sha256').update(value).digest('hex')
export const referralCode=profile=>'RM'+digest('roam:refer:v1:'+profile).slice(0,12).toUpperCase()

export function rewardOffer(rules,profile,records,time) {
  if (!profile || !(rules?.referralCents || rules?.loyaltyCents)) return
  const offer={}
  if (rules.loyaltyCents) offer.loyaltyCents=rules.loyaltyCents
  if (rules.referralCents) {
    offer.referralCents=rules.referralCents
    offer.code=referralCode(profile)
    offer.eligible=!records.some(r=>!r.guest && (r.status==='completed'||isLiveRide(r,time)))
  }
  return offer
}

// My rides has no selected category. Only advertise a single referral
// amount when it applies across the fleet, including custom categories.
export function referralOverview(catalog,profile,records,time) {
  if (!catalog.categoryPrograms) return rewardOffer(catalog.rules,profile,records,time)
  const rates=catalog.categories.map(({id,title})=>({title,
    referralCents:catalog.categoryPrograms[id]?.referralCents??catalog.rules?.referralCents??0}))
  const max=rates.reduce((n,r)=>Math.max(n,r.referralCents),0)
  const result=rewardOffer({...catalog.rules,referralCents:max},profile,records,time)
  if (result && rates.some(r=>r.referralCents!==max)) result.referralByCategory=rates
  return result
}

// Freeze the incentives with the fare. The amount and recipient come from
// server rules and the account directory, never from a client-provided ID.
export async function bookRewards({rules,profile,guest,records,time,code,resolve}) {
  const rewards={}
  if (rules?.driverBonusCents) rewards.driverBonusCents=rules.driverBonusCents
  if (profile && rules?.loyaltyCents) rewards.loyaltyCents=rules.loyaltyCents
  if (code!==undefined) {
    if (!profile || guest || !rewardOffer(rules,profile,records,time)?.eligible) {
      return {error:'Referral codes are only available on your first personal ride while signed in.'}
    }
    const value=typeof code==='string' && code.length<=24 ? code.trim().toUpperCase() : ''
    const referrer=/^RM[A-F0-9]{12}$/.test(value) && await resolve(value)
    if (!referrer || referrer===profile || referralCode(referrer)!==value) {
      return {error:'Enter a valid referral code from another rider, or clear the field.'}
    }
    rewards.referrer=referrer
    rewards.referralCents=rules.referralCents
  }
  return Object.keys(rewards).length ? {rewards} : {}
}

// Drivers see a quote before accepting. Persist the bonus only in the same
// write that marks a fare paid. A retry cannot apply a second increment.
export function earningsWithBonus(ride) {
  const bonusCents=ride.rewards?.driverBonusCents
  const {earnings}=ride
  if (!bonusCents || !earnings || earnings.bonusCents) return earnings
  return {...earnings,bonusCents,netCents:earnings.netCents+bonusCents}
}

// The immutable, paid receipt is the ledger entry, even after archiving.
// Append only a synthetic credit. Never return the invitee's trip or IDs.
export function withRewards(owned,rides,profile) {
  if (!profile) return owned
  const credits=[]
  for (const r of rides) {
    const {rewards}=r
    if (!rewards || rewards.referrer!==profile || !rewards.referralCents ||
        r.guest || !r.historyOwner || r.historyOwner===profile || r.status!=='completed' || !r.fare?.paidAt) continue
    credits.push({status:'referral',createdAt:r.fare.paidAt,amountCents:rewards.referralCents})
  }
  return credits.length ? owned.concat(credits) : owned
}
