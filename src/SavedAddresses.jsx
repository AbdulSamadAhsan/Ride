import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BriefcaseBusiness, Check, ChevronRight, House, Pencil, Plus, Trash2 } from 'lucide-react'
import { addressKey, loadAddresses, saveAddress, slots } from './saved-addresses.js'
import { fieldFor, LocationInput } from './LocationInput.jsx'
import { Modal } from './Shared.jsx'
import './saved-addresses.css'

export function useAddresses() {
  const [places,setPlaces] = useState(loadAddresses)
  useEffect(()=>{
    const sync = (e)=>{
      if (e.key===null || slots.some(slot=>addressKey(slot)===e.key)) setPlaces(loadAddresses())
    }
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[])
  return {places, save:(slot,value)=>setPlaces(saveAddress(slot,value))}
}

export function AddressShortcuts(props) {
  const [open,setOpen] = useState()
  return <div className="address-shortcuts" role="group" aria-label="Saved addresses">
    {slots.map(slot=>{
      const place=props.book.places[slot]
      const Icon=slot==='Home' ? House : BriefcaseBusiness
      return <button key={slot} type="button" aria-haspopup="dialog" onClick={()=>setOpen(slot)}>
        <Icon size={17} aria-hidden/>
        {place ? slot : 'Add '+slot}
        {place ? <ChevronRight size={16} aria-hidden/> : <Plus size={16} aria-hidden/>}
      </button>
    })}
    {open && createPortal(<AddressDialog {...props} slot={open} close={()=>setOpen(undefined)}/>,document.body)}
  </div>
}

function AddressDialog({slot,book,pickup,destination,choose,close}) {
  const place=book.places[slot]
  const input=useRef(null)
  const [field,setField]=useState(place ? fieldFor(place) : {text:''})
  const [mode,setMode]=useState(place ? 'view' : 'edit')
  const [error,setError]=useState('')
  const [saved,setSaved]=useState(false)
  const editing=mode==='edit' || !place
  const removing=mode==='remove' && !!place
  const title=editing ? (place?'Edit ':'Add ')+slot : removing ? 'Remove '+slot+'?' : slot

  function update(value) {
    try {
      book.save(slot,value)
      setError('')
      if (!value) return close()
      setMode('view')
      setSaved(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save the address.')
    }
  }

  function select(value) {
    setField(fieldFor(value))
    setError('')
  }

  return <Modal title={title} close={close} back={mode!=='view' && place ? ()=>{setMode('view');setError('')} : undefined}>
    <div className="address-dialog">
      {editing ? <>
        <LocationInput editingAddress={slot} input={input} field={field} onChange={value=>{setField(value);setError('')}} onSelect={select}/>
        {field.place && <div className="address-preview"><strong>{field.place.name}</strong><span>{field.place.address}</span></div>}
        {(pickup || destination) && <div className="address-from-trip">
          {([['Pickup',pickup],['Destination',destination]]).map(([label,value])=>value &&
            <button key={label} type="button" onClick={()=>select(value)}>
              <span>Use current {label.toLowerCase()}<strong>{value.name}</strong></span>
              <ChevronRight size={18} aria-hidden/>
            </button>)}
        </div>}
        <p>Saved in this browser only. Anyone using it can see this address.</p>
        <button className="primary" type="button" disabled={!field.place} onClick={()=>field.place && update(field.place)}>
          Save {slot} <Check size={18} aria-hidden/>
        </button>
      </> : <>
        {saved && !removing && <p className="address-saved" role="status"><Check size={17} aria-hidden/>{slot} saved in this browser</p>}
        <div className="address-preview"><strong>{place.name}</strong><span>{place.address}</span></div>
        {removing ? <>
          <p>This removes the shortcut from this browser. Your trip, saved plans and ride history stay unchanged.</p>
          <button type="button" className="secondary remove-address" onClick={()=>update()}>Remove {slot}</button>
          <button type="button" className="secondary" onClick={()=>setMode('view')}>Cancel</button>
        </> : <>
          {[true,false].map(from=><button key={String(from)} className="secondary address-use" type="button"
            onClick={()=>{choose(place,from);close()}}>
            <span className={from ? 'pickup':'dropoff'}><i className="point"/></span>
            {from ? 'Use as pickup' : 'Use as destination'}<ChevronRight size={18} aria-hidden/>
          </button>)}
          <div className="address-manage">
            <button type="button" onClick={()=>{select(place);setSaved(false);setMode('edit')}}><Pencil size={16} aria-hidden/>Edit</button>
            <button type="button" className="remove-address" onClick={()=>{setSaved(false);setMode('remove')}}><Trash2 size={16} aria-hidden/>Remove</button>
          </div>
        </>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </Modal>
}
