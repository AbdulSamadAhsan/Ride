export const sections = ['Overview','Insights','Live rides','Rides','Merchant applications','Groceries','Ambulance','Food delivery','Medicine delivery','Hotels','Flights','Home maintenance','Doctor appointments','Property rentals','Beauty & salon','Car & bike rentals','Bus routes','Live buses','Buses','Bus drivers','Bus payroll','Drivers','Leaderboard','Driver rewards','Riders','Accounts','Ride categories','Payments','Wallet top-ups','Driver documents','Driver reports','Passenger reports','Accident reports','Disputes','Lost items']
export const documentKinds = {cnic:'CNIC',licence:'Driving licence',vehicle:'Vehicle registration'}
export const passengerTopics = {safety:'Safety',conduct:'Passenger conduct',payment:'Payment',damage:'Vehicle damage',other:'Other'}
export const reportTopics = {safety:'Safety',conduct:'Conduct',vehicle:'Vehicle',payment:'Payment',other:'Other'}
export const caseTitle = (item)=>({
  wallet:'Wallet debit',promo:'Missing discount',amount:'Fare amount',
  pickup:'Pickup',route:'Route',service:'Ride service',item:'Lost item',
})[item.topic]
const amounts = new Intl.NumberFormat('en-PK')
const withPaisa = new Intl.NumberFormat('en-PK',{minimumFractionDigits:2,maximumFractionDigits:2})
export const money = (cents)=>'Rs '+(cents%100?withPaisa:amounts).format(cents/100)
export const ref = (id)=>'#'+id.slice(0,8).toUpperCase()
export const busDriverRef = id=>'#'+id.slice(-8).toUpperCase()
// Dispatch lists active accounts in registration order, independently
// of the timetable. Show the latest bus-only registrations first.
export function busDriverGroups(drivers) {
  const busDrivers=[],rideDrivers=[]
  for(const driver of drivers) {
    if(driver.busOnly)busDrivers.push(driver)
    else rideDrivers.push(driver)
  }
  return {busDrivers:busDrivers.reverse(),rideDrivers}
}
export const cashCollectors={company:'Roam office',driver:'Ride driver'}
const dateFormat=(options)=>new Intl.DateTimeFormat('en-GB',{...options,timeZone:'Asia/Karachi'})
export const shortDay=dateFormat({day:'numeric',month:'short'}).format
export const time=dateFormat({hour:'2-digit',minute:'2-digit',hour12:true}).format
const dateTime=dateFormat({day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true})
export const stamp = (n)=>dateTime.format(n)+' PKT'
export const labels={
  searching:'Searching',accepted:'Accepted',arrived:'Arrived',riding:'In progress',completed:'Completed',cancelled:'Cancelled',noShow:'No-show',expired:'Expired',
  pending:'Pending',confirmed:'Confirmed',rejected:'Rejected',open:'Open',closed:'Closed',supported:'Supported',
  approved:'Approved',resolved:'Resolved',dismissed:'Dismissed',
  false:'False claim',inconclusive:'Inconclusive',returned:'Returned',cash:'Cash',transfer:'Bank transfer',wallet:'Wallet',reward:'Reward wallet',
  easypaisa:'Easypaisa',jazzcash:'JazzCash',bank:'Bank transfer',admin:'Admin credit',refund:'Ride refund',cashTopUp:'Cash top-up',
}
export const active=(ride)=>['searching','accepted','arrived','riding'].includes(ride.status)
export const paid=(ride)=>ride.status==='completed' && !!ride.paidAt
export function ridersFor(rides) {
  const byHistory=new Map()
  for(const ride of rides) {
    const id=ride.riderId
    const row=byHistory.get(id)??{id,name:ride.rider,last:ride.createdAt,requests:0,completed:0,amount:0,active:false}
    if(ride.createdAt>row.last) {row.last=ride.createdAt;row.name=ride.rider}
    row.requests++
    if(active(ride)) row.active=true
    if(ride.status==='completed') row.completed++
    if(paid(ride)) row.amount+=ride.totalCents
    byHistory.set(id,row)
  }
  return [...byHistory.values()].sort((a,b)=>b.last-a.last)
}
export const day=86_400_000
const offset=5*3_600_000
export const dayStart=(ms)=>Math.floor((ms+offset)/day)*day-offset
export const sum=(items,value)=>items.reduce((acc,row)=>acc+value(row),0)
export const matches=(q,...fields)=>!q.trim()||fields.some(f=>f?.toLowerCase().includes(q.trim().toLowerCase()))
export function rideActivity(data,period) {
  const start=dayStart(data.now)-(period-1)*day
  const days=Array.from({length:period},(_,i)=>({at:start+i*day,count:0,completed:0,paid:0,fees:0}))
  for(const ride of data.rides) {
    const bucket=days[Math.floor((ride.createdAt-start)/day)]
    if(bucket) {
      bucket.count++
      if(ride.status==='completed') bucket.completed++
    }
    if(paid(ride)) {
      const receipt=days[Math.floor((ride.paidAt-start)/day)]
      if(receipt) {receipt.paid+=ride.totalCents;receipt.fees+=ride.commissionCents+(ride.riderCommissionCents??0)}
    }
  }
  return days
}
