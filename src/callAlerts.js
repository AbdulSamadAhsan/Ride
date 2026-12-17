import { useEffect, useRef, useState } from 'react'
import { dispatch, newToken, readToken } from './dispatch.js'

const deviceKey = 'roam.call-device.1'
const blocked = 'Allow notifications for Roam in your browser or device settings, then try again.'
const unavailable = 'This browser can’t receive call alerts. Keep Roam open for calls.'

export function readCallDevice() {
  try {
    const value = localStorage.getItem(deviceKey) || ''
    return /^[a-f0-9]{64}$/.test(value) ? value : ''
  } catch { return '' }
}

export async function dismissCallAlert(notice) {
  try {
    const registration = await navigator.serviceWorker?.getRegistration()
    registration?.active?.postMessage({type:'roam-call-dismiss',notice})
  } catch { /* The worker also times out unanswered calls. */ }
}

function unsupported() {
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1)) {
    if (!window.matchMedia('(display-mode: standalone)').matches && !(navigator).standalone) {
      return 'On iOS 16.4 or later, use Share → Add to Home Screen, then open Roam from its icon and enable call alerts.'
    }
  }
  if (!window.isSecureContext || !('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) return unavailable
  return ''
}

function workers() {
  try { return navigator.serviceWorker } catch { return undefined }
}

async function subscribe() {
  const {publicKey} = await dispatch({action:'pushKey'})
  if (!publicKey) throw new Error('unconfigured')
  const key = Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))
  await navigator.serviceWorker.register('/call-worker.js')
  const {pushManager} = await navigator.serviceWorker.ready
  const existing = await pushManager.getSubscription()
  if (existing) {
    const previous = existing.options?.applicationServerKey
    if (!previous || (previous.byteLength===key.length && new Uint8Array(previous).every((b,i)=>b===key[i]))) return existing
    await existing.unsubscribe() // Key rotation requires a new browser subscription.
  }
  return pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key})
}

export function useCallAlerts(role,id,auth) {
  const pref = 'roam.call-alerts.1.'+role
  const [state,setState] = useState({enabled:false})
  const revision = useRef(0)

  async function change(enable,automatic=false) {
    if (!id || (role==='driver' && !auth)) return
    const version = ++revision.current
    const set = (value)=>{if (version===revision.current) setState(value)}
    set({enabled:!enable,busy:true})
    try {
      let device = readCallDevice()
      let subscription = null
      if (enable) {
        const reason = unsupported()
        if (reason) return set({enabled:false,message:reason})
        // Only a deliberate tap may display the browser permission dialog.
        let permission = Notification.permission
        if (permission==='default' && !automatic) permission = await Notification.requestPermission()
        if (permission!=='granted') {
          return set({enabled:false,message:permission==='denied' ? blocked : 'Allow notifications to receive calls when Roam is closed.'})
        }
        subscription = (await subscribe()).toJSON()
        if (revision.current!==version) return
        device = readCallDevice() || newToken()
        localStorage.setItem(deviceKey,device)
      }
      const credentials = role==='driver' && auth ? {action:'alertsDriver',...auth}
        : {action:'alertsRider',token:readToken()}
      if (device) await dispatch({...credentials,id,device,subscription})
      // Both roles may use the same browser endpoint. Only remove this role's
      // ride registration, leaving the other role's permission intact.
      if (enable) localStorage.setItem(pref,'enabled')
      else localStorage.removeItem(pref)
      set({enabled:enable})
    } catch {
      set({enabled:!enable,message:enable && 'Notification' in window && Notification.permission==='denied' ? blocked :
        enable ? 'Couldn’t enable alerts. Keep Roam open for calls or try again.' : 'Couldn’t turn off alerts. Please try again.'})
    }
  }

  useEffect(()=>{
    setState({enabled:false})
    if (!id) return
    function restore() {
      try {
        if (localStorage.getItem(pref)==='enabled') void change(true,true)
        else setState({enabled:false})
      } catch { /* Storage unavailable. In-app calls still work. */ }
    }
    restore()
    const storage = (event)=>{if (event.key===pref) restore()}
    const wake = (event)=>{
      const call = event.data
      if (call?.role!==role || call.rideId!==id || !/^[a-f0-9]{32}$/.test(call.notice)
        || call.expiresAt<=Date.now() || !['roam-call','roam-call-open'].includes(call.type)) return
      if (call.type==='roam-call-open') event.ports[0]?.postMessage(true)
      window.dispatchEvent(new Event('roam-call-wake'))
    }
    const worker = workers()
    window.addEventListener('storage',storage)
    worker?.addEventListener('message',wake)
    return ()=>{
      revision.current++
      window.removeEventListener('storage',storage)
      worker?.removeEventListener('message',wake)
    }
  },[role,id,auth?.token,auth?.key])
  return {...state,toggle:()=>void change(!state.enabled)}
}
