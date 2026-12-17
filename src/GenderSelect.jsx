import { useId } from 'react'
import { currentLanguage, tr } from './language.mjs'

// Registration only. The driver's separate matching preferences stay unchanged.
export function GenderSelect({disabled}) {
  const id=useId()
  const lang=currentLanguage()
  return <label className="account-gender" lang={lang} dir={lang==='ur'?'rtl':'ltr'}>
    <span id={id}>{tr('Gender (optional)')}</span>
    <select name="gender" defaultValue="" autoComplete="off" disabled={disabled}
      aria-labelledby={id} aria-describedby={id+'-privacy'}>
      <option value="">{tr('Prefer not to say')}</option>
      <option value="male">{tr('Male')}</option>
      <option value="female">{tr('Female')}</option>
      <option value="other">{tr('Other')}</option>
    </select>
    <small id={id+'-privacy'}>{tr('Other riders and drivers won’t see this. It won’t affect matching.')}</small>
  </label>
}
