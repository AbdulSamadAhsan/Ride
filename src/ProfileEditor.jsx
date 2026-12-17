import { useState } from 'react'
import { CarFront, Check, LockKeyhole } from 'lucide-react'
import { PhotoPicker } from './Avatar.jsx'
import { Modal } from './Shared.jsx'
import { vehicles } from './rides.js'
import { validPlate } from './profiles.js'
import { phoneInput } from '../shared/phone.mjs'
import './profile.css'

export function ProfileEditor(props) {
  const {value, close} = props
  const [first,setFirst] = useState(value.name)
  const [last,setLast] = useState(value.lastName || '')
  const [photo,setPhoto] = useState(value.photo || '')
  const [processing,setProcessing] = useState(false)
  const [saving,setSaving] = useState(false)
  const [error,setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    if (saving || processing) return
    const form = new FormData(event.currentTarget)
    const field = (key) => String(form.get(key) || '').trim()
    const phone = phoneInput(field('phone'))
    const email = field('email')
    if (field('phone') && !phone) {
      return setError('Use 03XX XXXXXXX for a Pakistani mobile, enter an international number or leave it blank.')
    }
    const personal = {name:first.trim(),lastName:last.trim(),photo,phone,email}
    setSaving(true)
    try {
      if (props.driver) {
        const plate = field('plate').toUpperCase()
        const car = field('car')
        const vehicle = Number(field('vehicle'))
        if (!personal.name || !car) throw new Error('Enter your first name and vehicle details.')
        if (!validPlate(plate)) throw new Error('Use only letters, numbers, spaces and hyphens for the number plate.')
        if (!vehicles[vehicle]) throw new Error('Choose a ride type.')
        await props.save({...personal,plate,car,vehicle})
      } else await props.save(personal)
      close()
    } catch (reason) {
      setSaving(false)
      setError(reason instanceof Error ? reason.message : 'Couldn’t save your profile. Please try again.')
    }
  }

  return <Modal title={props.driver ? 'Driver profile' : 'Rider profile'} close={()=>{if (!saving) close()}}>
    <form className="profile-form" onSubmit={submit} onChange={()=>setError('')}>
      {props.loginEmail && <div className="profile-info dr-login-email">
        <LockKeyhole size={16} aria-hidden/><span>Signed in as <strong>{props.loginEmail}</strong></span>
      </div>}
      <PhotoPicker name={first+' '+last} photo={photo} onChange={setPhoto} onBusy={setProcessing}/>
      <div className="profile-pair">
        <label>First name
          <input name={props.driver ? 'name' : 'rider'} required={!!props.driver} value={first}
            onChange={e=>setFirst(e.target.value)} maxLength={40} autoComplete="given-name" placeholder={props.driver ? 'First name' : props.loginEmail ? 'Optional' : 'Guest'}/>
        </label>
        <label>Last name
          <input name="lastName" value={last} onChange={e=>setLast(e.target.value)} maxLength={40} autoComplete="family-name" placeholder="Optional"/>
        </label>
      </div>
      <label>Phone number
        <input name="phone" defaultValue={value.phone} type="tel" maxLength={30} autoComplete="tel" placeholder="+92 3XX XXXXXXX (optional)"/>
      </label>
      <label>{props.driver || props.loginEmail ? 'Contact email on this device' : 'Email address'}
        <input name="email" defaultValue={value.email} type="email" maxLength={254} autoComplete="email" placeholder="Optional"/>
      </label>
      {props.driver && <>
        <h3><CarFront size={20}/>Vehicle details</h3>
        <label>Colour, make and model
          <input name="car" required maxLength={60} defaultValue={props.value.car} placeholder="White Suzuki Alto"/>
        </label>
        <div className="profile-pair">
          <label>Number plate
            <input name="plate" required maxLength={16} autoCapitalize="characters" defaultValue={props.value.plate} placeholder="ABC-123"/>
          </label>
          <label>Ride type
            <select name="vehicle" defaultValue={props.value.vehicle}>
              {vehicles.map((option,i)=><option key={i} value={i}>{option.title}</option>)}
            </select>
          </label>
        </div>
      </>}
      <div className="profile-info"><LockKeyhole size={16} aria-hidden/>
        <span>{props.driver ? 'Riders see your first name and vehicle details after you accept. Changing your plate keeps your ride history.' :
          props.loginEmail ? 'Drivers see your first name once they accept your ride. Your sign-in email stays private.' :
          'Your next driver sees only your first name. Leave it blank to ride as a guest.'} Your phone number stays private unless you share it during a ride.</span>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={processing || saving}>{saving ? 'Saving…' : <>Save profile <Check size={18}/></>}</button>
    </form>
  </Modal>
}
