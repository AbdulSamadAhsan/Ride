import { useEffect, useRef, useState } from 'react'
import { Check, Clipboard, Clock, Coffee, Gauge, MapPin, Share2, Siren, Trash2, Wrench } from 'lucide-react'
import { parseCashCents } from '../shared/totals.mjs'
import { Emergency } from './Emergency.jsx'
import { money } from './Earnings.jsx'
import { Modal } from './Shared.jsx'
import { dispatch } from './dispatch.js'
import { PickupHistory } from './DriverDemand.jsx'
import { pickupPattern } from './driver-demand.mjs'
import { breakMinutes, decisionStats, expenseTypes, idleMinutes, localDay, preferences, progress,
  ratio, readTools, saveTools, shiftStatus, toolsKey, tripSummary } from './DriverTools.mjs'
import './DriverTools.css'

function load(id) {
  try { return {id,data:readTools(id,localStorage)} }
  catch { return {id,data:preferences(),error:true} }
}

export function useDriverTools(id,offline,tripId) {
  const [stored,setStored]=useState(()=>load(id))
  const current=stored.id===id ? stored : load(id)
  const {data}=current
  const [now,setNow]=useState(Date.now)
  const [started,setStarted]=useState(Date.now)
  const input=useRef(Date.now())
  const [lastInput,setLastInput]=useState(Date.now)
  const activityKey=toolsKey(id)+'.activity'

  useEffect(()=>{
    setStored(load(id))
    if (!id) return
    const sync=event=>{
      if (!event.key || event.key===toolsKey(id)) setStored(load(id))
    }
    const timer=setInterval(()=>{
      setNow(Date.now())
      setLastInput(input.current)
    },30_000)
    window.addEventListener('storage',sync)
    return ()=>{clearInterval(timer);window.removeEventListener('storage',sync)}
  },[id])
  useEffect(()=>{setStarted(Date.now())},[id,offline])
  useEffect(()=>{
    if (!id || offline || tripId || !data.idle) return
    let recorded=0
    const activity=()=>{
      input.current=Date.now()
      if (input.current-recorded<5000) return
      recorded=input.current
      setLastInput(recorded)
      try {localStorage.setItem(activityKey,String(recorded))} catch { /* This tab still works. */ }
    }
    const sync=event=>{
      if (event.key!==activityKey) return
      const at=Number(event.newValue)
      if (at>input.current && at<=Date.now()) {
        input.current=at
        setLastInput(at)
      }
    }
    activity()
    const events=['pointerdown','keydown','wheel','touchstart']
    window.addEventListener('storage',sync)
    events.forEach(event=>window.addEventListener(event,activity,{passive:true}))
    return ()=>{
      window.removeEventListener('storage',sync)
      events.forEach(event=>window.removeEventListener(event,activity))
    }
  },[id,offline,tripId,data.idle,activityKey])

  function update(change) {
    const fresh=current.error ? current : load(id)
    const values=change(fresh.error ? data : fresh.data)
    try {
      setStored({id,data:saveTools(id,values,localStorage)})
      return true
    } catch {
      setStored({id,data:preferences(values),error:true})
      return false
    }
  }
  function record(action,rideId) {
    update(old=>({...old,decisions:{...old.decisions,[rideId]:
      old.decisions[rideId]==='cancelDriver' ? 'cancelDriver' : action}}))
  }
  return {data,now,error:current.error,record,update,
    ...shiftStatus({online:!offline,trip:tripId,lastInput,idle:data.idle,rest:data.rest,started,now}),
    rested:()=>setStarted(Date.now())}
}

