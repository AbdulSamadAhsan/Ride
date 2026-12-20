import { useMemo, useState } from 'react'
import { ArrowRight, CarFront, ChevronLeft, ChevronRight, Inbox, LoaderCircle, Search, Star, X, ShieldCheck, Radio, Trophy } from 'lucide-react'
import { Dialog } from './Dialog.jsx'
import { remainingCash } from '../../shared/totals.mjs'
import {
  active,caseTitle,cashCollectors,dayStart,documentKinds,labels,matches,money,paid,passengerTopics,ref,reportTopics,ridersFor,shortDay,stamp,sum,time,
} from './model.js'

const driverFor=(drivers,r)=>r.assignedDriver ?? drivers.get(r.driverId||'')
const awaitingMeter=r=>r.pickupOnly&&!r.meterStopped&&r.status!=='completed'
function Status({value}) {
  return <span className={'status s-'+value}>{labels[value]||value}</span>
}
function When({at}) {
  return <span title={stamp(at)}>{shortDay(at)}<small>{time(at)}</small></span>
}
function Identity({driver}) {
  return driver?<span className="identity"><b dir="auto">{driver.name}</b><small>{driver.plate}</small></span>:<span className="quiet">Unassigned</span>
}
function Empty({children}) {
  return <div className="empty"><Inbox size={27} strokeWidth={1.6}/>{children}</div>
}
function Rows({columns,layout,children}) {
  return <div className={'rows '+layout}>
    <div className="thead" aria-hidden>{columns.map(c=><span key={c}>{c}</span>)}<span/></div>
    {children}
  </div>
}
export function RideList({rides,drivers,select,empty}) {
  if(!rides.length) return <Empty>{empty}</Empty>
  return <Rows layout="rides" columns={['Ride','Route','Driver','Fare','Status']}>
    {rides.map(r=><button key={r.id} className="row" onClick={()=>select({kind:'ride',item:r})}>
      <span><b>{ref(r.id)}</b><small>{shortDay(r.createdAt)} · {time(r.createdAt)}</small></span>
      <span className="route">
        <b dir="auto">{r.pickup}</b><small dir="auto">{r.intercity?'City to city · '+r.dropoff:r.pickupOnly?'Metered ride':r.roundTrip?'Round trip via '+r.stops.at(-1):r.dropoff}</small>
        {r.meterGap&&<small><strong>{extra.meterGap}</strong></small>}
      </span>
      <Identity driver={driverFor(drivers,r)}/>
      <b>{awaitingMeter(r)?(active(r)?'At drop-off':'—'):money(r.totalCents)}{r.rental&&active(r)&&<small>Estimate</small>}</b>
      <Status value={r.noShow?'noShow':r.status}/><ChevronRight size={16}/>
    </button>)}
  </Rows>
}
function driverState(d){return d.dueCents>0?'due':d.dueCents<0?'owed':'settled'}
function balance(d) {return d.dueCents===0?'Settled':d.dueCents<0?'Roam owes':'Due to Roam'}
function DriverList({rows,data,select}) {
  const completed=useMemo(()=>{
    const m=new Map()
    for(const r of data.rides) if(r.driverId&&r.status==='completed') m.set(r.driverId,(m.get(r.driverId)||0)+1)
    return m
  },[data])
  return <Rows layout="drivers" columns={['Driver','Vehicle','Completed','Net earnings','Balance']}>
    {rows.map(d=><button key={d.id} className="row" onClick={()=>select({kind:'driver',item:d})}>
      <Identity driver={d}/><span>{d.car}<small>{data.catalog.categories[d.vehicle]?.title}</small></span><span>{completed.get(d.id)||0}<small>rides</small></span>
      <span>{money(d.netCents)}<small>Net earnings</small></span>
      <span><b>{money(Math.abs(d.dueCents))}</b><small>{balance(d)}</small>
        {d.duesPaused&&<small className="dues-paused">Rides paused</small>}</span><ChevronRight size={16}/>
    </button>)}
  </Rows>
}
function Payments({rows,select,topUps}) {
  return <Rows layout="payments" columns={['Reference',topUps?'Rider':'Vehicle plate',topUps?'Date':'Submitted','Amount','Status']}>
    {rows.map(p=><button key={p.method+'/'+p.id} className="row" onClick={()=>select({kind:'review',item:p})}>
      <span><b dir="auto">{p.reference}</b><small>{labels[p.method]}{p.method==='cashTopUp' && ' · '+(cashCollectors[p.collector] || 'Collector unknown')}</small></span>
      {p.method==='cashTopUp'?<span><b dir="auto">{p.rider}</b><small>{ref(p.riderId)}</small></span>
        :<span>{topUps?ref(p.riderId):p.plate}</span>}
      <When at={p.createdAt}/><b>{money(p.amountCents)}</b><Status value={p.status}/><ChevronRight size={16}/>
    </button>)}
  </Rows>
}
function RiderList({rows,navigate}) {
  return <Rows layout="riders" columns={['Rider','Last request','Requests','Completed','Fares paid']}>
    {rows.map(r=><button key={r.id} className="row" onClick={()=>navigate('Rides',undefined,undefined,r.id)}>
      <span><b>{r.name}</b><small>{ref(r.id)}</small></span>
      <When at={r.last}/>
      <span>{r.requests}<small> requests</small></span>
      <span>{r.completed}<small> completed</small></span>
      <span><b>{money(r.amount)}</b><small>{r.active?'Active ride':'Fares paid'}</small></span>
      <ChevronRight size={16}/>
    </button>)}
  </Rows>
}
function Cases({rows,select}) {
  return <Rows layout="cases" columns={['Ride','Report','Received','Driver reply','Status']}>
    {rows.map(c=><button key={c.id} className="row" onClick={()=>select({kind:'review',item:c})}>
      <span><b>{ref(c.rideId)}</b><small>{c.plate}</small></span>
      <span><b>{caseTitle(c)}</b><small dir="auto">{c.description}</small></span>
      <When at={c.createdAt}/><span>{c.driverReply?'Replied':'No reply'}</span>
      <Status value={c.status}/><ChevronRight size={16}/>
    </button>)}
  </Rows>
}

