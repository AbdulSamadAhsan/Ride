import { useEffect, useRef, useState } from 'react'
import { BellRing } from 'lucide-react'
import { blocked, subscribe, unsupported } from './callAlerts.js'
import { dispatch } from './dispatch.js'
import './ride-alerts.css'

const muteKey='roam.driver.muteOffers.1'
const changeKey='roam.driver.rideAlerts.1.changed'
function readMute() {
  try { return localStorage.getItem(muteKey)==='1' } catch { return false }
}

function notifyBell(enabled) {
  window.dispatchEvent(new CustomEvent('roam-ride-alerts',{detail:enabled}))
}

export function RideAlerts({auth,offline,paused}) {
  const [muted,setMuted]=useState(readMute)
  const currentMute=useRef(muted)
  const [state,setState]=useState({busy:true})
  const revision=useRef(0)
  const issue=unsupported('ride')

  async function change(action) {
    const version=++revision.current
    const current=()=>version===revision.current
    const save=value=>{ if (current()) setState(value) }
    const send=options=>dispatch({action:'rideAlerts',...auth,...options})
    let previous=action==='restore' ? {} : state
    save({...previous,busy:true})
    try {
      // The authenticated session owns the opt-in. A browser permission or a
      // call subscription alone must never opt a different driver in.
      if (action==='restore') {
        previous=await send()
        if (!current() || !previous.enabled) return save(previous)
      }
      let result
      if (action==='disable') result=await send({subscription:null})
      else if (action==='mute') result=await send({muted})
      else {
        if (issue) return save({...previous,busy:false,ready:false})
        let permission=Notification.permission
        if (permission==='default' && action==='enable') permission=await Notification.requestPermission()
        if (!current()) return
        if (permission!=='granted') return save({...previous,busy:false,ready:false,retry:'enable',
          error:permission==='denied' ? blocked : 'Allow notifications to receive requests when Roam is closed.'})
        const subscription=await subscribe({preserveShared:true,silent:action==='restore'})
        if (!current()) return
        result=await send({subscription:subscription.toJSON(),muted:currentMute.current})
      }
      if (!current()) return
      save({...result,ready:result.enabled})
      if (action==='enable' || action==='disable') {
        // A shared endpoint may have moved between drivers. Signal every tab
        // to recheck its own session, without storing any credentials.
        try { localStorage.setItem(changeKey,String(Date.now())) } catch { /* This tab still works. */ }
      }
    } catch {
      const error=previous.enabled==null ? 'Couldn’t check ride alerts. Try again.' :
        action==='disable' ? 'Couldn’t turn off ride alerts. Try again.' :
        action==='mute' ? 'Couldn’t update the background sound setting. Try again.' :
        !issue && Notification.permission==='denied' ? blocked :
        'Couldn’t enable background alerts. Keep Roam open for requests or try again.'
      const retry=action==='disable' ? null : action==='mute' ? 'mute' : 'enable'
      save({...previous,busy:false,error,retry})
    }
  }

  useEffect(()=>{
    void change('restore')
    const updateMute=value=>{
      currentMute.current=value
      setMuted(value)
    }
    const sync=event=>{
      if (event.key===muteKey || event.key===null) updateMute(readMute())
      if (event.key===changeKey) void change('restore')
    }
    const mute=event=>updateMute(event.detail===true)
    window.addEventListener('storage',sync)
    window.addEventListener('roam-ride-mute',mute)
    return ()=>{
      revision.current++
      window.removeEventListener('storage',sync)
      window.removeEventListener('roam-ride-mute',mute)
    }
  },[auth.token,auth.key])

  // Serialize rapid mute changes, including changes during registration.
  useEffect(()=>{
    if (!state.ready || state.busy) return
    if (state.retry==='mute') {
      if (state.muted===muted) setState({...state,error:null,retry:null})
    } else if (state.muted!==muted) void change('mute')
  },[state,muted])
  useEffect(()=>{
    notifyBell(!!state.ready)
    return ()=>notifyBell(false)
  },[state.ready])

  const {enabled,busy,error,retry}=state
  const label=enabled==null ? 'Retry' : enabled ? 'Turn off' : 'Enable'
  const action=enabled==null ? 'restore' : enabled ? 'disable' : 'enable'
  return <div className="dr-ride-alerts">
    <div>
      <strong><BellRing size={17} aria-hidden/>Background ride alerts</strong>
      <p role="status">{error || issue || <>
        {offline ? 'Alerts pause while you’re offline. ' : paused ? 'Ride alerts are paused. ' : 'Get requests even when Roam is closed. '}
        {muted ? 'Ride sounds are muted.' : 'Your device may silence or delay alerts.'}
      </>}</p>
      {retry && enabled && !issue && <button type="button" className="text-link" disabled={busy}
        onClick={()=>void change(retry)}>Retry {retry==='mute'?'sound setting':'notifications'}</button>}
    </div>
    {(!issue || enabled) && <button type="button" className="dr-alert-action" disabled={busy}
      aria-label={label+' background ride alerts'} data-enabled={!!enabled}
      onClick={()=>void change(action)}>{busy ? 'Wait…' : label}</button>}
  </div>
}