// Paid time and completion time can differ. Check all history pages, then
// keep amounts, payment dates and coarse pickup groups only while the panel is open.
function Goals({auth,tools}) {
  const {data,update,now}=tools
  const [rides,setRides]=useState()
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    let closed=false
    async function history() {
      const receipts=new Map()
      const areas=new Map()
      let cursor
      do {
        const page=await dispatch({action:'driverHistory',...auth,cursor})
        if (closed) return
        for (const ride of page.rides) if (ride.fare?.paidAt) {
          const {id,status,fare,earnings}=ride
          receipts.set(id,{status,fare,earnings,pattern:pickupPattern(ride,areas)})
        }
        cursor=page.nextCursor
      } while (cursor)
      setRides([...receipts.values()])
    }
    setError('')
    history().catch(e=>{if (!closed) setError(e.message)})
    return ()=>{closed=true}
  },[auth.token,auth.key,attempt])
  const amounts=rides && progress(rides,data.expenses,now)
  const stats=decisionStats(data.decisions)
  const rate=number=>number===undefined?'—':number+'%'
  function save(event) {
    event.preventDefault()
    const fields=new FormData(event.currentTarget)
    const daily=parseCashCents(fields.get('daily')||'0')
    const weekly=parseCashCents(fields.get('weekly')||'0')
    if (daily===undefined || weekly===undefined) return setNotice('Enter valid amounts up to Rs 999,999.99.')
    setNotice(update(old=>({...old,daily,weekly})) ? 'Targets saved.' : '')
  }
  return <>
    {error ? <div className="error" role="alert">{error} <button className="text-link" onClick={()=>retry(n=>n+1)}>Retry</button></div>
      : !rides && <p role="status">Loading paid rides…</p>}
    <form onSubmit={save}>
      {['daily','weekly'].map(key=>{
        const summary=amounts?.[key]
        const percent=summary && ratio(summary.netCents,data[key])
        return <section className="dt-goal" key={key}>
          <strong>{key==='daily'?'Today':'This week'}</strong>
          {summary && <>
            <div className="dt-amount"><b>{money(summary.netCents)}</b><small>{summary.count} paid</small></div>
            {data[key]>0 && <>
              <progress value={Math.min(100,percent)} max="100" aria-label={key+' earnings target'}/>
              <small>{percent}% of {money(data[key])} target</small>
            </>}
            <p>After expenses <strong>{money(summary.remaining)}</strong></p>
          </>}
          <label>{key==='daily'?'Daily':'Weekly'} target (Rs)
            <input name={key} inputMode="decimal" maxLength={9} placeholder="No target" defaultValue={data[key]/100||''}/>
          </label>
        </section>
      })}
      <p>Targets use net earnings from paid rides before your own expenses. Weeks start Monday in Pakistan. Clear a target to remove it.</p>
      <button className="primary">Save targets</button>
      {notice && <p role="status">{notice}</p>}
    </form>
    <h3>Ride decisions</h3>
    <div className="dt-row"><span>Acceptance</span><strong>{rate(stats.acceptance)}</strong></div>
    <div className="dt-row"><span>Driver cancellation</span><strong>{rate(stats.cancellation)}</strong></div>
    <p>{stats.accepted} accepted · {stats.rejected} rejected · {stats.cancelled} cancelled by you</p>
    <p>Based on confirmed choices in this browser. Acceptance counts accepts and rejections. Cancellation counts your accepted rides. Missed offers are excluded.</p>
    {rides&&<PickupHistory rides={rides}/>}
  </>
}

