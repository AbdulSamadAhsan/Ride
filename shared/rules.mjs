import {cityFor} from './fare.mjs'
import {cityPair} from './landmarks.mjs'
import {isAirport} from './airport.mjs'
import {isPakistanPoint} from './region.mjs'
import {offers} from './customer.mjs'
import {offerTimerLimits,validOfferSeconds} from './catalog.mjs'

const amountKeys=['groupLimitCents','riderPassCents','driverPassCents','tipLimitCents','loyaltyCents','referralCents','driverBonusCents']
export const emptyRules={driverOfferSeconds:30,riderCounterSeconds:60,
  driverTipPercent:100,builtInPromotions:offers,groupLimitCents:0,riderPassCents:0,riderPassPercent:0,driverPassCents:0,driverPassPercent:0,refundPercent:0,tipLimitCents:0,loyaltyCents:0,referralCents:0,driverBonusCents:0,
  surgePercent:0,surgeStart:17,surgeEnd:20,promotions:[],areas:[],limitArea:false}
const range=(n,from,to)=>Number.isInteger(n)&&n>=from&&n<=to
// Pass fleet rules only when resolving terms for a category. Already-booked
// rides use their saved durations, falling back to the original defaults.
export const driverOfferSeconds=(terms,fleet)=>terms?.driverOfferSeconds??fleet?.driverOfferSeconds??emptyRules.driverOfferSeconds
export const riderCounterSeconds=(terms,fleet)=>terms?.riderCounterSeconds??fleet?.riderCounterSeconds??emptyRules.riderCounterSeconds

