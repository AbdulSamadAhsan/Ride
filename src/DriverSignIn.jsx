import { usePasswordVisibility } from './PasswordField.jsx'
import {currentLanguage,tr} from './language.mjs'
import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, BusFront, ChevronRight, Eye, EyeOff, History, LockKeyhole, Mail, RefreshCw } from 'lucide-react'
import { dispatch } from './dispatch.js'
import { driverToken, loadDriver, publicDriver, validPlate } from './profiles.js'
import { LegacyDriverKey } from './HistoryAccess.jsx'
import { GenderSelect } from './GenderSelect.jsx'
import { vehicles } from './rides.js'
import { normalizeCNIC } from '../shared/cnic.mjs'
import './bus-sign-in.css'

export function DriverSignIn({onConnect,suggested,initialError,busPanel=false}) {
  const ur=currentLanguage()==='ur'
  const [signUp,setRegister]=useState(false)
  const register=!busPanel && signUp
  const [showPassword,setShowPassword]=usePasswordVisibility()
  const [pending,setPending]=useState()
  const [error,setError]=useState(initialError)
  const [plate,setPlate]=useState('')
  const [name,setName]=useState('')
  const [car,setCar]=useState('')
  const [selected,setSelected]=useState()
  const [saved,setSaved]=useState()
  const [fileToken,setFileToken]=useState()
  const vehicle=selected ?? suggested ?? 0

  useEffect(()=>{
    if (!register || !validPlate(plate)) return
    let cancelled=false
    driverToken(plate).then(token=>{
      const profile=token && loadDriver(token)
      if (!cancelled && profile) setSaved(publicDriver(profile))
    }).catch(()=>{/* Registration checks storage again before linking a history. */})
    return ()=>{cancelled=true}
  },[plate,register])

  function switchMode(next) {
    if (pending || next===register) return
    setRegister(next)
    setFileToken(undefined)
    setError('')
    setShowPassword(false)
  }

  async function submit(event) {
    event.preventDefault()
    if (pending) return
    const form=event.currentTarget
    const data=new FormData(form)
    const email=String(data.get('email') ?? '').trim()
    const password=String(data.get('password') ?? '')
    const gender=data.get('gender')
    const cnic=register ? normalizeCNIC(data.get('cnic')) : ''
    const historyOnly=!register && (event.nativeEvent).submitter?.getAttribute('value')==='history'
    const driver={name:name.trim(),plate:plate.trim().toUpperCase(),car:car.trim(),vehicle}
    if (register) {
      if (password.trim().length<6 || password.length>128) return setError('Use at least 6 characters, excluding spaces at the start and end.')
      if (!cnic) {
        const field=form.elements.namedItem('cnic')
        field.setCustomValidity(tr('Enter a valid 13-digit CNIC number.'))
        return field.reportValidity()
      }
      if (!driver.name || !driver.car) return setError('Enter your first name and vehicle details.')
      if (!validPlate(driver.plate)) return setError('Use only letters, numbers, spaces and hyphens for the number plate.')
      if (!fileToken && form.querySelector('input[type=file]')?.files?.length) {
        return setError('Open your history file before registering so we can link your previous rides.')
      }
    }
    setError('')
    setPending(historyOnly?'history':'online')
    setShowPassword(false)
    if (register) form.elements.namedItem('cnic').value=''
    try {
      const legacyToken=register ? fileToken ?? await driverToken(driver.plate) : undefined
      const result=register
        ? await dispatch({action:'registerDriver',email,password,cnic,driver,legacyToken,...(gender && {gender})})
        : await dispatch({action:'loginDriver',email,password})
      form.reset()
      // Only device-local fields come from the old profile. All details
      // visible to riders come from the newly authenticated account.
      const local=loadDriver(result.token) ?? (legacyToken ? loadDriver(legacyToken) : undefined)
      // A bus sign-in must not start a new shift for regular ride requests.
      onConnect({...result,driver:{...local,...publicDriver(result.driver)}},historyOnly || (busPanel && !result.driver.busOnly))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Couldn’t sign in. Please try again.')
    } finally {
      setPending(undefined)
    }
  }

  return <main className="dr-welcome">
    <div className="wrap">
      <form className="dr-sign-in" onSubmit={submit} onChange={()=>setError('')} aria-busy={!!pending}>
        {busPanel ? <>
          <span className="bd-sign-icon"><BusFront size={25} aria-hidden/></span>
          <h1>{ur?'بس ڈرائیور سائن ان':'Bus driver sign in'}</h1>
          <p>{ur?'اپنی بس کی بکنگ دیکھنے اور ٹکٹ چیک کرنے کے لیے منتظم کا دیا ہوا ای میل اور پاس ورڈ استعمال کریں۔':
            'Use the email and password from your fleet admin to manage bus bookings and check tickets.'}</p>
        </> : <>
          <h1>{tr('Drive with Roam')}</h1>
          <p>{tr(register?'Create a driver account for your vehicle.':'Sign in to receive ride requests or view past trips.')}</p>
          <a className="bd-sign-link" href="#bus-driver" aria-disabled={!!pending} onClick={e=>{if(pending)e.preventDefault()}}>
            <BusFront size={20} aria-hidden/>{ur?'بس ڈرائیور سائن ان':'Bus driver sign in'}<ChevronRight size={18} aria-hidden/>
          </a>
          <div className="dr-auth-switch" role="group" aria-label={tr('Driver account')}>
            <button type="button" disabled={!!pending} aria-pressed={!register} onClick={()=>switchMode(false)}>{tr('Sign in')}</button>
            <button type="button" disabled={!!pending} aria-pressed={register} onClick={()=>switchMode(true)}>{tr('Register')}</button>
          </div>
        </>}
        <label>{tr('Email address')}
          <span className="dr-credential"><Mail size={18} aria-hidden/>
            <input name="email" required type="email" autoComplete="username" autoCapitalize="none"
              readOnly={!!pending} maxLength={254} spellCheck={false} placeholder="you@example.com"/>
          </span>
        </label>
        <div className="dr-password">
          <label htmlFor="driver-password">{tr('Password')}</label>
          <div className="dr-credential"><LockKeyhole size={18} aria-hidden/>
            <input id="driver-password" key={register?'new':'current'} name="password" required
              type={showPassword?'text':'password'} autoComplete={register?'new-password':'current-password'}
              readOnly={!!pending} minLength={6} maxLength={128}
              placeholder={tr(register?'At least 6 characters':'Enter your password')}/>
            <button type="button" aria-label={showPassword?'Hide password':'Show password'} disabled={!!pending}
              onClick={()=>setShowPassword(!showPassword)}>{showPassword?<EyeOff size={19}/>:<Eye size={19}/>}</button>
          </div>
        </div>
        {register && <>
          <label>{tr('CNIC number')}
            <input name="cnic" type="text" required inputMode="numeric" dir="ltr" maxLength={32}
              readOnly={!!pending} autoComplete="off" spellCheck={false} placeholder="XXXXX-XXXXXXX-X"
              onInput={e=>e.currentTarget.setCustomValidity('')}
              aria-describedby="driver-cnic-hint"/>
          </label>
          <p id="driver-cnic-hint" className="dr-note">{tr('Enter 13 digits with or without hyphens. Riders cannot see your CNIC number.')}</p>
          <div className="dr-pair">
            <label>{tr('First name')}<input name="name" value={name} readOnly={!!pending} onChange={e=>setName(e.target.value)} required maxLength={40} autoComplete="given-name" placeholder={tr('First name')}/></label>
            <label>{tr('Number plate')}<input name="plate" value={plate} readOnly={!!pending} onChange={e=>{setSaved(undefined);setPlate(e.target.value)}}
              required maxLength={16} autoCapitalize="characters" autoComplete="off" placeholder="ABC-123"/></label>
          </div>
          {saved && (saved.name!==name || saved.car!==car || saved.vehicle!==vehicle) &&
            <button className="dr-restore" type="button" disabled={!!pending} onClick={()=>{
              setName(saved.name)
              setCar(saved.car)
              setPlate(saved.plate)
              setSelected(saved.vehicle)
            }}><RefreshCw size={14}/>Use saved details</button>}
          <GenderSelect disabled={!!pending}/>
          <label>{tr('Vehicle colour, make and model')}
            <input name="car" value={car} readOnly={!!pending} onChange={e=>setCar(e.target.value)}
              required maxLength={60} autoComplete="off" placeholder="White Suzuki Alto"/>
          </label>
          <label>{tr('Ride type')}
            <select name="vehicle" value={vehicle} disabled={!!pending} onChange={e=>setSelected(Number(e.target.value))}>
              {vehicles.map((option,i)=><option key={option.title} value={i}>{option.title} · {option.seats} {option.seats===1?'seat':'seats'}</option>)}
            </select>
          </label>
          <p className="dr-note">Driven with Roam before? Register in your original browser with the same number plate to keep your ride history.</p>
          <LegacyDriverKey onChange={setFileToken}/>
        </>}
        <p className="dr-note">{busPanel ? (ur?'اس سائن ان سے کار کی نئی درخواستیں شروع نہیں ہوں گی۔ انہیں وصول کرنے کے لیے ڈرائیور ڈیش بورڈ سے آن لائن جائیں۔':
          'Also drive a car? New ride requests stay off until you choose Go online in the driver dashboard.')
          : tr('While online, you can receive assignments even if you close this tab. Go offline when you finish work. Sign out on shared devices.')}</p>
        {error && <p className="error" role="alert">{tr(error)}</p>}
        <button className="primary" type="submit" disabled={!!pending}>
          {pending==='online'?(ur?'رابطہ ہو رہا ہے…':'Connecting…'):<>{tr(busPanel?'Sign in':register?'Create account & go online':'Sign in & go online')} <ArrowRight size={19}/></>}
        </button>
        {busPanel ? <a className="bd-sign-return" href="#driver" aria-disabled={!!pending} onClick={e=>{if(pending)e.preventDefault()}}>
          <ArrowLeft size={17} aria-hidden/>{ur?'ڈرائیور سائن ان پر واپس جائیں':'Back to driver sign in'}
        </a> : !register && <button className="secondary" type="submit" value="history" disabled={!!pending}>
          <History size={18}/>{pending==='history'?'Opening…':tr('View ride history offline')}
        </button>}
      </form>
    </div>
  </main>
}
