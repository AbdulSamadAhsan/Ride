import {tr} from './language.mjs'
import {useState,useSyncExternalStore} from 'react'
import {RefreshCw, Siren} from 'lucide-react'
import {Car, Help, HelpButton, Logo, Modal} from './Shared.jsx'
import {Explore, Safety} from './Explore.jsx'
import {Emergency} from './Emergency.jsx'
import {vehicles} from './rides.js'
import './service-notice.css'

// Connectivity is advisory. Never treat a browser event as confirmation
// that an action succeeded, and never replay writes on reconnect.
function watchConnection(notify) {
  window.addEventListener('online',notify)
  window.addEventListener('offline',notify)
  return ()=>{
    window.removeEventListener('online',notify)
    window.removeEventListener('offline',notify)
  }
}
export function ConnectionNotice() {
  const offline=useSyncExternalStore(watchConnection,()=>navigator.onLine===false,()=>false)
  return offline ? <div role="status" className="service-banner" dir="auto">
    {tr('You’re offline. Trip status and balances may be out of date. Reconnect before making changes.')}
  </div> : null
}

// Only public information can be displayed before remembered sessions are
// verified. Do not mount profiles, addresses, history or a booking form here.
export function ServiceNotice({server,retry,checking}) {
  const [panel,open]=useState()
  const close=()=>open(undefined)
  const help=()=>open('help')
  const vehicle=typeof panel==='number' ? vehicles[panel] : undefined
  return <main className="service-notice">
    <header className="wrap service-head"><Logo/><HelpButton onClick={help}/></header>
    <section className="service-hero">
      <div className="wrap">
        <div className="service-message">
          <h1>{tr(server?'Roam is temporarily unavailable':'Unable to reconnect')}</h1>
          <p role="status">{tr(server ? 'We can’t reach the service that handles accounts, bookings and wallets. Your saved sign-in is still on this device.' :
            'Check your connection and allow site storage. We’ll try to reconnect automatically.')}</p>
          <p>{tr('You can browse ride types and use Help while you wait.')}</p>
          <button className="primary" disabled={checking} onClick={retry}>
            <RefreshCw size={18} className={checking?'spin':''}/>{tr(checking?'Reconnecting…':'Try again')}
          </button>
          <button className="trip-sos" onClick={()=>open('sos')}><Siren size={18}/>{tr('Emergency SOS')}</button>
        </div>
      </div>
    </section>
    <Explore airport={false} choose={open} help={help} safety={()=>open('safety')} browsing/>
    {vehicle && <Modal title={vehicle.title} close={close}>
      <div className="car-scene" style={{backgroundColor:vehicle.color}}><Car index={vehicle.id}/></div>
      <h3>Up to {vehicle.seats} {vehicle.seats===1?'rider':'riders'}</h3>
      <p>{vehicle.story}</p>
      <p className="note">{tr('Check live availability and pricing when service resumes.')}</p>
    </Modal>}
    {panel==='help' && <Modal title="Help & privacy" close={close}><Help role={['#driver','#bus-driver'].includes(location.hash)?'driver':'rider'}/></Modal>}
    {panel==='safety' && <Modal title="Ride safety" close={close}>
      <button className="trip-sos" onClick={()=>open('sos')}><Siren size={18}/>{tr('Emergency SOS')}</button>
      <Safety/>
    </Modal>}
    {panel==='sos' && <Emergency close={close}/>}
  </main>
}
