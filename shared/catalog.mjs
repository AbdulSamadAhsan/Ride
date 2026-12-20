import {cityNames,cityPair} from './landmarks.mjs'

// The first six IDs are already in stored plans. Templates identify the
// original vehicle type even after a category is renamed or repriced.
const defaults = [
  {
    title: 'Standard', seats: 4, ratePercent: 100, driverCommissionPercent: 15, driverGstPercent: 15,
    description: 'Affordable everyday rides',
    story: 'A compact car for the daily commute, a quick errand, or a night out with friends.',
  },
  {
    title: 'Comfort', seats: 4, ratePercent: 127, driverCommissionPercent: 25, driverGstPercent: 25,
    description: 'More room to relax',
    story: 'A spacious sedan with extra legroom for longer drives or a little more room to stretch out.',
  },
  {
    title: 'XL', seats: 6, ratePercent: 157, driverCommissionPercent: 30, driverGstPercent: 30,
    description: 'For groups and luggage',
    story: 'An SUV or minivan for up to six riders. For trips with large bags, plan for fewer passengers.',
  },
  {
    title: 'Electric', seats: 4, ratePercent: 110, driverCommissionPercent: 20, driverGstPercent: 20,
    description: 'Quiet, all-electric rides',
    story: 'A fully electric car with a quiet ride and zero tailpipe emissions.',
  },
  {
    title: 'Bike', seats: 1, ratePercent: 55, driverCommissionPercent: 5, driverGstPercent: 15,
    description: 'Quick solo trips',
    story: 'A motorcycle taxi for one rider with a small bag. Wear a properly fitted helmet for the entire ride.',
  },
  {
    title: 'Rickshaw', seats: 3, ratePercent: 75, driverCommissionPercent: 10, driverGstPercent: 15,
    description: 'Local trips for up to three',
    story: 'A three-wheel auto rickshaw for shorter trips around town. Travel light so everyone has room to sit.',
  },
]

// Each original rate scales whole rupee amounts exactly into integer paisa.
export const defaultCatalog = Object.freeze({
  revision: 0,
  categories: Object.freeze(defaults.map(({ratePercent, ...details}, id) => Object.freeze({
    riderCommissionPercent: 0, riderGstPercent: 13, riderInsurancePercent: 12, driverInsurancePercent: 12,
    riderAirportPercent: 10, driverAirportPercent: 5,
    id, template: id, airportEligible: id < 4, ...details, baseCents: 100 * ratePercent, perKmCents: 35 * ratePercent,
    perMinuteCents: 4 * ratePercent, minimumCents: 180 * ratePercent, cancelPercent: 10,
    waitFreeMinutes: 0, waitPerMinuteCents: 0,
  }))),
})

export const offerTimerLimits = Object.freeze({min:10, max:600})
export const validOfferSeconds = value => Number.isInteger(value) &&
  value >= offerTimerLimits.min && value <= offerTimerLimits.max

// Older editors omit these fields. Only an explicit null clears an override.
// A number equal to the fleet value is still a deliberate category setting.
function categoryTimers(input, existing) {
  const timers = {}
  for (const field of ['riderCounterSeconds','driverOfferSeconds']) {
    const value = input[field] === undefined ? existing?.[field] : input[field]
    if (value == null) continue
    if (!validOfferSeconds(value)) {
      const label = field === 'riderCounterSeconds' ? 'customer' : 'driver'
      const {min,max} = offerTimerLimits
      throw new Error(`Enter ${min}–${max} whole seconds for the ${label} timer or leave it blank to use the fleet setting.`)
    }
    timers[field] = value
  }
  return timers
}

const percentageFields = {
  riderCommissionPercent: 'customer commission', riderGstPercent: 'customer GST', riderInsurancePercent: 'customer insurance',
  driverCommissionPercent: 'driver commission', driverGstPercent: 'driver GST', driverInsurancePercent: 'driver insurance',
  riderAirportPercent: 'customer airport fee', driverAirportPercent: 'driver airport fee',
}

// Existing fleet catalogs (including custom categories) had fixed percentages.
// Omitted fields on an older admin client must preserve any newer settings.
function percentages(category, existing) {
  const rates = {}
  for (const [key, label] of Object.entries(percentageFields)) {
    const value = category[key] === undefined
      ? existing?.[key] ?? defaultCatalog.categories[category.template][key] : category[key]
    if (!Number.isFinite(value) || value < 0 || value > 100 || Math.round(value * 100) / 100 !== value) {
      throw new Error(`Enter ${label} from 0% to 100% with up to two decimal places.`)
    }
    rates[key] = value
  }
  return rates
}

// Pre-existing categories inherit the original template policy, independent
// of any subsequent edits to the main category using that same template.
export function canServeIntercity(category) {
  return category?.template < 4 && category.intercityEligible !== false
}

function airportEligibility(category, existing) {
  const value = category.airportEligible === undefined
    ? existing?.airportEligible ?? defaultCatalog.categories[category.template].airportEligible
    : category.airportEligible
  if (typeof value !== 'boolean') throw new Error('Choose whether to allow airport trips.')
  return value
}

// An older editor can omit either field. Preserve the saved value on edits
// and leave waiting charges disabled for new or pre-existing categories.
function waitingRates(category, existing) {
  const waitFreeMinutes = category.waitFreeMinutes === undefined
    ? existing?.waitFreeMinutes ?? 0 : category.waitFreeMinutes
  // The pickup window closes six hours after acceptance or scheduled pickup.
  if (!Number.isInteger(waitFreeMinutes) || waitFreeMinutes < 0 || waitFreeMinutes > 360) {
    throw new Error('Enter a free waiting time of 0 to 360 whole minutes.')
  }
  const waitPerMinuteCents = category.waitPerMinuteCents === undefined
    ? existing?.waitPerMinuteCents ?? 0 : category.waitPerMinuteCents
  return {waitFreeMinutes, waitPerMinuteCents:amount(waitPerMinuteCents, 'a waiting rate per minute')}
}

