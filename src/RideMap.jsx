import { useEffect, useRef, useState } from 'react'
import {markerGroups} from './nearby.mjs'
import {tr} from './language.mjs'
import {vehicleFor} from './rides.js'
import { BusFront, CarFront, Minus, Motorbike, Plus, Scan } from 'lucide-react'
import './ride-map.css'

const clamp = (n, min, max) => Math.max(min, Math.min(n, max))

// Web Mercator world coordinates, wrapped around the pickup for date-line trips.
function project([lon, lat], origin) {
  const phi = clamp(lat, -85.05112878, 85.05112878) * Math.PI / 180
  return [(lon + 180) / 360 + Math.round((origin - lon) / 360),
    (1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2]
}

async function getRoad(key) {
  const query = '?overview=full&geometries=geojson&skip_waypoints=true'
  const response = await fetch('https://router.project-osrm.org/route/v1/driving/' + key + query,
    { signal: AbortSignal.timeout(6500), referrerPolicy: 'origin' })
  if (!response.ok) return null
  const { routes } = await response.json()
  const road = routes?.[0]?.geometry?.coordinates
  if (!Array.isArray(road) || road.length < 2 ||
    !road.every(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))) return null
  return road
}

// Reuse a recent request while changing screens. Do not persist routes on disk.
let recent
function requestRoad(key) {
  if (recent?.key === key && Date.now() - recent.at < 60000) return recent.road
  const at = Math.max(Date.now(), (recent?.at ?? 0) + 1050)
  const road = new Promise(resolve => setTimeout(resolve, at - Date.now()))
    .then(() => getRoad(key)).catch(() => null)
  recent = { key, at, road }
  return road
}

export function BusMap({position,pickup}) {
  const stop = Number.isFinite(pickup?.lat) && Number.isFinite(pickup?.lon) ? pickup : undefined
  return <div className="bus-map"><RideMap bus plan={{pickup:stop}} driverPosition={position}/></div>
}

