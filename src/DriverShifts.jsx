import {useCallback,useEffect,useRef,useState} from 'react'
import {CalendarClock,ChevronRight,Clock3,Pencil,Plus,RefreshCw} from 'lucide-react'
import {pickupFields,pickupTimestamp} from '../shared/pakistan-time.mjs'
import {dispatch} from './dispatch.js'
import {Modal} from './Shared.jsx'
import {clock,pakistanFormat} from './time.js'
import './driver-shifts.css'

const minute=60_000
const day=24*60*minute
const dateLabel=pakistanFormat({weekday:'short',month:'short',day:'numeric'})
const dateOnly=time=>pickupFields(time).slice(0,10)
const timeOnly=time=>pickupFields(time).slice(11)
const overnight=(start,end)=>dateOnly(start)!==dateOnly(end)
const duration=minutes=>[Math.floor(minutes/60)?Math.floor(minutes/60)+'h':'',minutes%60?minutes%60+'m':''].filter(Boolean).join(' ')
const range=({startsAt,endsAt})=>clock.format(startsAt)+' – '+clock.format(endsAt)+(overnight(startsAt,endsAt)?' next day':'')

function reminder(shift,now) {
  const active=shift.startsAt<=now
  const left=Math.ceil(((active ? shift.endsAt : shift.startsAt)-now)/minute)
  if(left<=15)return (active?'Ends':'Starts')+' in '+left+' min'
  return active ? 'In progress' : ''
}

function ShiftForm({shift,now,busy,error,submit}) {
  const start=shift?.startsAt??Math.ceil((now+15*minute)/(15*minute))*15*minute
  const [date,setDate]=useState(()=>dateOnly(start))
  const [from,setFrom]=useState(()=>timeOnly(start))
  const [to,setTo]=useState(()=>timeOnly(shift?.endsAt??start+8*60*minute))
  const [weeks,setWeeks]=useState(1)
  const startsAt=pickupTimestamp(date,from)
  const endsAt=pickupTimestamp(date,to)+(to<from ? day : 0)
  const last=startsAt+(weeks-1)*7*day
  const problem=!Number.isFinite(startsAt) || !Number.isFinite(endsAt) ? 'Enter your shift date and times.'
    : startsAt<=now ? 'Choose a start time in the future.'
    : startsAt===endsAt ? 'Choose a different end time.'
    : last>now+90*day ? 'All shifts must start within the next 90 days.' : ''
  return <form className="shift-editor" onSubmit={event=>{
    event.preventDefault()
    if(!problem)submit({action:'saveDriverShift',startsAt,endsAt,weeks,...(shift&&{id:shift.id,revision:shift.revision})},
      shift?'Shift updated.':weeks===1?'Shift scheduled.':weeks+' weekly shifts scheduled.')
  }}>
    <p>Use Pakistan time (PKT). An earlier end time means the next day.</p>
    <label>Start date
      <input type="date" min={dateOnly(now)} max={dateOnly(now+90*day)} required value={date}
        onChange={e=>setDate(e.target.value)} disabled={busy}/>
    </label>
    <div className="shift-times">
      <label>Start time<input type="time" required value={from} onChange={e=>setFrom(e.target.value)} disabled={busy}/></label>
      <label>End time<input type="time" required value={to} onChange={e=>setTo(e.target.value)} disabled={busy}/></label>
    </div>
    {!shift && <label>Repeat
      <select value={weeks} disabled={busy} onChange={e=>setWeeks(Number(e.target.value))}>
        <option value={1}>Once</option>
        {Array.from({length:11},(_,i)=><option key={i} value={i+2}>Weekly · {i+2} shifts</option>)}
      </select>
    </label>}
    {problem ? <div className="error">{problem}</div> : <div className="shift-summary" role="status">
      <strong>{dateLabel.format(startsAt)}{weeks>1?' to '+dateLabel.format(last):''}</strong>
      <span>{range({startsAt,endsAt})}</span>
      <span>{duration((endsAt-startsAt)/minute)}{weeks>1?' per shift · '+weeks+' shifts':''}</span>
    </div>}
    <small>{shift?'Only this shift will change.':weeks>1?'You can edit or cancel each shift separately.':'You can edit this shift before it starts.'}</small>
    {error && <div role="alert" className="error">{error}</div>}
    <button type="submit" className="primary" disabled={busy||!!problem}>
      {busy?'Saving…':shift?'Save changes':weeks===1?'Schedule shift':'Schedule '+weeks+' shifts'}
    </button>
  </form>
}

function CancelShift({shift,now,busy,error,submit,back}) {
  const active=shift.startsAt<=now
  return <div>
    <div className="shift-summary">
      <strong>{dateLabel.format(shift.startsAt)}</strong>
      <span>{range(shift)} PKT</span>
    </div>
    <p>Only this shift will be removed. Your online status, rides and bus assignments will stay the same.</p>
    {error && <div role="alert" className="error">{error}</div>}
    <button type="button" className="primary" disabled={busy} onClick={()=>submit({
      action:'cancelDriverShift',id:shift.id,revision:shift.revision,
    },active?'Shift ended.':'Shift cancelled.')}>{busy?'Saving…':active?'End shift':'Confirm cancellation'}</button>
    <button type="button" className="secondary" disabled={busy} onClick={back}>Keep shift</button>
  </div>
}

