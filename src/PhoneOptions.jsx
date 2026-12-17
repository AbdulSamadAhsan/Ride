import {currentLanguage,tr} from './language.mjs'
import { useState } from 'react'
import { ChevronDown, Phone, Smartphone } from 'lucide-react'
import { phoneInput } from '../shared/phone.mjs'

// Only allow digits and a leading country-code prefix in phone links.
// Never generate a link from free-form chat text or device service codes.
const valid = (phone) => !!phone && /^\+?\d{7,15}$/.test(phone)

export function PhoneOptions({role,phones,phone,share,fallback}) {
  const other = role === 'driver' ? 'rider' : 'driver'
  const mine = phones?.[role]
  const theirs = phones?.[other]
  const [input,setInput] = useState(phone || '')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const number = phoneInput(input)
    if (!mine && !number) return setError('Use 03XX XXXXXXX for a Pakistani mobile or enter an international number.')
    setError('')
    setBusy(true)
    try {await share(mine ? null : number)}
    catch (reason) {setError(reason instanceof Error ? reason.message : 'Couldn’t update your number. Please try again.')}
    finally {setBusy(false)}
  }

  return <details className="voice-phone" open={!!(mine || theirs || fallback)}>
    <summary><Smartphone size={18}/>{tr('Phone call options')}<ChevronDown size={18}/></summary>
    {valid(theirs) && <div className="phone-dial">
      <a href={'tel:'+theirs}><Phone size={17}/>Dial {theirs}</a>
      <small>Your {other} shared this number. Check it before dialing. Your caller ID may be visible and carrier rates may apply.</small>
    </div>}
    <form onSubmit={submit}>
      {mine ? <>
        <strong>Shared with your {other}</strong>
        <span>{mine}</span>
        <small>Stopping sharing removes the number from Roam. Your {other} may have saved a copy.</small>
      </> : <>
        <label>{tr('Let your '+other+' call your phone')}
          <input name="callback" autoComplete="tel" type="tel" dir="ltr" maxLength={30} placeholder="+92 3XX XXXXXXX"
            value={input} onChange={e=>{setInput(e.target.value);setError('')}}/>
        </label>
        {currentLanguage()==='ur' ? <small lang="ur" dir="rtl">دوسرے شخص کو اس سفر میں آپ کا نمبر نظر آئے گا اور وہ اسے محفوظ کر سکتا ہے۔ صرف اپنا نمبر شیئر کریں۔</small>
          : <small>Your {other} will see this number for this ride and could save it. Only share your own number.</small>}
      </>}
      {error && <small role="alert" className="error">{tr(error)}</small>}
      <button disabled={busy}>{tr(busy ? 'Updating…' : mine ? 'Stop sharing' : 'Share number')}</button>
    </form>
  </details>
}
