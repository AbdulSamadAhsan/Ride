import { useEffect, useRef, useState } from 'react'
import {
  BusFront, CircleAlert, Pencil, Plus, RefreshCw, Search, SquareCheck, Trash2, UsersRound, X,
} from 'lucide-react'
import { Dialog } from './Dialog.jsx'
import { busAssignments } from '../../shared/bus-removal.mjs'
import { plateId } from '../../shared/garage.mjs'
import { AccessError, busTrips } from './client.js'
import { busDriverGroups, busDriverRef, matches, stamp, time } from './model.js'
import './buses.css'

const driverLabel=driver=>driver.name+' · '+busDriverRef(driver.id)
const currentDriver=bus=>bus.driverId?
  (bus.driverName||'Bus driver')+' · '+busDriverRef(bus.driverId):'Unassigned'
const seats=bus=>bus.capacity+(bus.capacity===1?' seat':' seats')+(bus.standingCapacity?' · '+bus.standingCapacity+' standing':'')

function DeleteBus({bus,feed,busy,checking,unavailable,save,close}) {
  const [error,setError]=useState('')
  const stale=feed.buses.find(b=>b.id===bus.id)?.revision!==bus.revision
  const linked=busAssignments(feed.trips,bus)
  const blocked=busy||checking||unavailable||stale||linked.length>0
  async function remove() {
    if(blocked)return
    setError('')
    try {await save(bus,'delete')} catch(e){setError(e.message)}
  }
  return <Dialog title="Delete bus?" busy={busy} close={close}>
    <div className="bus-confirm">
      <strong>{bus.plate} · {seats(bus)}</strong>
      {checking?<p role="status">Checking bus assignments…</p>:
        unavailable||stale?<p role="alert" className="form-error">Refresh Buses and review the latest details before deleting.</p>:
        linked.length>0?<>
          <p>This bus is still in use. Update the following departures in Bus routes before deleting it.</p>
          <ul className="bus-removal-list">{linked.map(t=><li key={t.id}>
            <strong>{t.name}</strong> · {t.status}<br/>{stamp(t.departsAt)}
          </li>)}</ul>
          <a className="link" href="#bus-routes">Open Bus routes</a>
        </>:<>
          <p>This removes the bus from the fleet{bus.driverId?' and clears its assignment to '+currentDriver(bus):''}. The driver account, past trips and payments stay on record.</p>
          <p>This action cannot be undone.</p>
        </>}
      {error&&<p role="alert" className="form-error">{error}</p>}
      <div className="bus-actions">
        <button type="button" className="secondary" disabled={busy} onClick={close}>Keep bus</button>
        <button type="button" className="bus-destructive" disabled={!!blocked} onClick={remove}>{busy?'Deleting…':'Delete bus'}</button>
      </div>
    </div>
  </Dialog>
}

