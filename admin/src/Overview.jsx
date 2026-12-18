import { useState } from 'react'
import { ArrowRight, Banknote, ChartNoAxesCombined, CheckCheck, ChevronRight, CircleDollarSign, FileQuestion, Flag, IdCard, PackageSearch, Radio, Route, UserRoundX, Wallet } from 'lucide-react'
import { active, money, rideActivity, shortDay, sum } from './model.js'
import { RideList } from './Records.jsx'
import { Broadcast } from './Broadcast.jsx'

export function Overview({data,counts,drivers,select,navigate,save,saving}) {
  const [period,setPeriod]=useState(7)
  const [hover,setHover]=useState()
  const days=rideActivity(data,period)
  const max=Math.max(2,2*Math.ceil(Math.max(...days.map(d=>d.count))/2))
  const count=sum(days,d=>d.count)
  const completed=sum(days,d=>d.completed)
  const open=data.rides.filter(active)
  const payments=data.payments.filter(p=>p.status==='pending')
  const payouts=data.payouts?.filter(p=>p.status==='pending') ?? []
  const passes=data.driverPasses?.filter(p=>p.status==='pending')??[]
  const topUps=data.topUps?.filter(p=>p.status==='pending')??[]
  const cashCount=topUps.filter(t=>t.method==='cashTopUp').length
  const cases=data.cases.filter(c=>c.status==='open')
  const reports=cases.filter(c=>c.type!=='lost')
  const balance=sum(data.drivers,d=>Math.max(d.dueCents,0))
  const work=[
    {page:'Payments',name:'Pending payments',count:counts.Payments,subtitle:passes.length?
      passes.length+' driver '+(passes.length===1?'pass':'passes')+' · '+(payments.length+payouts.length)+' other':payouts.length?
      payments.length+' incoming · '+payouts.length+' payouts':payments.length?money(sum(payments,p=>p.amountCents))+' submitted':'All payments reviewed',icon:Banknote,filter:'pending'},
    {page:'Wallet top-ups',name:'Wallet top-ups',count:topUps.length,subtitle:topUps.length?money(sum(topUps,t=>t.amountCents))+(cashCount?' · '+cashCount+' cash':' submitted'):'All top-ups reviewed',icon:Wallet,filter:'pending'},
    {page:'Driver documents',name:'Driver documents',count:counts['Driver documents'],subtitle:'Identity and vehicle checks',icon:IdCard,filter:'pending'},
    {page:'Driver reports',name:'Driver reports',count:counts['Driver reports'],subtitle:'Concerns from riders',icon:Flag,filter:'pending'},
    {page:'Passenger reports',name:'Passenger reports',count:counts['Passenger reports'],subtitle:'Concerns from drivers',icon:UserRoundX,filter:'pending'},
    {page:'Disputes',name:'Open disputes',count:reports.length,subtitle:'Ride and fare claims',icon:FileQuestion,filter:'open'},
    {page:'Lost items',name:'Lost items',count:cases.length-reports.length,subtitle:'Open reports',icon:PackageSearch,filter:'open'},
  ]
  return <>
    <div className="metrics">
      {[
        {name:'Active rides',value:open.length,sub:open.filter(r=>r.status==='searching').length+' searching for a driver',icon:Radio,click:()=>navigate('Rides','active')},
        {name:'Total requests',value:count,sub:completed+' completed',icon:Route},
        {name:'Fares collected',value:money(sum(days,d=>d.paid)),sub:'Commission '+money(sum(days,d=>d.fees)),icon:ChartNoAxesCombined},
        {name:'Due to Roam',value:money(balance),sub:'Across all drivers',icon:CircleDollarSign,click:()=>navigate('Drivers','due')},
      ].map(({name,value,sub,icon:Icon,click},i)=>
        <div key={name} className="panel metric">
          <div className="metric-label"><span><Icon size={18}/></span>{name}{click&&<button aria-label={'View '+name.toLowerCase()} onClick={click}><ArrowRight size={16}/></button>}</div>
          <strong>{value}</strong>
          <small>{sub}{(i===1||i===2)?' · '+period+' days':''}</small>
        </div>)}
    </div>
    <div className="overview-pair">
      <section className="panel activity">
        <div className="panel-title"><h2>Ride activity</h2>
          <select aria-label="Reporting period" value={period} onChange={e=>{setPeriod(+e.target.value);setHover(undefined)}}>
            {[7,14,30].map(n=><option key={n} value={n}>Last {n} days</option>)}
          </select>
        </div>
        <div className="chart-info" aria-live="polite">
          {hover!==undefined&&days[hover]?<span>{shortDay(days[hover].at)} · {days[hover].count} requests · {days[hover].completed} completed</span>:
            <><span><i/>Requests</span><span><i/>Completed</span></>}
        </div>
        <div className="chart">
          <div className="chart-axis" aria-hidden><span>{max}</span><span>{max>1?Math.ceil(max/2):''}</span><span>0</span></div>
          <div className="chart-bars">
            {days.map((d,i)=><button key={d.at} onMouseEnter={()=>setHover(i)} onFocus={()=>setHover(i)} onMouseLeave={()=>setHover(undefined)}
              onBlur={()=>setHover(undefined)} aria-label={shortDay(d.at)+', '+d.count+' requests, '+d.completed+' completed. View rides'}
              onClick={()=>navigate('Rides',undefined,d.at)}>
              <div className="bar-pair">
                <i style={{height:100*d.count/max+'%'}}/><i style={{height:100*d.completed/max+'%'}}/>
              </div>
              {i%(period===7?1:period===14?2:5)===0&&<span>{shortDay(d.at)}</span>}
            </button>)}
            {!count&&<div className="empty-chart">No requests in this period</div>}
          </div>
        </div>
      </section>
      <section className="panel attention">
        <div className="panel-title"><h2>Review queue</h2>{work.every(item=>!item.count)&&<CheckCheck size={19} color="var(--green)"/>}</div>
        {work.map(({page,name,count,subtitle,filter,icon:Icon})=><button key={name} onClick={()=>navigate(page,filter)}>
          <i><Icon size={19}/></i><span>{name}<small>{subtitle}</small></span>
          <b className={count?'flag':''}>{count}</b><ChevronRight size={16}/>
        </button>)}
      </section>
    </div>
    <Broadcast current={data.bulletin} save={save} saving={saving}/>
    <section className="panel table-panel">
      <div className="panel-title"><h2>Recent rides</h2>
        <button className="link" onClick={()=>navigate('Rides')}>View all rides <ArrowRight size={16}/></button>
      </div>
      <RideList rides={data.rides.slice(0,5)} drivers={drivers} select={select} empty="New ride requests will appear here."/>
    </section>
  </>
}
