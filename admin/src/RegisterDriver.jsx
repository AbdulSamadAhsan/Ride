import { PasswordField } from '../../src/PasswordField.jsx'
import { useLayoutEffect, useRef, useState } from 'react'
import { AccessError, adminRegisterDriver } from './client.js'
import { X } from 'lucide-react'
import { Dialog } from './Dialog.jsx'
import { normalizeCNIC } from '../../shared/cnic.mjs'

export function RegisterDriver({access,categories,logout,close,registered,dedicatedBus=false,inline=false}) {
  const [busOnly,setBusOnly]=useState(dedicatedBus)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const sending=useRef(false)
  const panel=useRef(null)
  useLayoutEffect(()=>{
    if(!inline)return
    panel.current.scrollIntoView({block:'start'})
    panel.current.querySelector('input[name=name]').focus({preventScroll:true})
  },[inline])
  async function submit(event) {
    event.preventDefault()
    if(sending.current)return
    const form=event.currentTarget
    const fields=new FormData(form)
    const email=fields.get('email').trim().toLowerCase()
    const password=fields.get('password')
    const gender=fields.get('gender')
    const name=fields.get('name').trim()
    if(!name)return setError('Enter the driver’s first name.')
    const cnic=normalizeCNIC(fields.get('cnic'))
    if(!cnic) {
      const field=form.elements.namedItem('cnic')
      field.setCustomValidity('Enter a valid 13-digit CNIC number.')
      return field.reportValidity()
    }
    const driver=busOnly?{name,busOnly:true}:{name,plate:fields.get('plate').trim().toUpperCase(),
      car:fields.get('car').trim(),vehicle:Number(fields.get('vehicle'))}
    if(!busOnly) {
      if(!driver.car)return setError('Enter the vehicle details.')
      if(!/^[\p{L}\p{N}]+$/u.test(driver.plate.normalize('NFKC').replace(/[\s-]/g,''))) {
        return setError('Use letters, numbers, spaces and hyphens for the number plate.')
      }
    }
    if(password.trim().length<6||password.length>128) {
      return setError('Use 6–128 characters for the password. Leading and trailing spaces do not count toward the minimum.')
    }
    sending.current=true
    setBusy(true)
    setError('')
    form.elements.namedItem('password').value=''
    form.elements.namedItem('cnic').value=''
    try {
      const next=await adminRegisterDriver(access,{email,password,gender,cnic,driver})
      const account=next.find(row=>row.role==='driver'&&row.email===email)
      if(!account||!!account.busOnly!==busOnly)throw new Error('Couldn’t confirm the new driver. Refresh accounts before trying again.')
      registered(next,account)
    } catch(e) {
      if(e instanceof AccessError)logout(e.message)
      else setError(e.message)
    } finally {
      sending.current=false
      setBusy(false)
    }
  }
  const dismiss=()=>{if(!sending.current)close(!!error)}
  const form=<form className="access-form driver-registration" onSubmit={submit} autoComplete="off" aria-busy={busy}>
      <fieldset disabled={busy}>
        <legend>Driver details</legend>
        {!dedicatedBus&&<label>Driver type
          <select value={busOnly?'bus':'ride'} onChange={e=>{setBusOnly(e.target.value==='bus');setError('')}}>
            <option value="ride">Ride driver</option>
            <option value="bus">Bus driver</option>
          </select>
        </label>}
        {busOnly&&<p className="registration-bus">Bus drivers automatically get booking access for their assigned departures. Assign a registered bus in Buses or choose a vehicle for each departure.</p>}
        <div className="registration-pair">
          <label>First name<input name="name" required maxLength={40} dir="auto"/></label>
          <label>Gender (optional)
            <select name="gender">
              <option value="">Prefer not to say</option>
              <option value="male">Male</option>
              <option value="female">Female</option>
              <option value="other">Other</option>
            </select>
          </label>
        </div>
        <label>CNIC number<input name="cnic" type="text" required inputMode="numeric" dir="ltr" maxLength={32}
          autoComplete="off" spellCheck={false} placeholder="XXXXX-XXXXXXX-X" aria-describedby="registration-cnic-hint"
          onInput={e=>e.currentTarget.setCustomValidity('')}/></label>
        <small id="registration-cnic-hint">Enter 13 digits with or without hyphens. Use the driver’s CNIC only with their permission.</small>
        <label>Email address<input name="email" type="email" required maxLength={254} spellCheck={false} autoCapitalize="none"/></label>
        <PasswordField label="New password" name="password" autoComplete="new-password" required
          minLength={6} maxLength={128} aria-describedby="registration-password-hint" disabled={busy}/>
        <small id="registration-password-hint">Use 6–128 characters. Share the sign-in details privately with the driver.</small>
      </fieldset>
      {!busOnly&&<fieldset disabled={busy}>
        <legend>Vehicle details</legend>
        <label>Colour, make and model<input name="car" required maxLength={60} placeholder="White Suzuki Alto" dir="auto"/></label>
        <div className="registration-pair">
          <label>Number plate<input name="plate" maxLength={16} required autoCapitalize="characters" spellCheck={false} placeholder="ABC-123"/></label>
          <label>Ride category
            <select name="vehicle" required>
              {categories.map(category=><option key={category.id} value={category.id}>{category.title}</option>)}
            </select>
          </label>
        </div>
      </fieldset>}
      {error&&<p role="alert" className="form-error">{error}</p>}
      <div className="access-actions">
        <button type="button" className="secondary" disabled={busy} onClick={dismiss}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>{busy?'Registering…':'Register driver'}</button>
      </div>
    </form>
  if(inline)return <section ref={panel} className="panel bus-registration" aria-label="Add bus driver"
    onKeyDown={e=>{if(e.key==='Escape')dismiss()}}>
    <header>
      <h2>Add bus driver</h2>
      <button type="button" className="icon" disabled={busy} onClick={dismiss} aria-label="Close registration"><X size={18}/></button>
    </header>
    {form}
  </section>
  return <Dialog title={dedicatedBus?'Add bus driver':'Register driver'} close={dismiss} busy={busy}>{form}</Dialog>
}
