import {useEffect,useRef} from 'react'
import {dispatch,newToken} from './dispatch.js'

// Each visible stint gets an independent ID, never shared with other tabs.
// A delayed sign-off cannot remove the next vehicle or browser's check-in.
export function useDriverOnline(session,available) {
  const current=useRef()
  const key=session?.key,token=session?.token
  const plate=session?.driver.plate,vehicle=session?.driver.vehicle
  useEffect(()=>{
    if (!key || !available) return
    function leave() {
      const last=current.current
      current.current=undefined
      if (last?.sent) last.close()
    }
    function enter() {
      if (document.hidden || !navigator.onLine) return leave()
      if (current.current) return
      const onlineInstance=newToken().slice(0,32)
      const close=()=>void dispatch({action:'driverOffline',token,key,onlineInstance}).catch(()=>{})
      current.current={fields:{onlineInstance,expectedPlate:plate},close}
    }
    enter()
    document.addEventListener('visibilitychange',enter)
    window.addEventListener('online',enter)
    window.addEventListener('pageshow',enter)
    window.addEventListener('offline',leave)
    window.addEventListener('pagehide',leave)
    return ()=>{
      document.removeEventListener('visibilitychange',enter)
      window.removeEventListener('online',enter)
      window.removeEventListener('pageshow',enter)
      window.removeEventListener('offline',leave)
      window.removeEventListener('pagehide',leave)
      leave()
    }
  },[available,key,token,plate,vehicle])
  return current
}
