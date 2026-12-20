import {bankReferenceUsed,cashReferenceUsed} from './top-ups.mjs'
import {pickupFields} from './pakistan-time.mjs'

export const payrollActions=['adminBusPayroll','saveBusPay','recordBusPay']
const month=time=>pickupFields(time).slice(0,7)
const nextMonth=period=>{
  const [year,m]=period.split('-').map(Number)
  return new Date(Date.UTC(year,m,1)).toISOString().slice(0,7)
}
const conflict=error=>({error,status:409})
const invalid=error=>({error,status:400})
const refKey=s=>s.replace(/[^a-z\d]/gi,'').toUpperCase()
const records=office=>office?.busPayroll??[]

// Freeze the applicable rate in the same conditional write as boarding.
// Tickets collected before configuration earn no retroactive commission.
export function applyBusCommission(office,trip,ticket) {
  const pay=records(office).find(p=>p.driverHash===trip.driverHash)
  if(pay?.commissionBps)ticket.commissionBps=pay.commissionBps
}

// Ticket revenue is the sole source of commission. Derive totals anew so
// neither repeated dashboard reads nor a retried write can credit twice.
function collections(office,driverHash) {
  const all=new Map()
  for(const trip of office?.busTrips??[]) {
    for(const ticket of trip.tickets) {
      if(!ticket.paidAt)continue
      // A handoff changes who collects future tickets only.
      const collector=ticket.collectorHash??trip.driverHash
      if(driverHash && driverHash!==collector)continue
      if(!all.has(collector))all.set(collector,new Map())
      const amounts=all.get(collector)
      const period=month(ticket.paidAt)
      if(!amounts.has(period))amounts.set(period,{collectedCents:0,commissionCents:0})
      const row=amounts.get(period)
      row.collectedCents+=ticket.totalCents
      row.commissionCents+=Math.round(ticket.totalCents*(ticket.commissionBps??0)/10000)
    }
  }
  return all
}

function statement(pay,current,amounts) {
  const history=[],paid=new Map()
  for(const item of pay?.payments??[])paid.set(item.period,(paid.get(item.period)??0)+item.amountCents)
  let salaryCents=0,priorDueCents=0
  // Reconstruct recurring salaries by month, including months with no
  // departures. No cron job or dashboard visit is needed to accrue pay.
  // Earlier ticket collections remain visible even when payroll starts later.
  // Only a saved salary or a rate frozen at boarding can create earnings.
  let first=pay?.started??current
  for(const period of amounts?.keys()??[])if(period<first)first=period
  for(let period=first;period<=current;period=nextMonth(period)) {
    salaryCents=pay?.salaries[period]??salaryCents
    const {collectedCents=0,commissionCents=0}=amounts?.get(period)??{}
    const paidCents=paid.get(period)??0
    const dueCents=salaryCents+commissionCents-paidCents
    const item={period,salaryCents,collectedCents,commissionCents,paidCents,dueCents}
    if(period===current) {
      const nextSalaryCents=pay?.salaries[nextMonth(current)]??salaryCents
      return {history:history.reverse(),summary:{...item,commissionBps:pay?.commissionBps??0,nextSalaryCents,priorDueCents}}
    }
    if(salaryCents || commissionCents || collectedCents)history.push(item)
    priorDueCents+=dueCents
  }
}

export function driverPayroll(office,identity,time,includeHistory=false) {
  const entry=records(office).find(p=>p.driverHash===identity.owner)
  if(!entry)return {}
  const totals=collections(office,identity.owner)
  const {summary,history}=statement(entry,month(time),totals.get(identity.owner))
  if(!includeHistory)return {payroll:summary}
  // A prior month's pay can arrive this month. Keep the pay period separate
  // from the recorded date, and keep private transfer references in payroll.
  const payments=(entry.payments??[]).map(({period,amountCents,at})=>({period,amountCents,at})).reverse()
  return {payroll:{...summary,history,payments}}
}

