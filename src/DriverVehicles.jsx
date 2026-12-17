import { useEffect, useRef, useState } from 'react'
import { CarFront, Check, ChevronRight, LoaderCircle, Pencil, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { Car, Modal } from './Shared.jsx'
import { currentLanguage, tr } from './language.mjs'
import { normalizedPlate, validPlate } from './profiles.js'
import { vehicleFor, vehicles } from './rides.js'
import './driver-vehicles.css'

const proofLabels={approved:'Approved',pending:'Pending',rejected:'Rejected',missing:'Missing'}

export function VehicleButton({disabled,open}) {
  return <button type="button" className="dv-launch" disabled={disabled} onClick={open} aria-haspopup="dialog">
    <CarFront size={19} aria-hidden/>{tr('My vehicles')}<ChevronRight size={17} aria-hidden/>
  </button>
}

function Details({item}) {
  const category=vehicleFor(item.vehicle)
  return <div className="dv-details">
    <div className="dv-preview" style={{background:category.color}}>
      <Car index={item.vehicle} template={category.template}/>
    </div>
    <div>
      <strong dir="auto">{item.car}</strong>
      <span><bdi>{item.plate}</bdi> · <bdi>{category.title}</bdi></span>
    </div>
  </div>
}

export function DriverVehicles({activePlate,request,close,busy,edit,documents}) {
  const [data,setData]=useState()
  const [adding,setAdding]=useState(false)
  const [removing,setRemoving]=useState()
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const [saving,setSaving]=useState(false)
  const inFlight=useRef(false)
  const panel=useRef(null)
  const stale=data && data.driver.plate!==activePlate
  const disabled=busy || saving || !!stale
  const back=()=>{
    setAdding(false)
    setRemoving(undefined)
    setError('')
    setMessage('')
  }

  async function run(action,fields={},notice='') {
    if (inFlight.current || busy) return
    inFlight.current=true
    setSaving(true)
    setError('')
    setMessage('')
    try {
      // Check against the plate on display, even if another tab switches.
      const updated=await request({action,expectedPlate:data?.driver.plate,...fields})
      setData(updated)
      back()
      setMessage(notice)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Couldn’t load your vehicles. Please try again.')
    } finally {
      inFlight.current=false
      setSaving(false)
    }
  }
  useEffect(()=>{void run('driverVehicles')},[])
  useEffect(()=>{
    // The vehicle just selected may have moved from far down the list.
    if (!adding && !removing && (message || error)) panel.current.closest('dialog')?.scrollTo(0,0)
  },[adding,removing,message,error])

  function add(event) {
    event.preventDefault()
    if (disabled) return
    const form=new FormData(event.currentTarget)
    const car=form.get('car').trim()
    const plate=form.get('plate').trim().toUpperCase()
    const vehicle=Number(form.get('vehicle'))
    if (!car || !vehicles[vehicle]) return setError('Enter the vehicle details and choose a ride type.')
    if (!validPlate(plate)) return setError('Use only letters, numbers, spaces and hyphens for the number plate.')
    if (data.vehicles.some(item=>normalizedPlate(item.plate)===normalizedPlate(plate))) {
      return setError('This number plate is already in My vehicles.')
    }
    void run('addVehicle',{driver:{car,plate,vehicle}},'Vehicle added. Select “Use vehicle” to switch.')
  }

  const title=adding ? 'Add vehicle' : removing ? 'Remove vehicle?' : 'My vehicles'
  const warning=(stale || error) && <p role="alert" className="error">
    {stale ? tr('Your active vehicle changed. Refresh to continue.') : tr(error)}
  </p>
  return <Modal title={title} key={title} close={()=>{if (!inFlight.current || !data) close()}}
    back={(adding || removing) && !saving ? back : undefined}>
    <div className="dv-panel" ref={panel} aria-busy={saving} lang={currentLanguage()} dir={currentLanguage()==='ur'?'rtl':'ltr'}>
      {adding ? <form className="profile-form" onSubmit={add} onChange={()=>setError('')}>
        <label>{tr('Vehicle colour, make and model')}
          <input name="car" dir="auto" required maxLength={60} autoComplete="off" readOnly={saving} placeholder="White Suzuki Alto"/>
        </label>
        <label>{tr('Number plate')}
          <input name="plate" dir="auto" required autoCapitalize="characters" autoComplete="off" maxLength={16}
            readOnly={saving} placeholder="ABC-123"/>
        </label>
        <label>{tr('Ride type')}
          <select name="vehicle" required defaultValue="" disabled={saving}>
            <option value="" disabled>{tr('Choose a ride type')}</option>
            {vehicles.map(option=><option key={option.id} value={option.id}>{option.title}</option>)}
          </select>
        </label>
        <p>{tr('Adding a vehicle keeps your current vehicle active. You can switch between rides.')}</p>
        {warning}
        <button className="primary" disabled={disabled}>
          {saving ? <LoaderCircle size={18} className="spin" aria-hidden/> : <Check size={18} aria-hidden/>}
          {tr('Register vehicle')}
        </button>
      </form> : removing ? <>
        <Details item={removing}/>
        <p>{tr('This removes the vehicle and its registration document. Your ride history and earnings stay on your account.')}</p>
        {warning}
        <button type="button" className="primary" disabled={saving} onClick={back}>{tr('Keep vehicle')}</button>
        <button type="button" className="dv-remove" disabled={disabled}
          onClick={()=>run('removeVehicle',{plate:removing.plate},'Vehicle removed.')}>
          <Trash2 size={17} aria-hidden/>{tr('Remove vehicle')}
        </button>
      </> : <>
        <div className="dv-tools">
          <button className="dv-add" type="button" disabled={!data || disabled} onClick={()=>{back();setAdding(true)}}>
            <Plus size={17} aria-hidden/>{tr('Add vehicle')}
          </button>
          <button type="button" aria-label={tr('Refresh status')} disabled={busy || saving} onClick={()=>run('driverVehicles')}>
            <RefreshCw size={17} className={saving ? 'spin' : ''} aria-hidden/>
          </button>
        </div>
        {message && <p role="status" className="dv-message">{tr(message)}</p>}
        {warning}
        {!data && saving && <p role="status">{tr('Loading driver details…')}</p>}
        {data?.vehicles.map(item=><section className={'dv-vehicle'+(item.active ? ' dv-active' : '')}
          key={item.plate} aria-label={item.plate}>
          {item.active && <strong className="dv-current"><Check size={16} aria-hidden/>{tr('Active vehicle')}</strong>}
          <Details item={item}/>
          <div className="dv-proof">
            {tr('Vehicle registration')}
            <span className={'doc-state '+item.documentStatus}>{tr(proofLabels[item.documentStatus])}</span>
          </div>
          <div className="dv-controls">
            {item.active ? <>
              <button type="button" disabled={disabled} onClick={edit}><Pencil size={16} aria-hidden/>{tr('Edit profile')}</button>
              <button type="button" disabled={disabled} onClick={documents}><ShieldCheck size={17} aria-hidden/>{tr('Documents')}</button>
            </> : <>
              <button type="button" className="dv-use" disabled={disabled} aria-label={tr('Use vehicle')+' '+item.plate}
                onClick={()=>run('switchVehicle',{plate:item.plate},'Active vehicle updated.')}>
                {tr('Use vehicle')}
              </button>
              <button type="button" className="dv-remove" disabled={disabled} aria-label={tr('Remove vehicle')+' '+item.plate}
                onClick={()=>{back();setRemoving(item)}}><Trash2 size={17} aria-hidden/></button>
            </>}
          </div>
        </section>)}
        {data && <p>{tr('Only your active vehicle receives requests. Switch to a vehicle to edit it or upload its registration.')}</p>}
      </>}
    </div>
  </Modal>
}