function Expenses({tools:{data,now,update}}) {
  const [notice,setNotice]=useState('')
  const today=localDay(now)
  const {daily,weekly}=progress([],data.expenses,now)
  const sum=rows=>rows.reduce((total,e)=>total+e.cents,0)
  function submit(event) {
    event.preventDefault()
    const form=new FormData(event.currentTarget)
    const cents=parseCashCents(form.get('amount'))
    const day=form.get('day')
    if (!cents || day>today) return setNotice('Enter a past or current date and a positive amount up to Rs 999,999.99.')
    const entry={id:crypto.randomUUID(),type:form.get('type'),day,cents}
    setNotice(update(old=>({...old,expenses:[entry,...old.expenses]})) ? 'Expense added.' : '')
    event.currentTarget.reset()
  }
  return <>
    <div className="dt-row"><span>Today</span><strong>{money(daily.spent)}</strong></div>
    <div className="dt-row"><span>This week</span><strong>{money(weekly.spent)}</strong></div>
    <div className="dt-row"><span>All expenses</span><strong>{money(sum(data.expenses))}</strong></div>
    <form onSubmit={submit}>
      <label>Expense type<select name="type">{expenseTypes.map(type=><option key={type}>{type}</option>)}</select></label>
      <label>Amount (Rs)<input name="amount" required inputMode="decimal" maxLength={9} placeholder="0.00"/></label>
      <label>Expense date<input name="day" type="date" required defaultValue={today} max={today}/></label>
      <button className="primary">Add expense</button>
      {notice && <p role="status">{notice}</p>}
    </form>
    {!!data.expenses.length && <>
      <h3>By category</h3>
      {expenseTypes.map(type=>{
        const total=sum(data.expenses.filter(e=>e.type===type))
        return total>0 && <div key={type} className="dt-row"><span>{type}</span><strong>{money(total)}</strong></div>
      })}
      <h3>Expense log</h3>
      {data.expenses.map(e=><div className="dt-row" key={e.id}>
        <span>{e.type}<small>{e.day}</small></span><strong>{money(e.cents)}</strong>
        <button type="button" className="circle" aria-label={'Remove '+e.type+' expense '+e.day} onClick={()=>{
          if (window.confirm('Remove this '+e.type+' expense of '+money(e.cents)+'?')) {
            update(old=>({...old,expenses:old.expenses.filter(item=>item.id!==e.id)}))
            setNotice('')
          }
        }}><Trash2 size={17}/></button>
      </div>)}
    </>}
    <p>Expenses are for your records only. Roam payments and earnings stay unchanged.</p>
  </>
}

function Service({tools:{data,now,update}}) {
  const today=localDay(now)
  function add(event) {
    event.preventDefault()
    const form=new FormData(event.currentTarget)
    const entry={id:crypto.randomUUID(),title:form.get('service').trim(),day:form.get('day')}
    if (!entry.title) return
    update(old=>({...old,services:[...old.services,entry]}))
    event.currentTarget.reset()
  }
  return <>
    <h3>Vehicle maintenance</h3>
    <p>Due reminders appear in your driver dashboard when you open it.</p>
    <form onSubmit={add}>
      <label>Service<input name="service" required pattern=".*\S.*" maxLength={70} placeholder="Oil change, tyre check…"/></label>
      <label>Due date<input name="day" type="date" defaultValue={today} required/></label>
      <button className="primary">Add reminder</button>
    </form>
    {data.services.map(e=><div className="dt-row" key={e.id}>
      <span>{e.title}<small>{e.day<today?'Overdue':e.day===today?'Due today':'Upcoming'} · {e.day}</small></span>
      <button className="dt-button" onClick={()=>update(old=>({...old,services:old.services.filter(item=>item.id!==e.id)}))}>
        <Check size={16}/>Done
      </button>
    </div>)}
  </>
}

function Preferences({tools:{data,update}}) {
  const [notice,setNotice]=useState('')
  function save(event) {
    event.preventDefault()
    const form=new FormData(event.currentTarget)
    setNotice(update(old=>({...old,destination:form.get('destination'),rest:Number(form.get('rest')),idle:Number(form.get('idle'))}))
      ? 'Preferences saved.' : '')
  }
  return <form onSubmit={save}>
    <label>Preferred destination<input name="destination" maxLength={70} defaultValue={data.destination} placeholder="Area or landmark"/></label>
    <p>Matching drop-off names appear first. Other offers stay available. Some locations are approximate until you accept.</p>
    <label>Break reminder<select name="rest" defaultValue={data.rest}>
      {breakMinutes.map(n=><option key={n} value={n}>{n?'After '+n+' minutes online':'Off'}</option>)}
    </select></label>
    <p>Rest reminders use time online in this tab. Park safely and take a break if you feel tired.</p>
    <label>Inactivity reminder<select name="idle" defaultValue={data.idle}>
      {idleMinutes.map(n=><option key={n} value={n}>{n?'After '+n+' minutes idle':'Off'}</option>)}
    </select></label>
    <p>Get a reminder here after inactivity between rides. You stay online until you choose to go offline.</p>
    <button className="primary">Save preferences</button>
    {notice && <p role="status">{notice}</p>}
  </form>
}

