import {tr} from './language.mjs'
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowDownUp, ArrowUp, BriefcaseBusiness, ChevronRight, Gauge, House, LoaderCircle, MapPin, Navigation, Plane, Trash2, X } from 'lucide-react'
import { searchLocal, searchRemote } from './places.js'
import { slots } from './saved-addresses.js'
import { isAirport } from '../shared/airport.mjs'
import { isPakistanPoint } from '../shared/region.mjs'

export const fieldFor = (place) => ({ text: place.name, place })

export function LocationInput({ idPrefix='', pickup, near, stop, field, input, onChange, onSelect, onSwap, swapLabel, onGeo, locating, addresses, editingAddress, optionalDestination, pickupOnlyAction }) {
  const [open, setOpen] = useState(false)
  const [matches, setMatches] = useState([])
  const [active, setActive] = useState(-1)
  const [status, setStatus] = useState('ready')
  const container = useRef(null)
  const meterChoice = useRef(null)
  const showMeterChoice = open && !!pickupOnlyAction
  const fieldId = editingAddress ? 'saved-address' : pickup ? 'pickup' : stop ? 'stop-' + stop.number : 'dropoff'
  const id=idPrefix+fieldId
  const query = field.place ? '' : field.text.trim()
  const saved = slots.flatMap(slot=>{
    const place=addresses?.[slot]
    return place && isPakistanPoint(place) && slot.toLowerCase().startsWith(query.toLowerCase()) ? [{place,slot}] : []
  })
  const alias = saved.some(({slot})=>slot.toLowerCase()===query.toLowerCase())
  const local = searchLocal(query, near)
  const suggestions = [...local, ...matches.filter(p => !local.some(place =>
    place.name.toLowerCase() === p.name.toLowerCase() && Math.abs(p.lat - place.lat) < .02))]
  const results = [...saved.map(entry=>entry.place), ...suggestions.filter(p=>!saved.some(({place})=>
    place.lat===p.lat && place.lon===p.lon && place.name===p.name))].slice(0,8)

  useEffect(()=>{
    // Selecting a pickup focuses the field near the bottom of small screens.
    if(showMeterChoice)meterChoice.current?.scrollIntoView({block:'nearest',behavior:'instant'})
  },[showMeterChoice])

  useEffect(() => {
    if (!open) return
    const hideOutside = (event) => {
      if (!container.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', hideOutside)
    return () => document.removeEventListener('pointerdown', hideOutside)
  }, [open])

  useEffect(() => {
    setActive(-1)
    setMatches([])
    if (!open || query.length < 3 || alias) {
      setStatus('ready')
      return
    }
    setStatus('loading')
    const controller = new AbortController()
    const delay = window.setTimeout(async () => {
      try {
        const places = await searchRemote(query, controller.signal)
        if (!controller.signal.aborted) {
          setMatches(places)
          setStatus('ready')
        }
      } catch {
        if (!controller.signal.aborted) setStatus('offline')
      }
    }, 550)
    const timeout = window.setTimeout(() => {
      controller.abort()
      setStatus(current => current === 'loading' ? 'offline' : current)
    }, 7500)
    return () => {
      clearTimeout(timeout)
      clearTimeout(delay)
      controller.abort()
    }
  }, [open, query, alias, addresses])

  const select = (p) => {
    setOpen(false)
    onSelect(p)
    input.current?.blur()
  }

  function keys(e) {
    if (e.key === 'Escape') {
      setOpen(false)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      if (!results.length) return
      const next = e.key === 'ArrowDown' ? (active + 1) % results.length : active <= 0 ? results.length - 1 : active - 1
      setActive(next)
      document.getElementById(id + next)?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter' && open && results.length && (active >= 0 || query)) {
      e.preventDefault()
      select(results[active] ?? results[0])
    }
  }

  const placeholder = editingAddress ? 'Search for an address' : pickup ? 'Enter pickup location' : stop ? 'Enter stop ' + stop.number : optionalDestination ? 'Destination (optional)' : 'Enter destination'
  return (
    <div className={'place-field ' + (stop ? 'stop' : fieldId)} ref={container} onBlur={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
    }}>
      <div className="place-control">
        {editingAddress ? <MapPin aria-hidden size={18}/> : <span className="point" aria-hidden="true">{stop?.number}</span>}
        <input role="combobox" maxLength={180} autoComplete="off" autoCorrect="off" spellCheck="false"
          aria-label={editingAddress ? editingAddress + ' address' : pickup ? tr('Pickup location') : stop ? 'Stop ' + stop.number : tr('Destination')}
          aria-description={optionalDestination ? tr('Leave blank for a metered ride.') : undefined}
          aria-expanded={open} aria-controls={id + '-results'} aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? id + active : undefined}
          ref={input} placeholder={tr(placeholder)} value={locating ? 'Finding your location…' : field.text}
          onFocus={e => {
            if (field.place) e.target.select()
            setOpen(true)
          }}
          onClick={() => setOpen(true)}
          onChange={e => {
            onChange({ text: e.target.value })
            setOpen(true)
          }}
          onKeyDown={keys} />
        {stop && <div className="stop-actions">
          {!(field.text && open) && <>
            {stop.up && <button type="button" className="field-icon" aria-label={'Move stop ' + stop.number + ' up'} title="Move up"
              onClick={()=>{setOpen(false);stop.up?.()}}><ArrowUp size={18}/></button>}
            {stop.down && <button type="button" className="field-icon" aria-label={'Move stop ' + stop.number + ' down'} title="Move down"
              onClick={()=>{setOpen(false);stop.down?.()}}><ArrowDown size={18}/></button>}
          </>}
          <button type="button" className="field-icon" aria-label={'Remove stop ' + stop.number} title="Remove stop"
            onClick={stop.remove}><Trash2 size={17}/></button>
        </div>}
        {field.text && open &&
          <button type="button" className="field-icon" aria-label={'Clear ' + (stop ? 'stop ' + stop.number : fieldId)}
            onMouseDown={e => e.preventDefault()} onClick={() => {
              onChange({ text: '' })
              input.current?.focus()
            }}><X size={19} /></button>}
        {pickup && !editingAddress && !(field.text && open) &&
            <button type="button" className="field-icon" title="Use my current location"
              aria-label={tr('Use my current location')} onClick={() => {setOpen(false); onGeo?.()}}>
              {locating ? <LoaderCircle className="spin" size={20}/> : <Navigation size={20} strokeWidth={1.95}/>}
            </button>}
        {onSwap &&
            <button type="button" className="field-icon" title={swapLabel}
              aria-label={swapLabel} onClick={() => {setOpen(false); onSwap?.()}}>
              <ArrowDownUp size={20} />
            </button>}
      </div>
      {open && <div className="suggestions pop-in" onMouseDown={e => e.preventDefault()}>
        {pickupOnlyAction && <button type="button" ref={meterChoice} className="pickup-only-choice" onClick={()=>{
          setOpen(false)
          pickupOnlyAction()
        }}>
          <Gauge size={21} aria-hidden/>
          <span><b>{tr('Continue without a destination')}</b>{tr('Pay by distance and time.')}</span>
          <ChevronRight size={17} aria-hidden/>
        </button>}
        {!query && <span className="suggestions-heading">{saved.length ? 'Saved and popular places' : 'Popular places in Pakistan'}</span>}
        <div role="listbox" id={id + '-results'} aria-label="Places">
          {results.map((p, i) => (
            <button type="button" role="option" tabIndex={-1} aria-selected={i === active}
              id={id + i} key={p.name + p.lon + p.lat + i}
              onClick={() => select(p)}>
              {i<saved.length ? <>
                <span className="pin saved-pin">{saved[i].slot==='Home' ? <House size={17}/> : <BriefcaseBusiness size={17}/>}</span>
                <span><strong>{saved[i].slot}</strong><small>{[p.name,p.address].filter(Boolean).join(', ')}</small></span>
              </> : <>
                <span className="pin">{isAirport(p) ? <Plane size={17}/> : <MapPin size={17}/>}</span>
                <span><strong>{p.name}</strong><small>{p.address}</small></span>
              </>}
            </button>
          ))}
        </div>
        <div role="status">
          {status === 'loading' && !results.length ? <p><LoaderCircle className="spin" size={16}/> Searching places…</p>
          : status === 'offline' && !results.length ? <p>Address search is offline. Try a landmark or airport in Pakistan.</p>
          : !results.length ? <p>{query.length < 3 ? 'Enter at least 3 characters to search more places.' : 'No places found in Pakistan. Try adding a street or city.'}</p>
          : null}
        </div>
      </div>}
    </div>
  )
}
