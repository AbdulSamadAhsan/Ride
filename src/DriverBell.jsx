import { useEffect, useRef, useState } from 'react'
import { BellOff, BellRing } from 'lucide-react'
import { RideBell } from './rideBell.js'
import { OfferAlerts } from './offerAlerts.js'
import './driver-bell.css'

const muteKey = 'roam.driver.muteOffers.1'
function isMuted() {
  try {return localStorage.getItem(muteKey)==='1'} catch {return false}
}

export function useDriverBell(online, offers, mutedByCall) {
  const [alerts] = useState(()=>new OfferAlerts())
  const [bell] = useState(()=>new RideBell())
  const [muted,setMuted] = useState(isMuted)
  const [blocked,setBlocked] = useState(false)
  const version = useRef(0)
  const quiet = muted || mutedByCall

  async function sound(silent) {
    const current = ++version.current
    const allowed = await (silent ? bell.prime() : bell.play())
    if (current===version.current) setBlocked(!allowed)
  }

  function close() {
    version.current++
    bell.close()
  }

  useEffect(()=>{
    // Capture the activation before sign-in or acceptance awaits dispatch.
    const prime = (event)=>{
      if (event.target instanceof Element && event.target.closest('.dr-sign-in .primary,.dr-decision .primary')) {
        void sound(true)
      }
    }
    if (!quiet) window.addEventListener('click',prime,true)
    return ()=>window.removeEventListener('click',prime,true)
  },[quiet])

  useEffect(()=>{
    const sync = (event)=>{
      if (event.key===muteKey || event.key===null) setMuted(isMuted())
    }
    window.addEventListener('storage',sync)
    window.addEventListener('pagehide',close)
    return ()=>{
      window.removeEventListener('storage',sync)
      window.removeEventListener('pagehide',close)
      close()
    }
  },[])

  useEffect(()=>{
    if (!online || quiet) {
      close()
      setBlocked(false)
    }
  },[online,quiet])

  useEffect(()=>{
    if (alerts.shouldRing(online,offers,quiet)) void sound(false)
  },[online,offers,quiet])

  if (!online || mutedByCall) return null
  const toggle = ()=>{
    try {localStorage.setItem(muteKey,muted?'0':'1')} catch { /* Keep this tab's choice. */ }
    setMuted(!muted)
    if (muted) void sound(true)
  }
  const action = muted ? 'Unmute ride sounds' : 'Mute ride sounds'
  const Icon = muted ? BellOff : BellRing
  return <div className="dr-bell">
    {blocked && !muted && <button type="button" className="dr-bell-enable" onClick={()=>void sound(true)}>
      Enable ride sounds
    </button>}
    <button type="button" title={action} aria-label={action} onClick={toggle}>
      <Icon size={17} aria-hidden/>
      {(!blocked || muted) && action}
    </button>
  </div>
}