export default function DriverShifts({auth:{key,token}}) {
  const [open,setOpen]=useState(false)
  const [view,setView]=useState()
  const [data,setData]=useState()
  const [busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [now,setNow]=useState(Date.now)
  const saving=useRef(false)
  const seq=useRef(0)
  const panel=useRef(null)

  const sync=useCallback(async (fields={action:'driverShifts'},success='')=>{
    if(saving.current)return
    const id=++seq.current
    saving.current=!!success
    setBusy(!!success)
    setLoading(!success)
    setError('')
    try {
      const result=await dispatch({...fields,key,token})
      if(seq.current!==id)return
      setData({...result,fetchedAt:Date.now()})
      setNow(result.now)
      if(success) {
        setView(undefined)
        setNotice(success)
      }
    } catch(e) {
      if(seq.current===id)setError(e.message)
    } finally {
      if(seq.current===id) {
        saving.current=false
        setBusy(false)
        setLoading(false)
      }
    }
  },[key,token])

  useEffect(()=>{
    sync()
    const refresh=()=>{if(!document.hidden && !panel.current)sync()}
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
      seq.current++
      saving.current=false
    }
  },[sync])

  useEffect(()=>{
    if(!data || (!data.shifts.length && !open))return
    const tick=()=>setNow(data.now+(Date.now()-data.fetchedAt))
    const timer=window.setInterval(tick,15_000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{
      clearInterval(timer)
      document.removeEventListener('visibilitychange',tick)
    }
  },[open,data])
  useEffect(()=>{
    panel.current?.closest('dialog')?.scrollTo(0,0)
  },[view])

  const shifts=data?.shifts.filter(s=>s.endsAt>now)??[]
  const next=shifts[0]
  const alert=next && reminder(next,now)
  const navigate=target=>{
    if(saving.current)return
    setView(target)
    setNotice('')
    setError('')
  }
  const back=()=>{navigate(undefined);sync()}
  const close=()=>{if(!saving.current){navigate(undefined);setOpen(false)}}
  const title=view?.mode==='cancel' ? (view.shift.startsAt<=now?'End shift early?':'Cancel shift?')
    : view?.shift?'Edit shift':view?'New shift':'My shifts'
  return <>
    <button type="button" className="shift-launch" data-alert={!!alert} aria-haspopup="dialog" onClick={()=>{setOpen(true);sync()}}>
      <CalendarClock size={19} aria-hidden/>
      <span>My shifts
        <small role="status">{error&&!open?'Refresh schedule':next?
          (alert || dateLabel.format(next.startsAt))+' · '+(next.startsAt<=now && alert==='In progress'?'until ':'')+
            clock.format(next.startsAt<=now?next.endsAt:next.startsAt)+' PKT':''}</small>
      </span>
      <ChevronRight size={18} aria-hidden/>
    </button>
    {open && <Modal title={title} close={close} back={view?back:undefined}>
      <div className="shift-panel" ref={panel}>
        {view?.mode==='cancel'?<CancelShift shift={view.shift} now={now} busy={busy} submit={sync} error={error} back={back}/>
          : view?<ShiftForm shift={view.shift} now={now} busy={busy} submit={sync} error={error}/>
          : <>
            <p>Plan work in Pakistan time (PKT). This dashboard reminds you 15 minutes before each shift starts and ends. You control when you go online and offline.</p>
            <button type="button" disabled={loading||!data} className="primary" onClick={()=>navigate({mode:'edit'})}>
              <Plus size={19} aria-hidden/>Add shift
            </button>
            <div className="shift-head">
              <h3>Schedule{data?' · '+shifts.length:''}</h3>
              <button type="button" aria-label="Refresh shifts" className="circle" disabled={loading} onClick={()=>{setNotice('');sync()}}>
                <RefreshCw size={17} aria-hidden/>
              </button>
            </div>
            {notice && <div role="status" className="shift-feedback">{notice}</div>}
            {error && <div className="error" role="alert">{error}</div>}
            {loading && <p role="status">Checking schedule…</p>}
            {data && !loading && !next && <div className="shift-empty">
              <CalendarClock size={28} aria-hidden/>
              <strong>No upcoming shifts</strong>
              <span>Add one shift or plan a weekly schedule.</span>
            </div>}
            {shifts.map(s=>{
              const active=s.startsAt<=now
              return <div className="shift-row" key={s.id}>
                <div><strong>{dateLabel.format(s.startsAt)}</strong>
                  <span>{reminder(s,now)||'Upcoming'}</span>
                </div>
                <div><Clock3 size={16} aria-hidden/>{range(s)}</div>
                <div>
                  {!active && <button type="button" disabled={loading} onClick={()=>navigate({mode:'edit',shift:s})}>
                    <Pencil size={15} aria-hidden/>Edit
                  </button>}
                  <button type="button" disabled={loading} onClick={()=>navigate({mode:'cancel',shift:s})}>
                    {active?'End shift early':'Cancel shift'}
                  </button>
                </div>
              </div>
            })}
          </>}
      </div>
    </Modal>}
  </>
}