function ShareDetails({text,close}) {
  const [notice,setNotice]=useState('')
  async function send(copy) {
    try {
      if (copy) {
        await navigator.clipboard.writeText(text)
        setNotice('Ride details copied.')
      } else await navigator.share({title:'My Roam ride',text})
    } catch (e) {
      if (e.name!=='AbortError') setNotice('Select and copy the details above manually.')
    }
  }
  return <Modal title="Share ride details" close={close}>
    <div className="dt-panel">
      <p>Share this snapshot only with someone you trust. It includes the route and your vehicle details. It won’t update as you drive.</p>
      <textarea aria-label="Ride details to share" readOnly rows={5} value={text} onFocus={e=>e.currentTarget.select()}/>
      {typeof navigator.share==='function' && <button className="primary" onClick={()=>send(false)}><Share2 size={17}/>Share details</button>}
      <button className="secondary" onClick={()=>send(true)}><Clipboard size={17}/>Copy details</button>
      {notice && <p role="status">{notice}</p>}
    </div>
  </Modal>
}

const sections={Goals,Expenses,Service,Preferences}
export function DriverTools({auth,trip,tools}) {
  const [view,setView]=useState('')
  const [section,setSection]=useState('Goals')
  const {data,now,takeBreak,rested,inactive}=tools
  const due=data.services.filter(e=>e.day<=localDay(now))
  const share=tripSummary(trip)
  const Panel=sections[section]
  const close=()=>setView('')
  const open=name=>{setSection(name);setView('tools')}
  return <section className="dt-launch" aria-label="Driver tools and safety">
    <div className="dt-actions">
      <button aria-haspopup="dialog" onClick={()=>open('Goals')}><Gauge size={18}/>Driver tools</button>
      <button className="dt-sos" aria-label="Emergency SOS" aria-haspopup="dialog" onClick={()=>setView('sos')}><Siren size={18}/>SOS</button>
    </div>
    {share && <button className="dt-info" aria-haspopup="dialog" onClick={()=>setView('share')}><Share2 size={17}/>Share ride details</button>}
    {data.destination && !trip && <button className="dt-info" onClick={()=>open('Preferences')}><MapPin size={17}/>Priority · {data.destination}</button>}
    {due.length>0 && <button className="dt-info dt-due" onClick={()=>open('Service')}><Wrench size={17}/>{due.length} due · {due[0].title}</button>}
    {takeBreak && <div className="dt-rest" role="status"><Coffee size={18}/>Time for a break. Park safely before resting.
      <button className="text-link" onClick={rested}>I’ve rested</button></div>}
    {inactive && <div className="dt-rest" role="status"><Clock size={18}/>You’ve been inactive for {data.idle} minutes. You’re still online and can receive requests.</div>}
    {view==='tools' && <Modal title="Driver tools" close={close}>
      <div className="dt-panel">
        <div role="group" aria-label="Driver tools view" className="dt-switch">
          {Object.keys(sections).map(name=><button key={name} aria-pressed={name===section} onClick={()=>setSection(name)}>{name}</button>)}
        </div>
        {tools.error ? <p role="alert" className="error">Browser storage is unavailable. Changes may be lost when this page closes.</p>
          : <p className="dt-private">Settings, reminders, expenses and decisions are saved for your account in this browser only.</p>}
        <Panel auth={auth} tools={tools}/>
      </div>
    </Modal>}
    {view==='sos' && <Emergency ride={trip} close={close}/>}
    {view==='share' && share && <ShareDetails key={trip.id} text={share} close={close}/>}
  </section>
}
