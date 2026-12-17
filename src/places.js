import { isPakistanResult, photonParams } from '../shared/region.mjs'

// Keep common destinations searchable when the external geocoder is unavailable.
// Each row is a destination, its street or district, latitude, longitude and optional aliases.
const catalog = [
  ['Karachi', 'کراچی', [
    ['Mazar-e-Quaid', 'M.A. Jinnah Road', 24.8745, 67.0404, 'quaid e azam mausoleum mazare quaid مزار قائد مزارِ قائد'],
    ['Dolmen Mall Clifton', 'Marine Promenade, Block 4', 24.8023, 67.0298, 'ڈولمن مال کلفٹن'],
    ['Jinnah International Airport (KHI)', 'Jinnah Terminal', 24.9011, 67.1679, 'جناح انٹرنیشنل'],
    ['Karachi Cantonment Railway Station', 'Dr Daud Pota Road', 24.8435, 67.0416, 'cantt train station کینٹ اسٹیشن'],
    ['Clifton Beach', 'Sea View Road', 24.7927, 67.0383, 'seaview sea view ساحل سمندر سی ویو کلفٹن'],
    ['Frere Hall', 'Fatima Jinnah Road', 24.8479, 67.0334, 'فریئر ہال'],
    ['Lucky One Mall', 'Rashid Minhas Road', 24.9321, 67.0877, 'luckyone mall لکی ون مال'],
    ['Empress Market', 'Preedy Street, Saddar', 24.8633, 67.0296, 'صدر ایمپریس مارکیٹ'],
    ['National Stadium', 'Stadium Road', 24.896, 67.0814, 'national bank cricket arena نیشنل اسٹیڈیم'],
    ['Mohatta Palace', 'Hatim Alvi Road, Clifton', 24.8143, 67.0335, 'museum موہٹہ پیلس'],
    ['Numaish Chowrangi', 'M.A. Jinnah Road', 24.8729, 67.0357, 'green line bus station نمائش چورنگی'],
    ['University of Karachi', 'University Road, Gulshan-e-Iqbal', 24.9423, 67.1209, 'ku karachi university جامعہ کراچی گلشن اقبال'],
    ['Aga Khan University Hospital', 'Stadium Road', 24.8922, 67.0747, 'akuh آغا خان ہسپتال'],
    ['DHA Phase 6', 'Khayaban-e-Ittehad, Defence', 24.7975, 67.0638, 'defense ڈی ایچ اے ڈیفنس'],
    ['Port Grand', 'Napier Mole Bridge, West Wharf', 24.8424, 66.9938, 'پورٹ گرینڈ'],
    ['Tariq Road', 'PECHS, Block 2', 24.8752, 67.0611, 'طارق روڈ'],
  ]],
  ['Lahore', 'لاہور', [
    ['Liberty Market', 'Noor Jehan Road, Gulberg III', 31.5104, 74.3446, 'لبرٹی مارکیٹ گلبرگ'],
    ['Badshahi Mosque', 'Walled City', 31.5881, 74.3109, 'masjid بادشاہی مسجد'],
    ['Allama Iqbal International Airport (LHE)', 'Airport Road, Cantt', 31.5216, 74.4105, 'علامہ اقبال انٹرنیشنل'],
    ['Lahore Junction Railway Station', 'Railway Road', 31.5771, 74.3371, 'train station ریلوے اسٹیشن'],
    ['Minar-e-Pakistan', 'Greater Iqbal Park', 31.5925, 74.3095, 'minare pakistan مینار پاکستان'],
    ['Lahore Fort', 'Fort Road, Walled City', 31.5882, 74.3152, 'shahi qila شاہی قلعہ'],
    ['Emporium Mall', 'Abdul Haque Road, Johar Town', 31.4677, 74.2673, 'ایمپوریم مال جوہر ٹاؤن'],
    ['Packages Mall', 'Walton Road', 31.4714, 74.355, 'پیکیجز مال'],
    ['Gaddafi Stadium', 'Hafeez Kardar Road, Gulberg', 31.5133, 74.3334, 'qaddafi cricket قذافی اسٹیڈیم'],
    ['Anarkali Bazaar', 'New Anarkali', 31.5685, 74.3091, 'bazar انارکلی بازار'],
    ['Shalimar Gardens', 'Grand Trunk Road', 31.5855, 74.3815, 'shalamar bagh شالیمار باغ'],
    ['DHA Phase 5', 'Commercial Broadway, Defence', 31.4632, 74.4111, 'defense ڈی ایچ اے ڈیفنس'],
    ['Lahore University of Management Sciences', 'DHA, Lahore Cantt', 31.4705, 74.4091, 'lums لمز'],
    ['University of the Punjab', 'Quaid-e-Azam Campus, Canal Road', 31.4945, 74.2958, 'punjab university pu جامعہ پنجاب'],
    ['Kalma Chowk', 'Ferozepur Road, Gulberg', 31.502, 74.3346, 'metrobus کلمہ چوک'],
    ['Thokar Niaz Baig', 'Multan Road', 31.4687, 74.2383, 'ٹھوکر نیاز بیگ'],
    ['Daewoo Bus Terminal', 'Kalma Chowk, Ferozepur Road', 31.5027, 74.3333, 'express bus ڈائیوو'],
  ]],
  ['Islamabad', 'اسلام آباد اسلاماباد', [
    ['Faisal Mosque', 'Shah Faisal Avenue, E-8', 33.7295, 73.037, 'masjid فیصل مسجد'],
    ['The Centaurus Mall', 'Jinnah Avenue, F-8', 33.7076, 73.0498, 'سینٹورس مال'],
    ['Islamabad International Airport (ISB)', 'Airport Avenue, Fateh Jang', 33.5564, 72.8344, 'new rawalpindi اسلام آباد انٹرنیشنل'],
    ['Pakistan Monument', 'Shakarparian', 33.6934, 73.0688, 'یادگار پاکستان شکرپڑیاں'],
    ['Daman-e-Koh', 'Margalla Hills', 33.7383, 73.0566, 'damane koh دامن کوہ'],
    ['Blue Area', 'Jinnah Avenue', 33.7138, 73.0634, 'بلیو ایریا'],
    ['Safa Gold Mall', 'Jinnah Super Market, F-7 Markaz', 33.7201, 73.055, 'صفا گولڈ مال'],
    ['F-10 Markaz', 'Sumbal Road, F-10', 33.6984, 73.0117, 'f10 ایف دس مرکز'],
    ['Islamabad Railway Station', 'I-9, Margalla', 33.6666, 73.0463, 'train station مارگلہ ریلوے اسٹیشن'],
    ['PIMS Hospital', 'Ibn-e-Sina Road, G-8', 33.7059, 73.0538, 'pakistan institute medical sciences پمز ہسپتال'],
    ['NUST', 'Kashmir Highway, H-12', 33.6457, 72.9884, 'national university of sciences and technology نسٹ'],
    ['Lake View Park', 'Rawal Lake', 33.718, 73.1327, 'جھیل راول لیک ویو پارک'],
    ['Faizabad Interchange', 'Islamabad Expressway', 33.6642, 73.083, 'rawalpindi bus station فیض آباد'],
  ]],
  ['Rawalpindi', 'pindi rwp راولپنڈی پنڈی', [
    ['Rawalpindi Railway Station', 'Station Road, Saddar', 33.5992, 73.0474, 'train station ریلوے اسٹیشن صدر'],
    ['Raja Bazaar', 'Fawara Chowk', 33.614, 73.056, 'raja bazar راجہ بازار'],
    ['Ayub National Park', 'Grand Trunk Road', 33.5654, 73.084, 'ایوب پارک'],
    ['Pindi Cricket Stadium', 'Stadium Road, Shamsabad', 33.6517, 73.0755, 'rawalpindi stadium کرکٹ اسٹیڈیم'],
    ['Bahria Town Phase 7', 'Spring North', 33.5241, 73.1014, 'بحریہ ٹاؤن'],
  ]],
  ['Peshawar', 'پشاور', [
    ['Peshawar Museum', 'Saddar Road', 34.0074, 71.5608, 'میوزیم صدر'],
    ['Bacha Khan International Airport (PEW)', 'Airport Road', 33.9899, 71.519, 'باچا خان'],
    ['Qissa Khwani Bazaar', 'Old City', 34.007, 71.5701, 'bazar kissa قصہ خوانی بازار'],
    ['Peshawar Cantonment Railway Station', 'Saddar', 34.0016, 71.54, 'cantt train کینٹ ریلوے اسٹیشن'],
    ['University of Peshawar', 'University Road', 34.0186, 71.4853, 'جامعہ پشاور'],
  ]],
  ['Faisalabad', 'lyallpur fsd فیصل آباد فیصلاباد', [
    ['Clock Tower', 'Ghanta Ghar, Katchery Bazaar', 31.4189, 73.0791, 'گھنٹہ گھر'],
    ['Faisalabad International Airport (LYP)', 'Jhang Road', 31.365, 72.9953, 'انٹرنیشنل'],
    ['Faisalabad Railway Station', 'Station Road', 31.4104, 73.0929, 'train ریلوے اسٹیشن'],
    ['D Ground', 'Peoples Colony', 31.4086, 73.1155, 'ڈی گراؤنڈ'],
  ]],
  ['Multan', 'ملتان', [
    ['Ghanta Ghar', 'Clock Tower, Hussain Agahi', 30.1984, 71.4714, 'گھنٹہ گھر'],
    ['Multan International Airport (MUX)', 'Airport Road', 30.1961, 71.4238, 'انٹرنیشنل'],
    ['Multan Cantt Railway Station', 'Railway Road', 30.1795, 71.4422, 'train ریلوے اسٹیشن'],
    ['Shrine of Shah Rukn-e-Alam', 'Fort Kohna', 30.199, 71.4778, 'شاہ رکن عالم'],
  ]],
  ['Quetta', 'کوئٹہ', [
    ['Quetta Railway Station', 'Zarghoon Road', 30.1927, 67.0011, 'train ریلوے اسٹیشن'],
    ['Quetta International Airport (UET)', 'Airport Road', 30.2514, 66.9378, 'انٹرنیشنل'],
    ['Hanna Lake', 'Hanna Road', 30.2561, 67.0988, 'ہنہ جھیل'],
  ]],
  ['Hyderabad', 'حیدرآباد حیدر آباد', [
    ['Hyderabad Junction Railway Station', 'Station Road', 25.381, 68.3717, 'train ریلوے اسٹیشن'],
    ['Hyderabad Airport (HDD)', 'Kohsar', 25.3194, 68.3635],
    ['Rani Bagh', 'Qasimabad', 25.3821, 68.3392, 'رانی باغ'],
  ]],
  ['Sialkot', 'سیالکوٹ', [
    ['Iqbal Manzil', 'Kashmiri Bazaar', 32.4948, 74.5454, 'اقبال منزل'],
    ['Sialkot International Airport (SKT)', 'Sambrial', 32.5359, 74.3646],
  ]],
  ['Sukkur', 'سکھر', [
    ['Lansdowne Bridge', 'Rohri', 27.6939, 68.8896, 'لینس ڈاؤن پل'],
    ['Sukkur Airport (SKZ)', 'Airport Road', 27.722, 68.7917],
  ]],
  ['Bahawalpur', 'بہاولپور', [
    ['Noor Mahal', 'Noor Mahal Road', 29.3789, 71.668, 'نور محل'],
    ['Bahawalpur Airport (BHV)', 'Airport Road', 29.3481, 71.718],
  ]],
  ['Gujranwala', 'گوجرانوالہ', [
    ['Gujranwala Railway Station', 'GT Road', 32.1573, 74.1896, 'train ریلوے اسٹیشن'],
    ['Nishan-e-Manzil', 'Cantt', 32.2164, 74.1756, 'نشان منزل'],
  ]],
  ['Gilgit', 'گلگت', [
    ['Gilgit Airport (GIL)', 'Airport Road', 35.9188, 74.3336],
    ['Gilgit Bazaar', 'Raja Bazaar', 35.9207, 74.3074, 'bazar بازار'],
  ]],
  ['Skardu', 'سکردو', [
    ['Skardu International Airport (KDU)', 'Airport Road', 35.3387, 75.5386],
    ['Skardu Bazaar', 'College Road', 35.2937, 75.6368, 'bazar بازار'],
  ]],
  ['Gwadar', 'گوادر', [
    ['New Gwadar International Airport (GWD)', 'Gurandani', 25.2967, 62.4988],
    ['Gwadar Port', 'Port Road', 25.1129, 62.3395, 'بندرگاہ'],
  ]],
  ['Murree', 'مری', [
    ['Mall Road', 'GPO Chowk', 33.9072, 73.3943, 'مال روڈ'],
    ['Kashmir Point', 'Viewforth Road', 33.9121, 73.405, 'کشمیر پوائنٹ'],
  ]],
  ['Muzaffarabad', 'مظفر آباد مظفرآباد', [
    ['Red Fort', 'Neelum Road', 34.3833, 73.4676, 'لال قلعہ'],
    ['Muzaffarabad Airport (MFG)', 'Airport Road', 34.3388, 73.5089],
  ]],
  ['Abbottabad', 'abbotabad ایبٹ آباد', [
    ['Ilyasi Mosque', 'Nawan Shehr', 34.1644, 73.2637, 'masjid الیاسی مسجد'],
    ['Ayub Teaching Hospital', 'Mansehra Road', 34.2013, 73.2353, 'ath ایوب ہسپتال'],
  ]],
  ['Chitral', 'چترال', [
    ['Shahi Mosque', 'Chitral Fort', 35.8479, 71.7868, 'masjid شاہی مسجد'],
    ['Chitral Airport (CJL)', 'Airport Road', 35.8818, 71.7983],
  ]],
  ['Rahim Yar Khan', 'رحیم یار خان', [
    ['Rahim Yar Khan Railway Station', 'Railway Road', 28.419, 70.3031, 'train ریلوے اسٹیشن'],
    ['Shaikh Zayed International Airport (RYK)', 'Airport Road', 28.3839, 70.2796, 'sheikh zayed'],
  ]],
  ['Sargodha', 'سرگودھا', [
    ['Sargodha Junction Railway Station', 'Railway Road', 32.0858, 72.6724, 'train ریلوے اسٹیشن'],
    ['University of Sargodha', 'University Road', 32.0755, 72.671, 'جامعہ سرگودھا'],
  ]],
  ['Swat', 'سوات', [
    ['Mingora Bazaar', 'Mingora', 34.7715, 72.3599, 'bazar مینگورہ بازار'],
    ['Swat Museum', 'Saidu Sharif', 34.7564, 72.3579, 'سیدو شریف'],
  ]],
  ['Nawabshah', 'shaheed benazirabad نوابشاہ', [
    ['Nawabshah Railway Station', 'Station Road', 26.2443, 68.4099, 'train ریلوے اسٹیشن'],
    ['Nawabshah Airport (WNS)', 'Airport Road', 26.2194, 68.3901],
  ]],
  ['Turbat', 'تربت', [
    ['University of Turbat', 'Ginnah', 25.9881, 63.0807, 'جامعہ تربت'],
    ['Turbat International Airport (TUK)', 'Airport Road', 25.9848, 63.0289],
  ]],
]