function DriverReviews({rows,select,documents,passenger}) {
  const topics=passenger?passengerTopics:reportTopics
  const columns=documents?['Document','Driver','Submitted','Vehicle','Status']:['Ride','Report','Received','Driver','Status']
  return <Rows layout="cases driver-reviews" columns={columns}>
    {rows.map(item=><button key={item.id} className="row" aria-haspopup="dialog"
      onClick={()=>select({kind:documents?'document':passenger?'passengerReport':'driverReport',item})}>
      {documents ? <>
        <span><b>{documentKinds[item.kind]}</b><small>{item.files.length===1?'1 file':'2 files'}</small></span>
        <span><b dir="auto">{item.name}</b><small dir="ltr">{item.email}</small></span>
        <When at={item.createdAt}/><span><b>{item.plate}</b><small dir="auto">{item.car}</small></span>
      </> : <>
        <span><b>{ref(item.rideId)}</b><small dir="auto">{item.rider}</small></span>
        <span><b>{topics[item.topic]}</b><small dir="auto">{item.description}</small></span>
        <When at={item.createdAt}/><span><b dir="auto">{item.driver}</b><small>{item.plate}</small></span>
      </>}
      <Status value={item.status}/><ChevronRight size={16}/>
    </button>)}
  </Rows>
}