export function normalizeCatalog(catalog = defaultCatalog) {
  if (catalog === defaultCatalog || catalog.categories.every(c =>
    typeof c.airportEligible === 'boolean' && c.waitFreeMinutes !== undefined && c.waitPerMinuteCents !== undefined &&
    Object.keys(percentageFields).every(key => c[key] !== undefined))) return catalog
  return {...(catalog.rules && {rules:catalog.rules}),
    ...(catalog.categoryPrograms && {categoryPrograms:catalog.categoryPrograms}),revision:catalog.revision, categories:catalog.categories.map(c => ({
    ...c, airportEligible:airportEligibility(c), ...percentages(c), ...waitingRates(c),
  }))}
}

function text(input, label, limit) {
  const value = typeof input === 'string' ? input.trim() : ''
  if (!value || value.length > limit || /[\x00-\x1f\x7f-\x9f]/.test(value)) {
    throw new Error(`Enter a ${label} of 1 to ${limit} characters.`)
  }
  return value
}

function amount(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > 10_000_000) {
    throw new Error(`Enter ${label} between Rs 0 and Rs 100,000 with up to two decimal places.`)
  }
  return value
}

export function saveCategory(catalog, category) {
  const {id, template, seats, cancelPercent, cancelFlatCents} = category ?? {}
  const {categories, revision} = normalizeCatalog(catalog)
  if (!Number.isInteger(id) || id < 0 || id > categories.length) {
    throw new Error('Choose an existing category or add a new one.')
  }
  if (!Number.isInteger(template) || template < 0 || template >= defaults.length) {
    throw new Error('Choose a valid vehicle type.')
  }
  if (id < categories.length && categories[id].template !== template) {
    throw new Error('The vehicle type of an existing category cannot change.')
  }
  const title = text(category.title, 'title', 30)
  const normalize = name => name.normalize('NFKC').toLowerCase()
  if (categories.some(c => c.id !== id && normalize(c.title) === normalize(title))) {
    throw new Error('This category title is already in use.')
  }
  const description = text(category.description, 'description', 70)
  const story = text(category.story, 'story', 260)
  const maxSeats = template === 4 ? 1 : template === 5 ? 3 : 6
  if (!Number.isInteger(seats) || seats < 1 || seats > maxSeats) {
    throw new Error(maxSeats === 1 ? 'Bike categories must have one seat.' : `Choose between 1 and ${maxSeats} seats.`)
  }
  const baseCents = amount(category.baseCents, 'a base fare')
  const perKmCents = amount(category.perKmCents, 'a per-kilometre rate')
  const perMinuteCents = amount(category.perMinuteCents, 'a per-minute rate')
  const minimumCents = amount(category.minimumCents, 'a minimum fare')
  if (!(baseCents || perKmCents || perMinuteCents || minimumCents)) {
    throw new Error('At least one fare amount must be greater than zero.')
  }
  if (!Number.isFinite(cancelPercent) || cancelPercent < 0 || cancelPercent > 100 ||
      Math.round(cancelPercent * 100) / 100 !== cancelPercent) {
    throw new Error('Enter a cancellation fee from 0% to 100% with up to two decimal places.')
  }
  if (cancelFlatCents !== undefined) {
    amount(cancelFlatCents, 'a fixed cancellation fee')
    if (cancelPercent !== 0) throw new Error('Choose either a percentage or a fixed cancellation fee.')
  }
  // Only the validated fields enter storage. Never mutate the category object
  // retained by an existing booking or an older catalog revision.
  const intercityEligible = category.intercityEligible === undefined ? categories[id]?.intercityEligible : category.intercityEligible
  if (intercityEligible!==undefined && typeof intercityEligible!=='boolean') throw new Error('Choose whether to allow city-to-city rides.')
  const fares=category.intercityFares===undefined ? categories[id]?.intercityFares : category.intercityFares
  const intercityFares={}
  if (fares!==undefined) {
    if (!fares || typeof fares!=='object' || Array.isArray(fares)) throw new Error('Check the city-to-city fares.')
    for (const [pair,cents] of Object.entries(fares)) {
      const [from,to]=pair.split('|')
      if (!cityNames.includes(from) || !cityNames.includes(to) || from===to || cityPair(from,to)!==pair)
        throw new Error('Choose two different cities for each fare.')
      if (!Number.isInteger(cents) || cents<1 || cents>100_000_000)
        throw new Error('Enter a city fare above Rs 0 and up to Rs 1,000,000.')
      intercityFares[pair]=cents
    }
  }
  const hasFares=Object.keys(intercityFares).length>0
  if (template>=4 && (intercityEligible || hasFares)) throw new Error('Only cars can make city-to-city trips.')
  const next = categories.map(c => ({...c}))
  next[id] = {id, template, ...(hasFares && {intercityFares}), ...(intercityEligible!==undefined && {intercityEligible}), airportEligible:airportEligibility(category, categories[id]),
    title, description, story, seats, baseCents, perKmCents, perMinuteCents,
    ...categoryTimers(category, categories[id]),
    minimumCents, ...waitingRates(category, categories[id]), ...percentages(category, categories[id]),
    cancelPercent, ...(cancelFlatCents !== undefined && {cancelFlatCents})}
  return {...(catalog.rules && {rules:catalog.rules}),
    ...(catalog.categoryPrograms && {categoryPrograms:catalog.categoryPrograms}),revision: revision + 1, categories: next}
}