function normalize(value) {
  return value.normalize('NFKD').toLowerCase()
    .replace(/[\p{M}'’ـ]/gu, '')
    .replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

const index = catalog.flatMap(([city, aliases, entries], cityIndex) =>
  entries.map(([name, district, lat, lon, keywords = ''], placeIndex) => {
    const airport = name.includes('Airport')
    const address = district + ', ' + city
    return {
      featured: cityIndex < 3 && placeIndex < 2,
      place: {name, address, lat, lon, ...(airport && {kind:'airport'})},
      title: normalize(name),
      keywords: normalize([name, address, aliases, keywords, 'Pakistan پاکستان',
        airport ? 'hawai adda ایئرپورٹ ایئر پورٹ ائرپورٹ ائر پورٹ ہوائی اڈہ اڈا' : '',
        name.includes('International Airport') ? 'intl انٹرنیشنل' : ''].join(' ')),
    }
  }))

export const featuredPlaces = index.filter(item => item.featured).map(item => item.place)

function proximity(place, near) {
  if (!near) return 0
  const km = Math.hypot((place.lat - near.lat) * 111, (place.lon - near.lon) * 96)
  return Math.floor(km / 10)
}

export function searchLocal(query, near) {
  const text = normalize(query)
  if (!text && !near) return featuredPlaces
  const terms = text.split(' ')
  const rank = (title) => title.startsWith(text) ? 0 : title.includes(' ' + text) ? 1 : 2
  return index
    .filter(({place, keywords}) => text
      ? terms.every(term => (' ' + keywords).includes(' ' + term))
      : place.lat !== near?.lat || place.lon !== near?.lon)
    .sort((a,b) => rank(a.title) - rank(b.title) || proximity(a.place, near) - proximity(b.place, near))
    .slice(0, 6)
    .map(({ place }) => place)
}

// Debounce and cancel superseded calls in the UI.
export async function searchRemote(query, signal) {
  const q = query.trim()
  if (q.length < 3) return []
  const url = import.meta.env.DEV || location.hostname === 'localhost' || location.hostname === '127.0.0.1'
    ? 'https://photon.komoot.io/api/?' + photonParams(q)
    : '/api/places?' + new URLSearchParams({ q })
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Address search is temporarily unavailable.')
  const data = await response.json()
  const results = []
  for (const feature of data.features) {
    if (!isPakistanResult(feature)) continue
    const { properties: p, geometry: { coordinates: [lon, lat] } } = feature
    const street = [p.housenumber, p.street].filter(Boolean).join(' ')
    const name = p.name || street || p.city
    if (!name) continue
    const parts = [street, p.district, p.city, p.state]
    const address = [...new Set(parts.filter(part => part && part !== name))].join(', ') || 'Pakistan'
    if (results.some(place => place.name === name && place.address === address)) continue
    const airport = p.osm_key === 'aeroway' && ['aerodrome','terminal','gate'].includes(p.osm_value ?? '')
    results.push({ name, address, lat, lon, ...(airport && {kind:'airport'}) })
    if (results.length === 6) break
  }
  return results
}

export { estimateTrip } from '../shared/fare.mjs'