const filters={
  Rides:['active','searching','accepted','arrived','riding','completed','cancelled','noShow','expired','unpaid','meterGap'],
  Drivers:['due','duesPaused','pending','settled','owed'],
  Riders:['active','completed'],
  Payments:['pending','confirmed','rejected'],
  'Wallet top-ups':['pending','confirmed','rejected'],
  'Driver documents':['pending','approved','rejected'],
  'Passenger reports':['pending','resolved','dismissed'],
  'Driver reports':['pending','resolved','dismissed'],
  Disputes:['open','supported','inconclusive','false'],
  'Lost items':['open','returned','closed'],
}
const extra={active:'All active',unpaid:'Awaiting collection',meterGap:'GPS gap · review',due:'Due to Roam',duesPaused:'Dues paused',owed:'Owed to driver',settled:'Settled'}
const hints={Rides:'Search by ride, place, rider or driver',Drivers:'Search drivers, plates or vehicles',Riders:'Search by name or rider ID',
  'Passenger reports':'Search ride, rider, driver or plate',
  'Driver documents':'Search driver, email or plate','Driver reports':'Search ride, driver, plate or rider',
  Payments:'Search reference or plate','Wallet top-ups':'Search reference, rider or method',Disputes:'Search ride, plate or report','Lost items':'Search ride, plate or item'}
