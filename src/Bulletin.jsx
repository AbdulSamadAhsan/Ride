import { useEffect, useState } from 'react'
import { Megaphone, X } from 'lucide-react'
import { dispatch } from './dispatch.js'
import { currentLanguage } from './language.mjs'
import './bulletin.css'

const key='roam-dismissed-notice'
export function Bulletin({audience}) {
  const [dismissed,setDismissed]=useState(()=>{
    try {return sessionStorage.getItem(key)} catch {return null}
  })
  const [item,setItem]=useState()
  useEffect(()=>{
    let disposed=false,busy=false,timer
    async function refresh() {
      if (document.hidden || disposed || busy || !navigator.onLine) return
      busy=true
      const start=performance.now()
      try {
        const {bulletin,now}=await dispatch({action:'bulletin',audience})
        if (disposed) return
        clearTimeout(timer)
        const remaining=bulletin?.expiresAt-now-(performance.now()-start)
        if (!(remaining>0) || ![audience,'all'].includes(bulletin.audience)) return setItem()
        setItem(bulletin)
        timer=setTimeout(()=>setItem(),remaining)
      } catch { /* The current message still expires locally while offline. */ }
      finally {busy=false}
    }
    refresh()
    const interval=setInterval(refresh,60_000)
    document.addEventListener('visibilitychange',refresh)
    window.addEventListener('online',refresh)
    return ()=>{
      disposed=true
      clearTimeout(timer)
      clearInterval(interval)
      document.removeEventListener('visibilitychange',refresh)
      window.removeEventListener('online',refresh)
    }
  },[audience])
  if (!item || item.id===dismissed || ![audience,'all'].includes(item.audience)) return null
  function dismiss() {
    setDismissed(item.id)
    try {sessionStorage.setItem(key,item.id)} catch { /* Dismiss for this view. */ }
  }
  const urdu=currentLanguage()==='ur'
  return <div className="roam-bulletin">
    <div className="wrap">
      <Megaphone size={18} aria-hidden/>
      <div role="status">
        <strong>{urdu?'روم کی اطلاع':'Roam notice'}</strong>{' '}
        <bdi dir="auto">{item.message}</bdi>
      </div>
      <button onClick={dismiss} aria-label={urdu?'اطلاع بند کریں':'Dismiss notice'}><X size={18} aria-hidden/></button>
    </div>
  </div>
}
