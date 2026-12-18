import {bookingWalletPaid} from './totals.mjs'

// Only allowlisted concepts go to the provider. Free text can contain a
// person's address, credentials or instructions, even in a lost-item report.
const topics = {
  fare:['wallet','promo','amount'],
  ride:['pickup','route','service'],
  lost:['item'],
}
const colors = 'black blue brown gold gray green orange pink purple red silver white yellow'.split(' ')
const items = ('bag backpack bracelet camera card case charger clothing earphones glasses headphones jacket '+
  'jewelry keys laptop luggage passport phone purse ring scarf shoes tablet umbrella wallet watch').split(' ')
const issues = ('absent applied arrived canceled cancelled cash charged credit debit deducted delay destination '+
  'discount double extra fare fee late missed missing overcharged paid payment pickup promo refund route '+
  'service stop transfer twice unsafe wait wallet wrong').split(' ')
const aliases = new Map(Object.entries({
  grey:'gray', mobile:'phone', cellphone:'phone', iphone:'phone', key:'keys', airpods:'earphones',
  sunglasses:'glasses', suitcase:'luggage', rucksack:'backpack', handbag:'purse', debited:'debit',
  coupon:'promo', promotion:'promo', overcharge:'overcharged', stops:'stop', duplicate:'double',
}))

function concepts(text,lost) {
  const recognized = new Set()
  if (typeof text === 'string') {
    for (const word of text.slice(0,2000).toLowerCase().match(/[a-z]+/g) ?? []) {
      recognized.add(aliases.get(word) ?? word)
    }
  }
  const pick = words => words.filter(word=>recognized.has(word))
  return lost ? {items:pick(items),colors:pick(colors)} : {issues:pick(issues)}
}

function recordEvidence(report,ride) {
  const fare = ride?.fare
  const posted = ride?.status === 'completed' && Number.isSafeInteger(fare?.totalCents) && fare.totalCents>0
    && Number.isSafeInteger(fare.paidAt) && fare.paidAt>0 && ['cash','transfer','wallet'].includes(fare.method)
  // An absent wallet field means zero on modern Roam receipts. Avoid
  // treating incomplete or old imported fare records as proof of a negative.
  if (posted && report.type === 'fare') {
    if (report.topic === 'wallet') {
      // The claim is about the booker's wallet. Other passengers' payments
      // are included in the receipt total but belong to separate accounts.
      const total = fare.walletPaidCents === undefined && ride.cancellationTerms === true ? 0 : fare.walletPaidCents
      const {passengerWalletCents:others=0}=fare
      if (Number.isSafeInteger(total) && total>=0 && total<=fare.totalCents && (fare.method!=='wallet' || total===fare.totalCents)
          && Number.isSafeInteger(others) && others>=0 && others<=total
          && (!ride.shares || ride.shares[0]?.walletCents===bookingWalletPaid(fare))) {
        return bookingWalletPaid(fare) ? {verdict:'supported',check:'The receipt records a debit from the booking wallet.'}
          : {verdict:'contradicted',check:'The receipt records no wallet debit for the booker.'}
      }
    }
    if (report.topic === 'promo') {
      if (Number.isSafeInteger(fare.discountCents) && fare.discountCents>0 && typeof fare.promoCode==='string' && fare.promoCode.trim()) {
        return {verdict:'contradicted',check:'The receipt includes a promotional discount.'}
      }
      if (!fare.promoCode && (fare.discountCents === undefined || fare.discountCents === 0) && ride.cancellationTerms === true) {
        return {verdict:'supported',check:'The receipt shows no promotional discount. Eligibility still needs review.'}
      }
    }
  }
  return {verdict:'uncertain',check:report.type === 'lost' ? 'Only the driver can confirm what was found.'
    : 'The ride record alone cannot settle this claim.'}
}

// A separate server check is required at posting time. A model verdict by
// itself is never sufficient to charge a customer.
export function recordContradicts(report,ride) {
  return report?.type==='fare' && recordEvidence(report,ride).verdict==='contradicted'
}

// The model can flag ambiguity. It cannot create facts, turn a denial into
// proof, determine intent, assign a fee or write arbitrary text into a case.
const instructions = `Assess a Roam case using only these structured facts. Keywords are incomplete, unordered hints.
For the wallet topic the claim is that the trip debited the booking rider’s own wallet. For promo it is that no discount was applied.
Use contradicted only when a finalized receipt directly disproves that exact wallet or promo claim.
If keywords suggest another issue or the driver agrees despite a conflicting receipt, choose uncertain.
Use supported only when a receipt supports the exact claim, or a driver explicitly agrees and details align.
For a lost item, use supported only when the driver selected found and details align. Otherwise choose uncertain.
A denial, silence, missing information or uncertainty is never evidence of a false report. Choose uncertain in those cases.
These are advisory comparisons only. Return only the requested JSON.`
const verdicts = ['supported','contradicted','uncertain']