function BusEditor({bus,assignment,driverId,feed,drivers,save,busy,close}) {
  const [approved,setApproved]=useState(!!bus?.standingCapacity)
  const [standing,setStanding]=useState(bus?.standingCapacity??'')
  const [form,setForm]=useState(()=>({
    id:bus?.id??crypto.randomUUID().replaceAll('-','').slice(0,24),
    revision:bus?.revision??0,plate:bus?.plate??'',capacity:bus?.capacity??'',
    driverId:driverId||bus?.driverId||'',
  }))
  const [error,setError]=useState('')
  const panel=useRef(null)
  useEffect(()=>{
    panel.current.querySelector('input:enabled,select:enabled')?.focus({preventScroll:true})
    panel.current.scrollIntoView({block:'start'})
  },[])
  const stale=bus&&feed.buses.find(item=>item.id===bus.id)?.revision!==bus.revision
  const inUse=bus&&feed.trips.some(trip=>(trip.status==='scheduled'||trip.status==='boarding')&&
    (trip.busId===bus.id||plateId(trip.plate)===plateId(bus.plate)))
  const unavailable=form.driverId&&!drivers.some(driver=>driver.id===form.driverId)
  const field=key=>({value:inUse&&key!=='driverId'?bus[key]:form[key],onChange:event=>{
    if(key==='plate'||key==='capacity')setApproved(false)
    setForm({...form,[key]:event.target.value})
    setError('')
  }})
  async function submit(event) {
    event.preventDefault()
    if(stale||busy||unavailable)return
    const plate=inUse?bus.plate:form.plate.trim().toUpperCase()
    const capacity=inUse?bus.capacity:Number(form.capacity)
    const number=plateId(plate)
    if(number.length<2||plate.length>20||!/^[\p{L}\p{N}]+$/u.test(number))
      return setError('Use 2–20 characters with letters, numbers, spaces or hyphens.')
    if(feed.buses.some(item=>item.id!==form.id&&plateId(item.plate)===number))
      return setError('This number plate is already registered.')
    if(!Number.isInteger(capacity)||capacity<1||capacity>80)return setError('Enter a seat count from 1 to 80.')
    const standingCapacity=approved?Number(standing):0
    if(approved && (!Number.isSafeInteger(standingCapacity)||standingCapacity<1))
      return setError('Enter the approved number of standing passengers.')
    setError('')
    try {
      await save({...form,plate,capacity,standingCapacity},assignment?'assign':'edit')
    } catch(e){setError(e.message)}
  }
  return <section ref={panel} className="panel vehicle-editor" aria-labelledby="vehicle-title"
    onKeyDown={e=>{if(e.key==='Escape'&&!busy)close()}}>
    <header>
      <h2 id="vehicle-title">{!bus?'Register bus':!assignment?'Edit bus':bus.driverId?'Change driver':'Assign driver'}</h2>
      <button type="button" className="icon" disabled={busy} onClick={close} aria-label="Close"><X size={18}/></button>
    </header>
    <form onSubmit={submit} aria-busy={busy}>
      <fieldset disabled={busy||stale}>
        {assignment?<div className="vehicle-current">
          <b>{bus.plate} · {seats(bus)}</b>
          <p>Current driver · {currentDriver(bus)}</p>
        </div>:<div className="vehicle-fields">
          <label>Number plate<input required minLength={2} maxLength={20} {...field('plate')} readOnly={!!inUse}
            autoCapitalize="characters" spellCheck={false} placeholder="e.g. KHI-125"/></label>
          <label>Seats<input required type="number" inputMode="numeric" min={1} max={80} step={1}
            {...field('capacity')} readOnly={!!inUse} placeholder="1–80"/></label>
        </div>}
        {inUse&&!assignment&&<p className="vehicle-warning">The plate and seats are locked while this bus has a scheduled or boarding departure.</p>}
        {!assignment&&<div className="vehicle-standing">
          <label><input type="checkbox" checked={approved} onChange={e=>{setApproved(e.target.checked);setError('')}}/>
            This bus is approved for standing passengers</label>
          {approved&&<label>Standing capacity<input required type="number" inputMode="numeric" min={1} step={1}
            value={standing} onChange={e=>{setStanding(e.target.value);setError('')}} placeholder="Approved standing places"/></label>}
          <p>{approved?'Enter only the standing places approved for this vehicle, excluding seats. This limit applies to current and upcoming departures once seats fill.':'Only seated passengers can board. Enable standing only if the vehicle and service permit it.'}</p>
        </div>}
        <label>Default driver<select aria-label="Default driver" {...field('driverId')}>
          <option value="">Unassigned</option>
          {unavailable&&<option disabled value={form.driverId}>Unavailable · {busDriverRef(form.driverId)}</option>}
          {drivers.map(driver=><option key={driver.id} value={driver.id}>{driverLabel(driver)}</option>)}
        </select></label>
        <p>{drivers.length?'Only dedicated bus drivers can be defaults. You can choose a different driver for each new departure.':
          'You can save this bus unassigned. Register or restore a driver in Bus drivers to choose a default.'}</p>
        {bus&&<p>Changing the default affects new departures only. Existing departures keep their assigned driver.</p>}
      </fieldset>
      {unavailable&&<p role="alert" className="form-error">This driver is unavailable. Choose another driver or select Unassigned.</p>}
      {stale?<p role="alert" className="form-error">Someone updated this bus. Close and reopen the form to review the latest details.</p>:
        error&&<p role="alert" className="form-error">{error}</p>}
      <div className="vehicle-actions">
        <button type="button" className="secondary" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className="primary" disabled={busy||!!stale||!!unavailable||(assignment&&form.driverId===bus.driverId)}>
          {busy?'Saving…':assignment?'Save assignment':'Save bus'}
        </button>
      </div>
    </form>
  </section>
}

