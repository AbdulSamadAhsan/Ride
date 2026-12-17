import { useEffect, useRef, useState } from 'react'
import { BellOff, BellRing } from 'lucide-react'
import { workers } from './callAlerts.js'
import { RideBell } from './rideBell.js'
import { OfferAlerts } from './offerAlerts.js'
import './driver-bell.css'

const muteKey = 'roam.driver.muteOffers.1'
function isMuted() {
  try {return localStorage.getItem(muteKey)==='1'} catch {return false}
}

export function useDriverBell(online, offers, driverMode, tripId) {
  const inInbox = driverMode && !tripId
  const [alerts] = useState(()=>new OfferAlerts())
  const [bell] = useState(()=>new RideBell())
  const [muted,setMuted] = useState(isMuted)
  const [blocked,setBlocked] = useState(false)
  const version = useRef(0)
  const background = useRef(false)
  const quiet = muted || !inInbox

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
      if (event.target instanceof Element && event.target.closest('.dr-sign-in .primary,.dr-decision .primary,.dr-alert-action[data-enabled=false]')) {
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
    const enabled = event=>{ background.current=event.detail===true }
    window.addEventListener('roam-ride-alerts',enabled)
    return ()=>window.removeEventListener('roam-ride-alerts',enabled)
  },[])

  useEffect(()=>{
    const worker=workers()
    if (!online || !driverMode || !worker) return
    const wake = event=>{
      const {type,kind,rideId}=event.data??{}
      if (type!=='roam-ride' && type!=='roam-ride-open') return
      // The Requests panel unmounts as soon as an assignment arrives.
      // Its alert should still focus this exact trip when clicked.
      if (!background.current && !(type==='roam-ride-open' && tripId && rideId===tripId)) return
      // Let the system sound the alert if the dashboard is hidden or
      // cannot ring. A click can also focus an existing hidden dashboard.
      event.ports[0]?.postMessage(type==='roam-ride-open' ||
        (!document.hidden && inInbox && !blocked && kind!=='assigned'))
      window.dispatchEvent(new Event('roam-ride-wake'))
    }
    worker.addEventListener('message',wake)
    return ()=>worker.removeEventListener('message',wake)
  },[online,driverMode,inInbox,tripId,blocked])

  useEffect(()=>{
    if (alerts.shouldRing(online,offers,quiet || (background.current && document.hidden))) void sound(false)
  },[online,offers,quiet])

  if (!online || !inInbox) return null
  const toggle = ()=>{
    try {localStorage.setItem(muteKey,muted?'0':'1')} catch { /* Keep this tab's choice. */ }
    window.dispatchEvent(new CustomEvent('roam-ride-mute',{detail:!muted}))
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
