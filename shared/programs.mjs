import {configuredOffers,offers} from './customer.mjs'

// Store only explicit changes. Missing amounts follow fleet edits, whereas
// zero intentionally turns that reward off for this category.
export const rewardFields=['loyaltyCents','referralCents','driverBonusCents']
const object=value=>!!value && typeof value==='object' && !Array.isArray(value)
const validAmount=(n,min=0)=>Number.isSafeInteger(n)&&n>=min&&n<=99999999

export function validatePrograms(input,rules) {
  if (!object(input)||Object.keys(input).some(k=>k!=='promotions'&&!rewardFields.includes(k))) {
    throw Error('Check the category reward and promo settings.')
  }
  const next={}
  for (const field of rewardFields) {
    if (!Object.hasOwn(input,field)) continue
    if (!validAmount(input[field])) throw Error('Use amounts from Rs 0 to Rs 999,999.99 with at most two decimal places.')
    next[field]=input[field]
  }
  if (!Object.hasOwn(input,'promotions')) return next
  const allowed=new Set(configuredOffers(rules).map(p=>p.code))
  if (!Array.isArray(input.promotions)||input.promotions.length>allowed.size) throw Error('Check the category promo codes.')
  if (input.promotions.length) next.promotions=input.promotions.map(item=>{
    const code=typeof item?.code==='string'?item.code.trim().toUpperCase():''
    if (!object(item)||!allowed.delete(code)) throw Error('Use each existing fleet promo code at most once.')
    if (item.disabled===true&&Object.keys(item).length===2) return {code,disabled:true}
    if (Object.keys(item).some(k=>!['code','percent','cap'].includes(k)) ||
        (item.percent===undefined&&item.cap===undefined)) throw Error('Choose a discount or maximum, or turn off the code for this category.')
    const override={code}
    if (item.percent!==undefined) {
      if (!Number.isInteger(item.percent)||item.percent<1||item.percent>99) throw Error('Use a whole promo discount of 1 to 99%.')
      override.percent=item.percent
    }
    if (item.cap!==undefined) {
      if (!validAmount(item.cap,1)) throw Error('Use a promo maximum between Rs 0.01 and Rs 999,999.99.')
      override.cap=item.cap
    }
    return override
  })
  return next
}

// One resolver for checkout and server-side booking. Category offers never
// expand a code's calendar, remove first-trip checks or change a paid pass.
export function rulesForCategory(catalog,vehicle) {
  const rules=catalog.rules??{}
  const custom=catalog.categoryPrograms?.[vehicle]
  if (!custom) return rules
  const result={...rules}
  for (const field of rewardFields) if (custom[field]!==undefined) result[field]=custom[field]
  if (!custom.promotions?.length) return result
  const changes=new Map(custom.promotions.map(p=>[p.code,p]))
  function adjust(offer) {
    const item=changes.get(offer.code)
    if (!item) return offer
    if (item.disabled) return {...offer,schedule:'paused'}
    return {...offer,percent:item.percent??offer.percent,cap:item.cap??offer.cap}
  }
  result.builtInPromotions=(rules.builtInPromotions??offers).map(adjust)
  result.promotions=(rules.promotions??[]).map(adjust)
  return result
}

function withPrograms(catalog,programs) {
  const updated={...catalog,revision:catalog.revision+1}
  if (Object.keys(programs).length) updated.categoryPrograms=programs
  else delete updated.categoryPrograms
  return updated
}

export function saveCategoryPrograms(catalog,vehicle,input) {
  if (!Number.isInteger(vehicle)||vehicle<0||catalog.categories[vehicle]?.id!==vehicle) {
    throw Error('Choose an existing ride category.')
  }
  const next=validatePrograms(input,catalog.rules)
  const programs={...catalog.categoryPrograms}
  if (Object.keys(next).length) programs[vehicle]=next
  else delete programs[vehicle]
  return withPrograms(catalog,programs)
}

// Remove overrides when deleting a campaign so reusing its name later
// cannot accidentally restore the earlier campaign's category pricing.
export function replaceFleetRules(catalog,rules) {
  const programs={}
  const codes=new Set(configuredOffers(rules).map(p=>p.code))
  for (const [id,custom] of Object.entries(catalog.categoryPrograms??{})) {
    const {promotions,...next}=custom
    const retained=promotions?.filter(p=>codes.has(p.code))
    if (retained?.length) next.promotions=retained
    if (Object.keys(next).length) programs[id]=next
  }
  return withPrograms({...catalog,rules},programs)
}
