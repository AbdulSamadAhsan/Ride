import { searchLocal } from '../../src/places.js'
import { day, dayStart, paid, sum } from './model.js'

const hour=3_600_000
const cities=['Karachi','Lahore','Islamabad','Rawalpindi','Multan','Hyderabad','Faisalabad','Peshawar','Quetta',
  'Sialkot','Gujranwala','Sargodha','Abbottabad','Bahawalpur','Larkana','Sukkur','Sahiwal','Gujrat','Mardan',
  'Gilgit','Skardu','Gwadar','Murree','Muzaffarabad','Mingora','Jhelum','Rahim Yar Khan','Turbat','Chitral']
const cityPattern=new RegExp('\\b('+cities.join('|')+')\\b','i')
const other='Other areas'

// Only output a known city or an offline catalogue city, never the typed address.
function areaFor(label) {
  if (!label||label==='Pickup') return other
  const city=label.match(cityPattern)?.[1]
  if (city) return cities.find(name=>name.toLowerCase()===city.toLowerCase())
  const match=searchLocal(label).find(place=>place.name.toLowerCase()===label.toLowerCase())
  return match?.address.split(', ').at(-1)??other
}
function heatmap(rides) {
  const names=new Map()
  const areas=new Map()
  for (const ride of rides) {
    if (!names.has(ride.pickup)) names.set(ride.pickup,areaFor(ride.pickup))
    const area=names.get(ride.pickup)
    let row=areas.get(area)
    if (!row) {
      row={area,total:0,counts:Array(6).fill(0)}
      areas.set(area,row)
    }
    row.total++
    row.counts[Math.floor((ride.createdAt-dayStart(ride.createdAt))/(4*hour))]++
  }
  const rows=[],rest={area:other,total:0,counts:Array(6).fill(0)}
  for (const row of [...areas.values()].sort((a,b)=>b.total-a.total)) {
    if (row.total>=3&&row.area!==other&&rows.length<6) rows.push(row)
    else {
      rest.total+=row.total
      row.counts.forEach((n,i)=>{rest.counts[i]+=n})
    }
  }
  if (rest.total) rows.push(rest)
  return {rows,peak:Math.max(0,...rows.flatMap(r=>r.counts))}
}

// Ordinary least squares on equally spaced weekly counts. Only aggregate
// counts enter the fit, ordered from oldest to newest. Predict one step ahead.
const mean=counts=>sum(counts,n=>n)/counts.length
function predictTrend(counts) {
  const center=(counts.length-1)/2
  const average=mean(counts)
  let covariance=0,variance=0
  counts.forEach((n,i)=>{
    covariance+=(i-center)*(n-average)
    variance+=(i-center)**2
  })
  return Math.max(0,average+(counts.length-center)*covariance/variance)
}

function validatedTrend(samples) {
  if (samples.length<6 || samples.filter(n=>n>0).length<3) return
  const counts=[...samples].reverse()
  // Predict each of the most recent three hours using only prior weeks.
  // A single unusual week must not justify replacing the historical mean.
  let error=0,baseline=0,wins=0
  for (let i=counts.length-3;i<counts.length;i++) {
    const prior=counts.slice(0,i)
    const miss=Math.abs(predictTrend(prior)-counts[i])
    const typical=Math.abs(mean(prior)-counts[i])
    error+=miss
    baseline+=typical
    if (miss<typical) wins++
    if (i===counts.length-1 && miss>typical) return
  }
  if (wins<2 || error>0.9*baseline) return
  return {expected:predictTrend(counts),meanError:error/3,baselineError:baseline/3}
}

export function forecast(rides,now) {
  const next=Math.floor(now/hour)*hour+hour
  const first=rides.reduce((n,r)=>Math.min(n,r.createdAt),now)
  const samples=[]
  for(let week=1;week<=8;week++) {
    const start=next-7*day*week
    if (start<first) break
    samples.push(rides.filter(r=>r.createdAt>=start&&r.createdAt<start+hour).length)
  }
  const expected=samples.length>=2?mean(samples):null
  const trend=validatedTrend(samples)
  return {next,samples,expected,...(trend && {trend})}
}

function performance(rides) {
  const drivers=new Map()
  let assigned=0,cancellations=0
  function record(id,cancelled) {
    const driver=drivers.get(id)??{id,accepted:0,cancelled:0}
    driver.accepted++
    if (cancelled) driver.cancelled++
    drivers.set(id,driver)
  }
  for (const r of rides) {
    const old=r.cancelledDriverIds??[]
    if (old.length||r.driverId) assigned++
    if (r.driverId) record(r.driverId,false)
    for (const id of old) record(id,true)
    cancellations+=old.length
  }
  const rows=[...drivers.values()].sort((a,b)=>b.accepted-a.accepted||b.cancelled-a.cancelled)
  return {rows,assigned,accepted:sum(rows,d=>d.accepted),cancellations}
}

function flags(data,rides,drivers,inPeriod) {
  const cancellationCounts=new Map()
  for (const r of rides) if (r.status==='cancelled'&&r.riderId) {
    cancellationCounts.set(r.riderId,(cancellationCounts.get(r.riderId)??0)+1)
  }
  const riders=[...cancellationCounts.entries()].filter(([,count])=>count>=3).sort((a,b)=>b[1]-a[1])
  const repeatedDrivers=drivers.filter(d=>d.cancelled>=3)
  const groups=new Map()
  for(const item of [...data.payments,...(data.topUps??[])]) {
    if(!inPeriod(item.createdAt)||item.status==='rejected'||!item.reference||['cashTopUp','admin'].includes(item.method)) continue
    const reference=item.reference.normalize('NFKC').replace(/\s/g,'').toUpperCase()
    if(!reference) continue
    const key=(item.method==='transfer'?'bank':item.method)+'/'+reference
    if(!groups.has(key)) groups.set(key,[])
    groups.get(key).push(item)
  }
  return {riders,drivers:repeatedDrivers,duplicates:[...groups.values()].filter(g=>g.length>1)}
}

export const percentage=(amount,count)=>count?Math.round(amount*1000/count)/10:null
export function insights(data,period) {
  const start=dayStart(data.now)-(period-1)*day
  const inPeriod=t=>t>=start&&t<=data.now
  const rides=data.rides.filter(r=>inPeriod(r.createdAt))
  const payments=data.rides.filter(r=>paid(r)&&inPeriod(r.paidAt))
  const finance={
    count:payments.length,
    fares:sum(payments,r=>r.totalCents),
    driverNet:sum(payments,r=>r.netCents),
    driverFees:sum(payments,r=>r.commissionCents),
    riderFees:sum(payments,r=>r.riderCommissionCents??0),
    discounts:sum(payments,r=>r.discountCents??0),
  }
  finance.revenue=finance.driverFees+finance.riderFees
  const drivers=performance(rides)
  return {
    start,now:data.now,finance,drivers,requests:rides.length,
    cancelled:rides.filter(r=>r.status==='cancelled').length,
    heatmap:heatmap(rides),forecast:forecast(data.rides,data.now),
    flags:flags(data,rides,drivers.rows,inPeriod),
  }
}
