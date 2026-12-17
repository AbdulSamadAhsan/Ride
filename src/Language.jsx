import {useSyncExternalStore} from 'react'
import {subscribeLanguage,currentLanguage,chooseLanguage} from './language.mjs'

export function useLanguage() {
  return useSyncExternalStore(subscribeLanguage,currentLanguage,()=> 'en')
}

export function LanguageSwitch() {
  const language=useLanguage()
  return <div>
    <div className="library-tabs" role="group" aria-label="Language / زبان">
      <button lang="en" type="button" aria-pressed={language==='en'} onClick={()=>chooseLanguage('en')}>English</button>
      <button lang="ur" dir="rtl" type="button" aria-pressed={language==='ur'} onClick={()=>chooseLanguage('ur')}>اردو</button>
    </div>
    {language==='ur' && <p lang="ur" dir="rtl">بکنگ، اکاؤنٹ اور حفاظت کے اہم اختیارات اردو میں ہیں۔ کچھ معلومات انگریزی میں رہیں گی۔</p>}
  </div>
}
