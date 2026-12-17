import {useEffect, useState, useSyncExternalStore} from 'react'
import {dispatch} from './dispatch.js'
import {catalogRevision, installCatalog, subscribeCatalog} from './rides.js'

const revision=()=>catalogRevision
let loading

function refresh() {
  // Share an in-flight read across role changes and sign-in remounts.
  return loading ??= dispatch({action:'catalog'})
    .finally(()=>{loading=undefined})
}

export function useCatalog(mode) {
  const current=useSyncExternalStore(subscribeCatalog,revision)
  const [status,setStatus]=useState('loading')
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    // Don't silently change the quote under the rider's confirm button.
    // Dispatch returns the new terms for explicit review if saving would
    // use a more recent catalog than the one the rider saw.
    if (mode==='review') return
    let stopped=false
    const load=()=>{
      refresh().then(({catalog})=>{
        if (stopped) return
        installCatalog(catalog)
        setStatus('ready')
      }).catch(()=>{
        if (!stopped) setStatus(previous=>previous==='ready'?'ready':'retry')
      })
    }
    const visible=()=>{if(!document.hidden) load()}
    load()
    const timer=setInterval(visible,60000)
    document.addEventListener('visibilitychange',visible)
    window.addEventListener('online',load)
    return ()=>{
      stopped=true
      clearInterval(timer)
      document.removeEventListener('visibilitychange',visible)
      window.removeEventListener('online',load)
    }
  },[attempt,mode])
  return {revision:current,status,retry:()=>{setStatus('loading');retry(n=>n+1)}}
}
