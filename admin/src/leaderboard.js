import { pakistanOffset } from '../../shared/pakistan-time.mjs'
import { day, dayStart, paid } from './model.js'

export function periodStart(now,period) {
  if (period==='all') return 0
  const date=new Date(now+pakistanOffset)
  if (period==='month') return Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1)-pakistanOffset
  if (period==='week') return dayStart(now)-(date.getUTCDay()+6)%7*day
  return dayStart(now)
}

// The admin projection contains one record per booking, including archives.
// Completion and collection can fall in different reporting periods.
export function driverPerformance({rides,now},drivers,period,category) {
  const start=periodStart(now,period)
  const inPeriod=at=>Number.isFinite(at)&&at>=start&&at<=now
  const rows=new Map()
  for(const ride of rides) {
    if (ride.status!=='completed'||(category!==''&&String(ride.vehicle)!==category)) continue
    const driver=drivers.get(ride.driverId)
    if (!driver) continue
    // Both completion paths store the final timestamp in expiresAt.
    const completed=inPeriod(ride.expiresAt??ride.adminCompletedAt??ride.paidAt)
    const collected=paid(ride)&&inPeriod(ride.paidAt)
    if (!completed&&!collected) continue
    const row=rows.get(driver.id)??{driver,completed:0,stars:0,reviews:0,collected:0,netCents:0}
    if (completed) {
      row.completed++
      if (Number.isInteger(ride.rating)&&ride.rating>=1&&ride.rating<=5) {
        row.stars+=ride.rating
        row.reviews++
      }
    }
    if (collected) {
      row.collected++
      row.netCents+=ride.netCents
    }
    rows.set(driver.id,row)
  }
  // Rank on the displayed average so identical scores share a place.
  return Array.from(rows.values(),r=>({
    driver:r.driver,completed:r.completed||null,reviews:r.reviews,
    rating:r.reviews?Math.round(r.stars*100/r.reviews)/100:null,
    collected:r.collected,netCents:r.collected?r.netCents:null,
  }))
}

export function leaders(rows,metric) {
  let first=null,count=0
  for(const row of rows) {
    if (row[metric]===null) continue
    if (!first||row[metric]>first[metric]) {
      first=row
      count=1
    } else if (row[metric]===first[metric]) count++
  }
  return {first,count}
}

export function rankDrivers(rows,metric) {
  const sorted=[...rows].sort((a,b)=>
    (b[metric]??-Infinity)-(a[metric]??-Infinity)||
    a.driver.name.localeCompare(b.driver.name,'en-PK')||a.driver.id.localeCompare(b.driver.id))
  let rank
  return sorted.map((row,i)=>{
    if (row[metric]===null) rank=null
    else if (!i||row[metric]!==sorted[i-1][metric]) rank=i+1
    return {...row,rank}
  })
}