export function RideMap({ plan, searching, position, driverPosition, onRoad, bus=false, nearby, nearbyOnly=false }) {
  // Live vehicle coordinates remain local to the map. A bus has no road
  // request, and a stop without a pin must never appear at the driver's GPS.
  const { pickup = driverPosition, stops = [], dropoff } = plan
  const singlePoint = bus || nearbyOnly || !dropoff
  // A metered ride may have a recorded endpoint but no planned route.
  const showRoute = !singlePoint && !plan.pickupOnly
  const fitNearby = nearbyOnly || (plan.pickupOnly && singlePoint && nearby && !position && !driverPosition)
  const locations = singlePoint ? [pickup] : [pickup, ...stops, dropoff]
  const key = locations.map(p => p.lon.toFixed(4) + ',' + p.lat.toFixed(4)).join(';')
  const via = stops.map((stop,i) => ' via stop ' + (i+1) + ' ' + stop.name).join('')
  const roundTrip = !singlePoint && pickup.lat === dropoff.lat && pickup.lon === dropoff.lon
  const map = useRef(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [route, setRoute] = useState()
  const [tilesFailed, setTilesFailed] = useState(false)
  const [camera, setCamera] = useState()
  const drag = useRef(null)
  const road = showRoute && route?.key === key ? route.road : undefined
  useEffect(()=>{onRoad?.(road)},[road,onRoad])

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) setSize({ width, height })
    })
    observer.observe(map.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!showRoute) return
    let active = true
    setCamera(undefined)
    setTilesFailed(false)
    requestRoad(key).then(road => {
      if (active) setRoute({ key, road })
    })
    return () => { active = false }
  }, [key,showRoute])

  // Retry a failed basemap when the next live bus update arrives.
  const busUpdate = bus && driverPosition.at
  useEffect(() => { if (busUpdate) setTilesFailed(false) }, [busUpdate])

  const nearbyUpdate = nearbyOnly && nearby
  useEffect(()=>{ if(nearbyUpdate)setTilesFailed(false) },[nearbyUpdate])
  const { width, height } = size
  const compact = height < 300 || width < 420
  const world = (p) => project(p, pickup.lon)
  const waypoints = locations.map(p => world([p.lon, p.lat]))
  const start = waypoints[0]
  const end = waypoints[waypoints.length - 1]
  const path = road?.map(world) ?? waypoints
  // The rider is a marker only. Never include the device location as a
  // waypoint in a route request or assume the rider is on the planned road.
  const rider = position && world([position.lon,position.lat])
  const driver = driverPosition && world([driverPosition.lon,driverPosition.lat])
  let left = start[0], right = start[0], top = start[1], bottom = start[1]
  // A snapped road can be shorter than the route between the selected pins.
  for (const [x, y] of [...path, ...waypoints, ...(rider ? [rider] : []), ...(driver ? [driver] : [])]) {
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  // Only the pickup view follows the nearby fleet. Keep route framing
  // stable on checkout and never send available drivers to the road API.
  if(fitNearby) {
    const margin=0.007 / (360*Math.cos(pickup.lat*Math.PI/180))
    let across=margin,down=margin
    for(const point of nearby??[]) {
      const [px,py]=world([point.lon,point.lat])
      across=Math.max(across,Math.abs(px-start[0]))
      down=Math.max(down,Math.abs(py-start[1]))
    }
    left=start[0]-across
    right=start[0]+across
    top=start[1]-down
    bottom=start[1]+down
  }
  // Leave room for the nearby-drivers control above the route on phones.
  const topInset=nearby && !nearbyOnly && compact ? 20 : 0
  const fit = Math.min(Math.max(40, width - (compact ? 104 : 154)) / (right - left),
    Math.max(40, height - topInset - (bus ? 126 : compact ? 98 : 140)) / (bottom - top))
  const autoZoom = clamp(Math.log2(fit / 256), 2, fitNearby ? 15 : 17)
  const { zoom, x, y } = camera ?? { zoom: autoZoom, x: (left + right) / 2, y: (top + bottom) / 2 }
  const scale = 256 * 2 ** zoom
  const originX = x * scale - width / 2 + (compact ? 14 : 10)
  const originY = y * scale - (height + topInset) / 2 + 3
  const pixel = ([px, py]) => [Math.round(px * scale - originX), Math.round(py * scale - originY)]
  const [from, to] = [pixel(start), pixel(end)]
  const riderPixel = rider && pixel(rider)
  const driverPixel = driver && pixel(driver)
  const stopPixels = waypoints.slice(1, -1).map(pixel)
  const groups=markerGroups(nearby??[],point=>pixel(world([point.lon,point.lat])),[from,to,...stopPixels])
  const points = path.map(pixel).filter(([a, b], i, arr) =>
    !i || a !== arr[i - 1][0] || b !== arr[i - 1][1]).join(' ')

  // Request only the visible tiles, retaining the browser's normal HTTP cache.
  const z = Math.round(zoom)
  const tilesPerSide = 2 ** z
  const tileSize = scale / tilesPerSide
  const tiles = []
  if (width && height && !tilesFailed) {
    for (let i = Math.floor(originX / tileSize); i * tileSize < originX + width; i++) {
      for (let j = Math.max(0, Math.floor(originY / tileSize)); j * tileSize < originY + height && j < tilesPerSide; j++) {
        const id = [z, (i % tilesPerSide + tilesPerSide) % tilesPerSide, j].join('/')
        const tx = Math.round(i * tileSize - originX)
        const ty = Math.round(j * tileSize - originY)
        tiles.push(<img key={id} alt="" draggable={false} referrerPolicy="origin"
          src={'https://tile.openstreetmap.org/' + id + '.png'}
          style={{ left: tx, top: ty, width: Math.round((i + 1) * tileSize - originX) - tx, height: Math.round((j + 1) * tileSize - originY) - ty }}
          onError={() => setTilesFailed(true)} />)
      }
    }
  }

  function changeZoom(delta) {
    setCamera({ zoom: clamp(zoom + delta, 2, 19), x, y })
  }
  function pin([px, py], first) {
    const label = singlePoint ? tr('Pickup') : roundTrip ? 'Pickup & drop-off' : first ? 'Pickup' : 'Drop-off'
    const align = px > width / 2 - 20 ? 'left' : 'right'
    const labelWidth = roundTrip ? 175 : 112
    const crowded = stopPixels.some(([sx, sy]) => Math.abs(py-sy) < 36 &&
      Math.abs(px-sx) < labelWidth && (align === 'left' ? sx < px : sx > px))
    return <span className={'rm-pin ' + (!singlePoint && roundTrip ? 'rm-from rm-to' : first ? 'rm-from' : 'rm-to')} style={{ left: px, top: py }} title={label}>
      {bus && <b className={py < driverPixel[1] ? 'above' : 'below'}>Pickup</b>}
      {first && searching && <i className="rm-search"/>}
      {(!singlePoint || plan.pickupOnly) && !compact && !crowded && <b className={align}>{label}</b>}
    </span>
  }
  // A trip may visit a location more than once. Keep all visit numbers
  // visible at that point, even if the trip also starts or ends there.
  const markers = new Map()
  stopPixels.forEach((point,index)=>{
    const key = point.join(',')
    const marker = markers.get(key)
    if (marker) marker.visits.push(index+1)
    else markers.set(key,{point,visits:[index+1]})
  })
  const status = [
    tilesFailed && (bus ? 'Bus GPS · ' + driverPosition.lat + ', ' + driverPosition.lon : 'Map unavailable'),
    showRoute && (road === undefined ? 'Loading route…' : !road && 'Direct line only'),
  ].filter(Boolean).join(' · ')

  const vehicleLabel = bus ? 'Bus location' : 'Driver location'
  const Vehicle = bus ? BusFront : CarFront
  const busLabel = bus && 'Live bus location at ' + driverPosition.lat + ', ' + driverPosition.lon +
    (plan.pickup ? '. Pickup at ' + pickup.name : '')
  const riderLabel = position ? '. Rider location at latitude ' + position.lat.toFixed(5) +
    ', longitude ' + position.lon.toFixed(5) : ''
  const tripLabel = singlePoint ? 'Pickup map at '+pickup.name : 'Trip map from '+pickup.name+via+' to '+dropoff.name
  const fitLabel = nearbyOnly ? tr('Fit drivers') : singlePoint && !bus ? 'Fit pickup' : 'Fit route'
  return <div className={'rm-map' + (compact ? ' rm-compact' : '')} ref={map} role="region"
    aria-label={nearbyOnly ? tr('Nearby drivers')+' · '+pickup.name : busLabel || tripLabel + riderLabel + (driver ? '. Driver location shown' : '')}>
    {width > 0 && <>
      <div className="rm-move" aria-hidden="true" style={{touchAction: camera ? 'none' : 'pan-y'}}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = [e.clientX, e.clientY]
        }}
        onPointerMove={e => {
          if (!drag.current || !e.isPrimary) return
          e.currentTarget.style.transform = 'translate(' + (e.clientX - drag.current[0]) + 'px,' + (e.clientY - drag.current[1]) + 'px)'
        }}
        onPointerUp={e => {
          if (!drag.current || !e.isPrimary) return
          const dx = (e.clientX - drag.current[0]) / scale
          const dy = (e.clientY - drag.current[1]) / scale
          if (dx || dy) setCamera({ zoom, x: x - dx, y: clamp(y - dy, 0, 1) })
          drag.current = null
          e.currentTarget.style.transform = ''
        }}
        onPointerCancel={e => {drag.current = null; e.currentTarget.style.transform = ''}}>
        <div className="rm-tiles">{tiles}</div>
        {showRoute && <svg width="100%" height="100%" fill="none" strokeLinejoin="round" strokeLinecap="round">
          {road ? <>
            <path d={'M' + from + 'L' + pixel(path[0]) + 'M' + to + 'L' + pixel(path[path.length-1])}
              stroke="#292929" strokeWidth="3" strokeDasharray="2 5"/>
            <polyline points={points} stroke="white" strokeWidth="10" opacity=".85"/>
            <polyline points={points} stroke="#171a1c" strokeWidth="7.5"/>
            <polyline points={points} stroke="#ffc328" strokeWidth="3.5"/>
          </> : <polyline points={points} stroke="#25282a" strokeDasharray="5 7" strokeWidth="3.5"/>}
        </svg>}
        {groups.map(({x,y,count,vehicle})=>{
          const category=vehicleFor(vehicle)
          const Icon=count===1 && category.template===4 ? Motorbike : CarFront
          const title=count===1 ? category.title : count+' '+tr('Nearby drivers')
          return <span key={x+','+y} className="rm-available" style={{left:x,top:y}} title={title}>
            <Icon size={18} strokeWidth={2.3} aria-hidden/>{count>1&&<b>{count}</b>}
          </span>
        })}
        {plan.pickup && pin(from, true)}
        {!singlePoint && !roundTrip && pin(to, false)}
        {[...markers].map(([key,{point:[px,py],visits}])=>{
          const diameter = compact ? 24 : 30
          const near = [from,to].find(([x,y])=>Math.hypot(px-x,py-y) < diameter)
          const top = near ? near[1]+(py > near[1] ? diameter : -diameter) : py
          const label = visits.map(n=>'Stop '+n+' · '+stops[n-1].name).join(', ')
          return <span key={key} className="rm-pin rm-stop"
            style={{ left:px, top }} title={label}>{visits.join('·')}</span>
        })}
        {riderPixel && <span className="rm-rider" title="Rider location"
          style={{left:riderPixel[0],top:riderPixel[1]}}/>}
        {driverPixel && <span className="rm-driver" role="img" aria-label={vehicleLabel} title={vehicleLabel}
          style={{left:driverPixel[0],top:driverPixel[1]}}><Vehicle size={18} aria-hidden/></span>}
      </div>
      {status && <span role="status" className="rm-status">{status}</span>}
      <div className="rm-controls">
        <button type="button" aria-label="Zoom in" disabled={zoom >= 19} onClick={() => changeZoom(1)}><Plus size={19}/></button>
        <button type="button" aria-label="Zoom out" disabled={zoom <= 2} onClick={() => changeZoom(-1)}><Minus size={19}/></button>
        <button type="button" aria-label={fitLabel} title={fitLabel} onClick={() => setCamera(undefined)}><Scan size={17}/></button>
      </div>
      <div className="rm-credits">
        <a target="_blank" rel="noopener" href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
        {road && <> · <a target="_blank" rel="noopener" href="https://project-osrm.org/">OSRM</a></>}
      </div>
    </>}
  </div>
}
