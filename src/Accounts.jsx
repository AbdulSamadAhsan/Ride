import {tr} from './language.mjs'
import { CarFront, Pencil, UserRound } from 'lucide-react'
import { Avatar } from './Avatar.jsx'

export function RoleSwitch({driver, count, onTrip, riding}) {
  return <div className="role-switch" role="group" aria-label="Switch account">
    <a href="#ride" aria-label={tr('Rider')} aria-current={!driver ? 'page' : undefined}
      title={riding ? 'View your ride' : 'Rider'}>
      <UserRound size={17}/>{tr('Rider')}
      {driver && riding && <i/>}
    </a>
    <a href="#driver" aria-label={tr('Driver')} aria-current={driver ? 'page' : undefined}
      title={onTrip ? 'View your assignment' : count ? count + ' open requests' : 'Driver'}>
      <CarFront size={18}/>{tr('Driver')}
      {!driver && (onTrip ? <i/> : count > 0 && <b>{count > 9 ? '9+' : count}</b>)}
    </a>
    <span className="role-status" role="status">{count ? count + ' ride requests available' : ''}</span>
  </div>
}

export function RiderProfile({value, edit}) {
  return <button type="button" onClick={edit} className="rider-profile" aria-haspopup="dialog">
    <Avatar name={value.name} photo={value.photo} size={32}/>
    <span>Riding as <strong>{value.name || 'Guest'}</strong></span><Pencil size={15}/>
  </button>
}