export function payrollView(office,drivers,time) {
  const period=month(time)
  const totals=collections(office)
  const entries=new Map(records(office).map(p=>[p.driverHash,p]))
  const rows=[]
  function append(driverHash,driverId,name,unavailable) {
    const pay=entries.get(driverHash)
    const {history,summary}=statement(pay,period,totals.get(driverHash))
    const payments=(pay?.payments??[]).map(({period,amountCents,reference,at})=>({period,amountCents,reference,at})).reverse()
    rows.push({driverId,name,unavailable,revision:pay?.revision??0,...summary,history,payments})
    entries.delete(driverHash)
  }
  for(const d of drivers) {
    if(!d.busOnly || (d.unavailable && !entries.has(d.owner) && !totals.has(d.owner)))continue
    append(d.owner,d.id,d.name,!!d.unavailable)
  }
  // A suspension must not hide money already owed or prevent stopping pay.
  for(const p of entries.values())append(p.driverHash,p.driverId,p.name,true)
  return {now:time,period,nextPeriod:nextMonth(period),drivers:rows}
}

export function changePayroll(snapshot,drivers,body,time) {
  const {driverId,revision,period,action}=body
  if(typeof driverId!=='string'||!/^[a-f0-9]{16}$/.test(driverId)||
    !Number.isSafeInteger(revision)||revision<0||typeof period!=='string'||!/^\d{4}-\d{2}$/.test(period))
    return invalid('Check the driver, payroll version and month.')
  const current=month(time)
  const entries=records(snapshot.office)
  const driver=drivers.find(d=>d.busOnly && !d.unavailable && d.id===driverId)
  const old=entries.find(p=>p.driverId===driverId)
  if((!driver&&!old) || (old&&driver&&driver.owner!==old.driverHash))return invalid('Choose a registered bus driver.')
  if((old?.revision??0)!==revision)return conflict('Payroll changed. Refresh and check this driver before trying again.')
  const pay=old??{driverId,driverHash:driver.owner,name:driver.name,revision:0,started:current,salaries:{},payments:[]}
  if(action==='saveBusPay') {
    const {salaryCents,commissionBps}=body
    if(period!==current)return conflict('The payroll month changed. Refresh before saving.')
    if(!Number.isSafeInteger(salaryCents)||salaryCents<0||salaryCents>1_000_000_000||
      !Number.isSafeInteger(commissionBps)||commissionBps<0||commissionBps>10000)
      return invalid('Enter a monthly salary up to Rs 10,000,000 and a commission from 0 to 100%.')
    if(!driver && (salaryCents||commissionBps))return conflict('This driver is unavailable. You can only stop future pay.')
    const {summary}=statement(pay,current)
    if(summary.nextSalaryCents===salaryCents && summary.commissionBps===commissionBps)
      return invalid('Change the salary or commission before saving.')
    // Protect an earned salary. A new salary starts this month in full.
    // Revisions to an existing salary (including zero) take effect next month.
    pay.salaries[summary.salaryCents?nextMonth(current):current]=salaryCents
    pay.commissionBps=commissionBps
  } else if(action==='recordBusPay') {
    const {amountCents,reference}=body
    if(!old || !Number.isSafeInteger(amountCents)||amountCents<1||
      typeof reference!=='string'||!/^[A-Za-z0-9 ._\/-]{3,60}$/.test(reference)||refKey(reference).length<3)
      return invalid('Enter the amount paid and a unique payment reference of 3–60 characters.')
    if(bankReferenceUsed(snapshot.office,reference)||cashReferenceUsed(snapshot.office,reference))
      return conflict('This payment reference has already been recorded.')
    const amounts=collections(snapshot.office,pay.driverHash)
    const {summary,history}=statement(pay,current,amounts.get(pay.driverHash))
    const row=period===current?summary:history.find(h=>h.period===period)
    if(!row || amountCents>row.dueCents)return conflict('Check the month and unpaid amount before recording a payment.')
    pay.payments.push({period,amountCents,reference:reference.trim(),at:time})
  } else return invalid('Unknown payroll action.')
  pay.revision++
  if(!old)entries.push(pay)
  const office=snapshot.office??={cases:[],payments:[]}
  office.busPayroll=entries
  return {changed:true}
}