// Reject older full-form submissions that would silently reset a saved rule.
export function outdatedRuleEdit(previous,next) {
  if(!previous||!next)return false
  for(const key of ['driverOfferSeconds','riderCounterSeconds']) {
    if(previous[key]!=null && previous[key]!==emptyRules[key] && next[key]===undefined)return true
  }
  if(previous.driverTipPercent!=null && previous.driverTipPercent!==100 && next.driverTipPercent===undefined)return true
  for(const key of ['builtInPromotions','promotions']){
    if(!Array.isArray(previous[key]))continue
    if(key==='builtInPromotions' && !next[key] && previous[key].some((p,i)=>p.schedule || p.percent!==offers[i]?.percent || p.cap!==offers[i]?.cap))return true
    if(Array.isArray(next[key]) && previous[key].some(p=>p.schedule && p.schedule!=='always' &&
      next[key].some(n=>typeof n?.code==='string' && n.code.trim().toUpperCase()===p.code && n.schedule===undefined)))return true
  }
  return !!(Array.isArray(next.areas)&&previous.areas?.some(a=>a.excludeAirports&&next.areas.some(n=>n?.name===a.name&&n.excludeAirports===undefined)))
}
export function validateRules(input) {
  const r={...emptyRules,...input}
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!Object.hasOwn(emptyRules,k)))throw Error('Check the settings and refresh.')
  const {min,max}=offerTimerLimits
  if(!validOfferSeconds(r.driverOfferSeconds)||!validOfferSeconds(r.riderCounterSeconds))
    throw Error('Use whole seconds from '+min+' to '+max+' for both offer timers.')
  if(!range(r.driverTipPercent,1,100))throw Error('The driver share of each tip must be a whole percentage from 1 to 100.')
  if(!range(r.refundPercent,0,100)||!range(r.surgePercent,0,100))throw Error('Use a whole percentage between 0 and 100.')
  if(!range(r.surgeStart,0,23)||!range(r.surgeEnd,0,23)||(r.surgePercent&&r.surgeStart===r.surgeEnd))throw Error('Choose different start and end hours in Pakistan time.')
  if(!range(r.riderPassPercent,0,99)||!range(r.driverPassPercent,0,99))throw Error('Use a whole subscription rate under 100%.')
  if(!!r.riderPassCents!==!!r.riderPassPercent||(!r.driverPassCents&&r.driverPassPercent))throw Error('Choose the monthly rate and benefits or set both to zero.')
  for(const key of amountKeys)if(!range(r[key],0,99999999))throw Error('Check each payment amount. Use up to two decimal places.')
  if(!Array.isArray(r.promotions)||r.promotions.length>12)throw Error('Use up to 12 custom promotions.')
  if(!Array.isArray(r.builtInPromotions)||r.builtInPromotions.length!==offers.length)throw Error('Check the two built-in promotions.')
  const codes=new Set(['PASS'])
  function validatePromotion(p,builtIn) {
    const code=typeof p?.code==='string'?p.code.trim().toUpperCase():''
    if(!/^[A-Z0-9_-]{3,20}$/.test(code)||codes.has(code))throw Error('Use unique promo codes with 3–20 letters, numbers, dashes or underscores.')
    if(builtIn && (code!==builtIn.code||p.first!==builtIn.first))throw Error('Keep the original code and eligibility for each built-in promotion.')
    if(!range(p.percent,1,99)||!range(p.cap,1,99999999)||typeof p.first!=='boolean')throw Error('Each promo needs 1–99% off and a positive maximum discount.')
    if(p.schedule!==undefined&&!['always','paused','friday','august14'].includes(p.schedule))throw Error('Choose when each promotion is available.')
    codes.add(code)
    return {code,percent:p.percent,cap:p.cap,first:p.first,...(p.schedule!==undefined&&{schedule:p.schedule})}
  }
  const builtInPromotions=r.builtInPromotions.map((p,i)=>validatePromotion(p,offers[i]))
  const promotions=r.promotions.map(p=>validatePromotion(p))
  if(typeof r.limitArea!=='boolean'||!Array.isArray(r.areas)||r.areas.length>12||(!r.areas.length&&r.limitArea))throw Error('Add 1–12 areas before restricting pickups.')
  const areas=r.areas.map(a=>{
    if(typeof a?.name!=='string'||!a.name.trim()||a.name.length>45||!Number.isFinite(a.lat)||!Number.isFinite(a.lon)||!isPakistanPoint(a)||
      !range(a.radiusKm,1,500)||!range(a.percent,-50,100))throw Error('Each pickup area needs a name, a center in Pakistan, a 1–500 km radius and a price change between −50 and 100%.')
    if(a.excludeAirports!==undefined&&typeof a.excludeAirports!=='boolean')throw Error('Choose whether the area applies to airport pickups.')
    return {name:a.name.trim(),lat:a.lat,lon:a.lon,radiusKm:a.radiusKm,percent:a.percent,
      ...(a.excludeAirports!==undefined&&{excludeAirports:a.excludeAirports})}
  })
  return {...r,builtInPromotions,promotions,areas}
}
function areaFor(p,rules) {
  return rules?.areas?.find(c=>111.2*Math.hypot(p.lat-c.lat,(p.lon-c.lon)*Math.cos((p.lat+c.lat)*Math.PI/360))<=c.radiusKm)
}
export function served(p,rules) {return !rules?.limitArea||!!areaFor(p,rules)}
export function effectiveCategory(category,plan,rules,now=Date.now()) {
  // Store only the selected fixed price on a booking. Local rates and
  // peak or area multipliers never replace the agreed intercity fare.
  if (category?.intercityFares) {
    const {intercityFares,...rates}=category
    if (plan.intercity) {
      const pair=cityPair(cityFor(plan.pickup),cityFor(plan.dropoff))
      return {...rates,fixedIntercity:true,intercityFares:{[pair]:intercityFares[pair]}}
    }
    category=rates
  }
  if(!rules)return category
  // An airport exemption only skips the zone price. Pickup coverage,
  // the category airport fee and any time-of-day price still apply.
  const match=areaFor(plan.pickup,rules)
  const area=match?.excludeAirports && isAirport(plan.pickup) ? undefined : match
  const hour=new Date((plan.when??now)+18000000).getUTCHours()
  const {surgeStart:start,surgeEnd:end}=rules
  const peak=start<end ? hour>=start&&hour<end : hour>=start||hour<end
  const surge=peak?rules.surgePercent??0:0
  if(!area&&!surge)return category
  const next={...category,zoneName:area?.name,areaPercent:area?.percent??0,surgePercent:surge}
  for(const key of ['baseCents','perKmCents','perMinuteCents','minimumCents']){
    next[key]=Math.round(category[key]*(100+next.areaPercent)*(100+surge)/10000)
  }
  return next
}