async function compare(evidence,env,fetchImpl) {
  const key = env.GEMINI_API_KEY?.trim()
  const model = env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite'
  if (!key || !/^gemini-[a-z0-9.-]{1,80}$/.test(model)) return
  try {
    const response = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(6500),
      headers:{'content-type':'application/json','x-goog-api-key':key},
      body:JSON.stringify({
        systemInstruction:{parts:[{text:instructions}]},
        contents:[{role:'user',parts:[{text:JSON.stringify(evidence)}]}],
        generationConfig:{
          maxOutputTokens:256,responseMimeType:'application/json',
          responseSchema:{type:'OBJECT',properties:{verdict:{type:'STRING',enum:verdicts}},required:['verdict']},
          ...(model.startsWith('gemini-3') && {thinkingConfig:{thinkingLevel:'MINIMAL',includeThoughts:false}}),
        },
      }),
    })
    if (!response.ok) return
    const candidate = (await response.json()).candidates?.[0]
    const parts = candidate?.content?.parts
    if (candidate?.finishReason !== 'STOP' || !Array.isArray(parts)) return
    const text = parts.filter(p=>!p.thought && typeof p.text === 'string').map(p=>p.text).join('')
    // Reject duplicate keys rather than accepting the last value as JSON.parse does.
    if (text.length>256 || !/^\s*\{\s*"verdict"\s*:\s*"[a-z]+"\s*\}\s*$/.test(text)) return
    const {verdict} = JSON.parse(text)
    if (verdicts.includes(verdict)) return verdict
  } catch {
    // Never log case content, provider responses or credential-bearing errors.
  }
}

export async function reviewCase({report,ride,env=process.env,fetchImpl=fetch}) {
  const uncertain = (reason,source='records')=>({source,verdict:'uncertain',reason})
  if (typeof report?.type!=='string' || !Object.hasOwn(topics,report.type) || !topics[report.type].includes(report.topic)) {
    return uncertain('A fleet reviewer needs to check this report.')
  }
  const lost = report.type === 'lost'
  const choices = lost ? ['found','not_found','unsure'] : ['agree','disagree','unsure']
  const reply = report.driverReply
  const answer = choices.includes(reply?.answer) ? reply.answer : undefined
  if (lost && !answer) return uncertain('Waiting for the assigned driver to check the vehicle.')
  const record = recordEvidence(report,ride)
  const rider = concepts(report.description,lost)
  const driver = answer && concepts(reply.note,lost)
  const comparison = await compare({type:report.type,topic:report.topic,rider,answer,driver,record:record.check},env,fetchImpl)
  const overlap = (a,b)=>a.some(word=>b.includes(word))
  if (lost) {
    if (answer!=='found') {
      return uncertain(answer==='not_found' ? 'The driver did not find the item. This does not rule out the loss.'
        : 'The driver is unsure. A match has not been confirmed.',comparison==='uncertain'?'ai':'records')
    }
    const sameItem = overlap(rider.items,driver.items)
    const conflict = (rider.items.length && driver.items.length && !sameItem)
      || (rider.colors.length && driver.colors.length && !overlap(rider.colors,driver.colors))
    if (conflict) return uncertain('The descriptions differ. Confirm identifying details before arranging a return.',
      comparison==='uncertain' ? 'ai' : 'records')
    if (comparison==='supported' && sameItem) {
      return {source:'ai',verdict:'supported',reason:'The driver reports finding a similar item. Confirm ownership before arranging a return.'}
    }
    return uncertain('The driver reports finding an item. Check the details to confirm a match.',comparison==='uncertain'?'ai':'records')
  }
  if (comparison==='uncertain') return {...uncertain('The evidence is inconclusive. A fleet reviewer should check the report.','ai'),check:record.check}
  const matches = comparison==='supported' && record.verdict==='supported'
    || comparison==='contradicted' && answer!=='agree' && recordContradicts(report,ride)
  if (matches) return {source:'ai',...record,reason:record.check}
  if (comparison==='supported' && answer==='agree' && overlap(rider.issues,driver.issues) && record.verdict==='uncertain') {
    return {source:'ai',verdict:'supported',reason:'The driver agrees with the reported issue. A fleet reviewer should confirm the details.',check:record.check}
  }
  // Fail closed on unavailable AI, invalid output or a model disagreement.
  return {...uncertain('A fleet reviewer needs to verify this claim.'),check:record.check}
}