export function Buses({access,logout,onSchedule,showDrivers,initialDriverId}) {
  const [feed,setFeed]=useState()
  const [loading,setLoading]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [query,setQuery]=useState('')
  const [editor,setEditor]=useState()
  const [removing,setRemoving]=useState()
  const [target,setTarget]=useState(initialDriverId)
  const version=useRef(0)
  const writing=useRef(false)
  async function refresh() {
    if(writing.current||document.hidden)return
    const id=++version.current
    setLoading(true)
    try {
      const next=await busTrips(access)
      if(id!==version.current)return
      setFeed(next)
      setError('')
    } catch(e) {
      if(id!==version.current)return
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    } finally {
      if(id===version.current)setLoading(false)
    }
  }
  useEffect(()=>{
    void refresh()
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      version.current++
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
    }
  },[access])
  useEffect(()=>{
    if(!notice)return
    const timer=setTimeout(()=>setNotice(''),6000)
    return ()=>clearTimeout(timer)
  },[notice])
  async function save(bus,operation) {
    if(writing.current)return
    writing.current=true
    const id=++version.current
    setBusy(true)
    setLoading(false)
    let retry=false
    try {
      const deleting=operation==='delete'
      const next=await busTrips(access,deleting?{action:'deleteBus',id:bus.id,revision:bus.revision}:{action:'saveBus',bus})
      if(id!==version.current)return
      const saved=next.buses.find(item=>item.id===bus.id)
      if(deleting?!!saved:!saved)throw new Error('Couldn’t confirm the update. Refresh the buses before retrying.')
      setFeed(next)
      setNotice(deleting?bus.plate+' deleted.':saved.plate+(!bus.revision?' registered.':operation==='edit'?' updated.':
        saved.driverId?' assigned to '+currentDriver(saved)+'.':' is now unassigned.'))
      setRemoving(undefined)
      setQuery('')
      setError('')
      setTarget('')
      setEditor(undefined)
      window.scrollTo(0,0)
    } catch(e) {
      if(id!==version.current)return
      if(e instanceof AccessError)logout(e.message)
      else {retry=true;throw e}
    } finally {
      writing.current=false
      if(id===version.current) {
        setBusy(false)
        if(retry)void refresh()
      }
    }
  }
  const {busDrivers}=busDriverGroups(feed?.drivers??[])
  const selected=busDrivers.find(driver=>driver.id===target)
  const normalized=plateId(query)
  const buses=(feed?.buses??[]).filter(bus=>matches(query,bus.plate,bus.driverName,
    bus.driverId&&busDriverRef(bus.driverId))||normalized&&plateId(bus.plate).includes(normalized))
  const edit=(bus,assignment=false)=>{
    setNotice('')
    setEditor({bus,assignment,driverId:(!bus||assignment)?selected?.id:''})
  }
  const actions=<>
    <button type="button" className="secondary" onClick={showDrivers}><UsersRound size={17}/>View drivers</button>
    <button type="button" className="primary" onClick={()=>edit()}><Plus size={17}/>Register bus</button>
  </>
  return <div className="bus-fleet">
    <header className="heading">
      <div><h1>Buses</h1><p>Register buses and set a default driver for new departures.</p></div>
      <div className="sync">
        {feed&&<span className={error?'stale':''}>{error?'Last update':'Updated'} {time(feed.now)} PKT</span>}
        <button type="button" className="icon" aria-label="Refresh buses" disabled={loading||busy} onClick={refresh}>
          <RefreshCw size={17} className={loading?'spin':''}/>
        </button>
      </div>
    </header>
    {error&&<div role="alert" className="flash warn"><CircleAlert size={17}/>{error}<button onClick={refresh}>Retry</button></div>}
    {notice&&<div role="status" className="flash"><SquareCheck size={17}/>{notice}</div>}
    {!feed&&!error&&<div className="panel empty" role="status">Loading buses…</div>}
    {feed&&removing&&<DeleteBus bus={removing} feed={feed} busy={busy} checking={loading} unavailable={!!error}
      save={save} close={()=>setRemoving(undefined)}/>}
    {feed&&editor&&<BusEditor {...editor} feed={feed} drivers={busDrivers} save={save} busy={busy}
      close={()=>{setEditor(undefined);window.scrollTo(0,0)}}/>}
    {feed&&!editor&&<>
      {target&&<div className="vehicle-target panel">
        <div>{selected?<><h2>Assign a bus to {driverLabel(selected)}</h2>
          <p>{feed.buses.length?'Choose Assign driver or Change driver on a bus below, or register a new bus with this driver.':
            'Register a bus to set this driver as its default for future departures.'}</p></>:
          <p role="alert">This driver is unavailable. Check their account in Bus drivers.</p>}</div>
        <button type="button" aria-label="Clear driver selection" className="icon" onClick={()=>setTarget('')}><X size={18}/></button>
      </div>}
      <section className="panel" aria-label="Registered buses">
        {!feed.buses.length?<div className="vehicle-empty">
          <i><BusFront size={30}/></i>
          <h2>Register your first bus</h2>
          <p>Enter the number plate and seat count. You can assign a driver now or later, then schedule departures in Bus routes.</p>
          <div className="vehicle-actions">{actions}</div>
        </div>:<>
          <div className="filters">
            <label className="search"><Search size={17}/><input type="search" aria-label="Search buses" value={query}
              onChange={e=>setQuery(e.target.value)} placeholder="Number plate, driver name or ID"/></label>
            {actions}
          </div>
          {!buses.length&&<div className="empty">No matching buses.
            <button className="link" type="button" onClick={()=>setQuery('')}>Clear search</button>
          </div>}
          {buses.map(bus=><article className="vehicle-row" key={bus.id} aria-label={'Bus '+bus.plate}>
            <div className="vehicle-identity">
              <i><BusFront size={21}/></i>
              <div><h3>{bus.plate}</h3><small>{seats(bus)}</small></div>
            </div>
            <div className="vehicle-driver">
              <small>Default driver</small>
              <b>{currentDriver(bus)}</b>
              {bus.driverUnavailable&&<small className="vehicle-warning">Driver unavailable</small>}
            </div>
            <div className="vehicle-actions">
              <button type="button" className="secondary" aria-label={'Edit bus '+bus.plate} onClick={()=>edit(bus)}>
                <Pencil size={15}/>Edit bus
              </button>
              <button type="button" className="secondary" onClick={()=>edit(bus,true)}
                aria-label={(bus.driverId?'Change driver for ':'Assign driver to ')+bus.plate}>
                {bus.driverId?'Change driver':'Assign driver'}
              </button>
              <button type="button" className="secondary vehicle-delete" aria-label={'Delete bus '+bus.plate}
                onClick={()=>{setRemoving(bus);void refresh()}}><Trash2 size={15}/>Delete bus</button>
              <button type="button" className="primary" aria-label={'New departure for '+bus.plate}
                onClick={()=>onSchedule(bus.id)}>New departure</button>
            </div>
          </article>)}
        </>}
      </section>
    </>}
  </div>
}