const pageSize=12
const pendingFirst=(a,b)=>Number(b.status==='pending')-Number(a.status==='pending')||(b.reviewedAt??b.createdAt)-(a.reviewedAt??a.createdAt)
export function Records({page,data,drivers,select,filter,day,rider,navigate,documents,loading}) {
  const [query,setQuery]=useState('')
  const [status,setStatus]=useState(filter||'')
  const [date,setDate]=useState(day)
  const [riderId,setRiderId]=useState(rider)
  const riders=useMemo(()=>page==='Riders'?ridersFor(data.rides):[],[page,data.rides])
  const [category,setCategory]=useState('')
  const [offset,setOffset]=useState(0)
  const {categories}=data.catalog
  const vehicle=(index)=>!category || String(index)===category
  const isRide=page==='Rides'
  const isDriver=page==='Drivers'
  const isPayment=page==='Payments'
  const isTopUp=page==='Wallet top-ups'
  const isDocument=page==='Driver documents'
  const passenger=page==='Passenger reports'
  const isReport=passenger || page==='Driver reports'
  const topics=passenger?passengerTopics:reportTopics
  let rows
  if(isRide) rows=data.rides.filter(r=>{
    const d=driverFor(drivers,r)
    return (!status || r.status===status || (status==='noShow'&&r.noShow) || (status==='meterGap'&&r.meterGap) ||
      (status==='active'&&active(r)) || (status==='unpaid'&&r.status==='completed'&&!paid(r))) &&
      (date===undefined||dayStart(r.createdAt)===date) && (!riderId||r.riderId===riderId) && vehicle(r.vehicle) &&
      matches(query,r.id,ref(r.id),r.rider,r.pickup,r.dropoff,r.intercity?'City to city':r.pickupOnly?'Metered ride':'',...r.stops,d?.name,d?.plate,r.categoryTitle,categories[r.vehicle]?.title)
  })
  else if(isDriver) rows=data.drivers.filter(d=>(!status||driverState(d)===status||(status==='pending'&&d.pendingCents>0)||(status==='duesPaused'&&d.duesPaused)) &&
    vehicle(d.vehicle)&&matches(query,d.plate,d.name,d.car,categories[d.vehicle]?.title))
  else if(page==='Riders') rows=riders.filter(r=>(!status||(status==='active'?r.active:r.completed>0))&&matches(query,r.name,r.id,ref(r.id)))
  else if(isPayment) rows=data.payments.filter(p=>(!status||status===p.status)&&matches(query,p.plate,p.reference,labels[p.method]))
  else if(isTopUp) rows=(data.topUps??[]).filter(t=>(!status||status===t.status)&&
    matches(query,t.riderId,ref(t.riderId),t.rider,t.reference,t.rideId,labels[t.method],t.collector,cashCollectors[t.collector],t.plate))
    .sort(pendingFirst)
  else if(isDocument) rows=documents.filter(d=>(!status||status===d.status)&&(!category||category===d.kind)&&
    matches(query,d.id,d.driverId,ref(d.driverId),d.name,d.email,d.plate,d.car,documentKinds[d.kind])).sort(pendingFirst)
  else if(isReport) rows=((passenger?data.passengerReports:data.driverReports)??[]).filter(r=>(!status||status===r.status)&&(!category||category===r.topic)&&
    matches(query,r.id,r.rideId,ref(r.rideId),r.rider,r.riderId,r.driver,r.driverId,r.plate,topics[r.topic],r.description)).sort(pendingFirst)
  else rows=data.cases.filter(c=>(page==='Lost items')===(c.type==='lost') && (!status||status===c.status)&&
    matches(query,c.plate,c.description,c.rideId,ref(c.rideId),caseTitle(c)))
  const first=Math.max(0,Math.min(offset,Math.floor((rows.length-1)/pageSize)*pageSize))
  const visible=rows.slice(first,first+pageSize)
  const filtered=!!(query||status||date||category||riderId)
  return <section className="panel table-panel" aria-busy={loading}>
    {isDriver&&<div className="live-handoff">
      <button className="link" onClick={()=>navigate('Leaderboard')}><Trophy size={17} aria-hidden/>Driver leaderboard <ArrowRight size={15} aria-hidden/></button>
    </div>}
    {isRide&&<div className="live-handoff">
      <button className="link" onClick={()=>navigate('Live rides')}><Radio size={17} aria-hidden/>Live rides and driver assignments <ArrowRight size={15} aria-hidden/></button>
    </div>}
    <div className="filters">
      <label className="search"><Search size={18}/><input aria-label={'Search '+page.toLowerCase()} type="search" value={query} placeholder={hints[page]}
        onChange={event=>{setQuery(event.target.value);setOffset(0)}}/></label>
      {(isRide||isDriver)&&<select aria-label="Ride type" value={category} onChange={e=>{setCategory(e.target.value);setOffset(0)}}>
        <option value="">All categories</option>{categories.map(v=><option key={v.id} value={v.id}>{v.title}</option>)}
      </select>}
      {(isDocument||isReport)&&<select aria-label={isDocument?'Document type':'Report topic'} value={category} onChange={e=>{setCategory(e.target.value);setOffset(0)}}>
        <option value="">{isDocument?'All documents':'All topics'}</option>
        {Object.entries(isDocument?documentKinds:topics).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select>}
      <select aria-label="Status" value={status} onChange={e=>{setStatus(e.target.value);setOffset(0)}}>
        <option value="">All statuses</option>
        {filters[page].map(v=><option key={v} value={v}>{extra[v]||labels[v]}</option>)}
      </select>
    </div>
    {filtered&&<div className="results">
      {riderId&&<span>Rider {ref(riderId)} · </span>}
      {date!==undefined&&<span>{shortDay(date)} · </span>}{rows.length} {rows.length===1?'result':'results'}
      <button onClick={()=>{setQuery('');setDate(undefined);setRiderId(undefined);setStatus('');setCategory('');setOffset(0)}}>Clear filters <X size={13}/></button>
    </div>}
    {loading?<div className="empty" role="status"><LoaderCircle className="spin" size={23}/>Loading {page.toLowerCase()}…</div>:
      !visible.length?<Empty>{filtered?'No matching records. Try another filter.':'No '+page.toLowerCase()+' yet.'}</Empty>:
      isRide?<RideList rides={visible} drivers={drivers} select={select} empty="No rides"/>:
      isDriver?<DriverList rows={visible} data={data} select={select}/>:
      page==='Riders'?<RiderList rows={visible} navigate={navigate}/>:
      isPayment||isTopUp?<Payments rows={visible} select={select} topUps={isTopUp}/>:
      isDocument||isReport?<DriverReviews rows={visible} select={select} documents={isDocument} passenger={passenger}/>:
      <Cases rows={visible} select={select}/>}
    {!loading&&!!rows.length&&<div className="pagination">
      <span>{first+1}–{first+visible.length} of {rows.length}</span>
      <button className="icon" disabled={first===0} aria-label="Previous page" onClick={()=>setOffset(first-pageSize)}><ChevronLeft size={17}/></button>
      <button className="icon" disabled={first+pageSize>=rows.length} aria-label="Next page" onClick={()=>setOffset(first+pageSize)}><ChevronRight size={17}/></button>
    </div>}
  </section>
}

function Facts({items}) {
  return <dl className="facts">{items.map(([field,value])=><div key={field}><dt>{field}</dt><dd>{value}</dd></div>)}</dl>
}
function airportFee(role,cents,percent) {
  if(cents===undefined) return []
  const label=role+' airport fee'+(percent!==undefined?' · '+percent+'%':'')
  return [[label,money(cents)]]
}
export function Details({selection,data,drivers,close,select,track}) {
  if(selection.kind==='driver') {
    const d=selection.item
    const rides=data.rides.filter(r=>r.driverId===d.id)
    const ratings=rides.filter(r=>r.rating)
    return <Dialog title="Driver details" close={close}>
      <div className="vehicle"><CarFront/><div><b>{d.name} · {d.plate}</b><small>{d.car} · {data.catalog.categories[d.vehicle]?.title}</small></div></div>
      <Facts items={[
        ['Completed rides',rides.filter(r=>r.status==='completed').length],
        ['Driver rating',ratings.length?<><Star fill="var(--yellow)" stroke="none" size={17}/> {(sum(ratings,r=>r.rating)/ratings.length).toFixed(1)} ({ratings.length})</>:'No ratings yet'],
        ['Net earnings',money(d.netCents)],['Pending verification',money(d.pendingCents)],
        [balance(d),money(Math.abs(d.dueCents))],
        ...(data.duesPolicy?.limitCents!=null ? [['Driver dues limit',money(data.duesPolicy.limitCents)]] : []),
      ]}/>
      {d.duesPaused&&<p className="dues-message">New rides paused. Once Roam confirms the full balance is cleared, this driver can receive new rides again.</p>}
      <p className="footnote">Balances include pending payments until the fleet confirms receipt.</p>
      <h3 className="recent-title">Latest assignments</h3>
      {rides.slice(0,6).map(r=><button key={r.id} className="assignment" onClick={()=>select({kind:'ride',item:r})}>
        <b>{ref(r.id)}</b>{shortDay(r.createdAt)}<Status value={r.noShow?'noShow':r.status}/><ChevronRight size={16}/>
      </button>)}
    </Dialog>
  }
  const r=selection.item
  const driver=driverFor(drivers,r)
  const account=drivers.get(r.driverId)
  const adjustment=r.roundTripAdjustment
  const rental=r.rentalAdjustment
  const released=(rental??adjustment)?.walletReleasedCents
  const saved=rental?.savingsCents ?? (adjustment && adjustment.travelSavingsCents+adjustment.waitSavingsCents)
  const waitMinutes=adjustment?r.returnWaitMinutes+' of '+adjustment.reservedWaitMinutes:r.returnWaitMinutes
  const adjustable=r.status==='riding' && (r.rental?.startedAt!=null ||
    (r.roundTrip?.startedAt!=null && r.roundTrip.reservedWaitMinutes!=null && r.roundTrip.returnStartedAt!=null))
  const hasWait=r.waitingCents>0 || r.returnWaitCents!=null
  const unpriced=awaitingMeter(r)
  const totalLabel=adjustable?(r.rental?.overtime?'Quoted fare':'Maximum fare'):'Total fare'
  const beforeWaiting=r.pickupOnly ? (hasWait?'Metered fare before waiting':'Metered fare') :
    r.rental && (rental || adjustable) ? (hasWait?'Fare before waiting':totalLabel) :
    adjustment?'Fare before waiting':r.bookingTipCents?'Booked total including tip':'Booked fare'
  const refund=data.topUps?.find(t=>t.method==='refund'&&t.rideId===r.id)
  const cashTopUp=data.topUps?.find(t=>t.method==='cashTopUp'&&t.rideId===r.id)
  const reports=data.cases.filter(c=>c.rideId===r.id)
  const passengerReports=data.passengerReports?.filter(report=>report.rideId===r.id)
  const driverReports=data.driverReports?.filter(report=>report.rideId===r.id)
  return <Dialog title={'Ride '+ref(r.id)} close={close}>
    {r.intercity && <strong>City to city · Fixed fare</strong>}
    <div className="vehicle"><b dir="auto">{r.categoryTitle||data.catalog.categories[r.vehicle]?.title}</b><Status value={r.noShow?'noShow':r.status}/></div>
    <ol className="stops">{[r.pickup,...r.stops,r.dropoff].filter(Boolean).map((s,i)=><li key={i} dir="auto">{s}</li>)}</ol>
    {r.meterGap&&<div className="flash warn"><div><strong>{extra.meterGap}</strong>
      <p>GPS coverage was incomplete. Check the recorded distance and fare with the driver and rider.</p></div></div>}
    <Facts items={[
      ['Requested',stamp(r.createdAt)],['Rider',r.rider],['Driver',driver?driver.name+' · '+driver.plate:'Unassigned'],
      ...(r.noShow?[
        ['Driver arrived',stamp(r.noShow.arrivedAt)],['Eligible to report',stamp(r.noShow.eligibleAt)],
        ['No-show reported',stamp(r.noShow.reportedAt)],['Cancellation fee',money(r.noShowChargeCents)],
        ['Paid from wallet',money(r.noShowWalletCents)],['Carried forward',money(r.noShowDeferredCents)],
      ]:[]),
      ...(r.roundTrip?[
        ['Scheduled return',stamp(r.roundTrip.returnAt)],
        ...(r.roundTrip.waitingSince?[['At turnaround',stamp(r.roundTrip.waitingSince)]]:[]),
        ...(r.roundTrip.returnStartedAt?[['Return started',stamp(r.roundTrip.returnStartedAt)]]:[]),
      ]:[]),
      ...(r.rental?[
        ...(r.rental.startedAt!=null?[['Rental started',stamp(r.rental.startedAt)]]:[]),
        ['Hourly rental reserved',(rental?.reservedMinutes??r.rental.hours*60)+' min'],
        ...(rental?[['Rental time billed',r.minutes+' min']]:[]),
        ...(rental?.extraMinutes>0?[['Overtime included · '+rental.extraMinutes+' min',money(rental.extraCents)]]:[]),
        ...(adjustable&&r.rental.overtime?[['Overtime starts',stamp(r.rental.startedAt+r.rental.hours*3_600_000)]]:[]),
      ]:[]),
      ...(r.km!=null?[['Trip distance',r.km+' km']]:[]),
      ...(r.pickupOnly&&r.minutes!=null?[['Time billed',r.minutes+' min']]:[]),
      ...(adjustment?[['Driving time billed',r.minutes+' of '+adjustment.estimatedMinutes+' min']]:[]),
      unpriced?['Metered ride',active(r)?'Final fare at drop-off':'No trip fare']:
        [beforeWaiting,money(r.totalCents-(r.waitingCents??0)-(r.returnWaitCents??0))],
      ...(r.bookingTipCents?[['Tip included',money(r.bookingTipCents)],['Driver share · '+r.driverTipPercent+'%',money(r.driverTipCents)]]:[]),
      ...(r.waitingCents?[['Pickup wait · '+r.waitingMinutes+' min',money(r.waitingCents)]]:[]),
      ...(r.returnWaitCents!=null?[['Return wait · '+waitMinutes+' min',money(r.returnWaitCents)]]:[]),
      ...(hasWait&&!unpriced?[[totalLabel,money(r.totalCents)]]:[]),
      ...(saved>0?[[rental?'Rental savings':'Travel and wait savings',money(saved)]]:[]),
      ...(released>0?[['Wallet hold released',money(released)]]:[]),
      ['Payment',paid(r)?(labels[r.method||'']||'Collected'):r.status==='completed'?'Awaiting collection':'No fare collected'],
    ]}/>
    {track&&active(r)&&<button className="secondary complete-trigger" onClick={()=>track(r.id)}>
      <Radio size={18} aria-hidden/> {r.status==='riding'?'Track live ride':'Track ride and manage driver'}
    </button>}
    {r.status==='riding'&&r.driverId&&(unpriced?
      <p className="footnote">{r.awaitingReading?'Waiting for the rider to confirm the odometer distance.':'The driver must stop the meter at drop-off.'} Then refresh Rides to review the final fare and issue an admin OTP.</p>:
      r.roundTrip&&!r.roundTrip.returnStartedAt?
      <p className="footnote">Admin completion becomes available when the driver starts the return trip.</p>:
      <button className="primary complete-trigger" onClick={()=>select({kind:'complete',item:r})}>
      <ShieldCheck size={18}/> Complete ride with admin OTP
    </button>)}
    {r.adminCompletedAt&&<div className="completion-note"><ShieldCheck size={18}/><span>Completed by Fleet Office<small>{stamp(r.adminCompletedAt)}</small></span></div>}
    {!!(r.walletPaidCents||r.splitCashCents)&&<Facts items={[
      ...(r.walletPaidCents?[['Paid from wallet',money(r.walletPaidCents)]]:[]),
      ...(r.splitCashCents?[['Cash collected',money(r.splitCashCents)]]:[]),
      ...(!paid(r)?[['Cash due',money(remainingCash(r))]]:[]),
    ]}/>}
    {paid(r)&&<Facts items={[['Paid',stamp(r.paidAt)],['Driver commission',money(r.commissionCents)],
      ...(r.riderCommissionCents?[['Rider commission',money(r.riderCommissionCents)]]:[]),
      ...(r.tipCents?[['Wallet tip',money(r.tipCents)],['Driver share · '+(r.driverTipPercent??100)+'%',money(r.driverTipCents??r.tipCents)]]:[]),
      ...airportFee('Rider',r.riderAirportCents,r.riderAirportPercent),
      ...airportFee('Driver',r.driverAirportCents,r.driverAirportPercent),
      ['Driver net',money(r.netCents)]]}/>}
    {refund?<button className="assignment" onClick={()=>select({kind:'review',item:refund})}>
      Wallet refund · {money(refund.amountCents)} <ArrowRight size={16}/>
    </button>:r.refundableCents>0&&<button className="secondary complete-trigger" onClick={()=>select({kind:'refund',item:r})}>
      Refund to rider wallet
    </button>}
    {cashTopUp&&<button className="assignment" onClick={()=>select({kind:'review',item:cashTopUp})}>
      {labels.cashTopUp} <Status value={cashTopUp.status}/><ArrowRight size={16}/>
    </button>}
    {account&&<button className="assignment" onClick={()=>select({kind:'driver',item:account})}>Driver details <ArrowRight size={16}/></button>}
    {passengerReports?.map(item=><button key={item.id} className="assignment" onClick={()=>select({kind:'passengerReport',item})}>
      Passenger report · {passengerTopics[item.topic]} <Status value={item.status}/><ArrowRight size={16}/>
    </button>)}
    {driverReports?.map(item=><button key={item.id} className="assignment" onClick={()=>select({kind:'driverReport',item})}>
      Driver report · {reportTopics[item.topic]} <Status value={item.status}/><ArrowRight size={16}/>
    </button>)}
    {reports.map(c=><button key={c.id} className="assignment" onClick={()=>select({kind:'review',item:c})}>{caseTitle(c)} <Status value={c.status}/><ArrowRight size={16}/></button>)}
  </Dialog>
}
