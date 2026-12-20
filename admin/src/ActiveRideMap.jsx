import {useEffect,useRef,useState} from 'react'
import {CarFront,LocateFixed,Minus,Plus,Scan,X} from 'lucide-react'
import {ref} from './model.js'
import './active-ride-map.css'

const clamp=(value,min,max)=>Math.min(max,Math.max(min,value))
const valid=p=>Number.isFinite(p?.lat)&&Math.abs(p.lat)<85&&Number.isFinite(p.lon)&&Math.abs(p.lon)<=180
const fresh=(ride,now)=>ride.status!=='searching'&&valid(ride.position)&&Number.isSafeInteger(ride.position.at)
  &&ride.position.at<=now&&now-ride.position.at<60000 ? ride.position : undefined
const tripLabel=ride=>ride.pickup.name+(ride.pickupOnly?' · Metered ride':' → '+ride.dropoff.name)

// Project locally. Only ordinary map tile requests leave the admin page.
// Dashed segments connect the itinerary and never imply a measured GPS path.
export function world({lon,lat}) {
  return {x:(lon+180)/360,y:(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2}
}
function fit(points,width,height) {
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y)
  const west=Math.min(...xs),east=Math.max(...xs),north=Math.min(...ys),south=Math.max(...ys)
  const scale=Math.min(Math.max(70,width-146)/(east-west),Math.max(60,height-116)/(south-north))
  return {x:(west+east)/2,y:(north+south)/2,zoom:clamp(Math.log2(scale/256),3,14)}
}

// Each failed tile contributes one warning until it loads or leaves the map.
// Retrying one image must not clear the warning for its neighbours.
export function watchFailedTile(update,retry,events=window) {
  update(n=>n+1)
  events.addEventListener('online',retry)
  return ()=>{
    events.removeEventListener('online',retry)
    update(n=>n-1)
  }
}

function MapTile({path,style,update}) {
  const [failed,fail]=useState(false)
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(failed)return watchFailedTile(update,()=>retry(n=>n+1))
  },[failed,update])
  return <img key={attempt} draggable={false} alt="" referrerPolicy="origin" hidden={failed}
    src={'https://tile.openstreetmap.org/'+path+'.png'} style={style}
    onLoad={()=>fail(false)} onError={()=>fail(true)}/>
}

export function MapTiles({left,top,width,height,zoom,scale}) {
  const [missing,update]=useState(0)
  const z=Math.round(zoom),tiles=[],count=2**z,size=scale/count
  for(let x=Math.max(0,Math.floor(left/size));x*size<left+width && x<count;x++) {
    for(let y=Math.max(0,Math.floor(top/size));y*size<top+height && y<count;y++) {
      const path=[z,x,y].join('/')
      tiles.push(<MapTile key={path} path={path} update={update}
        style={{left:Math.round(x*size-left),top:Math.round(y*size-top),width:Math.ceil(size),height:Math.ceil(size)}}/>)
    }
  }
  return <>{tiles}{missing>0&&<span className="arm-unavailable" role="status">Map tiles unavailable</span>}</>
}

// Keep all rides at overlapping pickups reachable without offsetting their
// coordinates. A group opens a short chooser, even at maximum zoom.
function groups(items,pixel) {
  const pins=[]
  for(const item of items) {
    const {left,top}=pixel(item.point)
    const group=pins.find(p=>Math.hypot(p.left-left,p.top-top)<42)
    if(group) group.items.push(item)
    else pins.push({left,top,items:[item]})
  }
  return pins
}
export function OverviewPins({items,pixel,onSelect,width,height,bus=false}) {
  const [open,setOpen]=useState('')
  const pins=groups(items,pixel).filter(p=>p.left>0&&p.left<width&&p.top>0&&p.top<height)
  const focused=pins.find(p=>p.items.some(i=>i.ride.id===open))?.items
  return <>
    {pins.map(({left,top,items:nearby})=>{
      const {ride,number,gps}=nearby[0]
      const many=nearby.length>1
      const title=many ? nearby.length+(bus?' buses':' rides')+' in this area' :
        bus?'Bus '+number+' · '+ride.plate+' · '+ride.name :
        'Ride '+number+' · '+ref(ride.id)+' · '+(gps?'Driver GPS':'Pickup')+' · '+tripLabel(ride)
      return <button type="button" key={ride.id} className={'arm-pin '+(many?'arm-group':gps?'arm-gps':'arm-pickup')}
        style={{left,top}} aria-label={title} title={title}
        onClick={()=>many?setOpen(ride.id):onSelect(ride.id)}>
        {many?nearby.length:number}
      </button>
    })}
    {focused?.length>1 && <div className="arm-chooser" role="group" aria-label={bus?"Buses in this area":"Rides in this area"}
      onKeyDown={e=>{if(e.key==='Escape')setOpen('')}}>
      <div>Choose a {bus?"bus":"ride"}<button type="button" aria-label={bus?"Close bus list":"Close ride list"} autoFocus onClick={()=>setOpen('')}><X size={18}/></button></div>
      {focused.map(({ride,number,gps})=><button type="button" key={ride.id} onClick={()=>onSelect(ride.id)}>
        <b className={gps?'arm-gps':'arm-pickup'}>{number}</b>
        {bus?<span>{ride.plate}<small>{ride.name}</small></span>:<span>{ref(ride.id)} · {gps?'Driver GPS':'Pickup'}<small>{tripLabel(ride)}</small></span>}
      </button>)}
    </div>}
  </>
}

export function VehiclePin({gps,pixel,pins,title,children}) {
  const car=gps&&pixel(gps)
  // Lift the icon clear of nearby stop numbers but leave the stem at the fix.
  if(car) {
    const near=pins.filter(p=>Math.abs(car.left-p.left)<30&&car.top-p.top>=-13&&car.top-p.top<40)
    car['--lift']=Math.max(3,...near.map(p=>car.top-p.top+14))+'px'
  }
  return car&&<span className="arm-driver" title={title} style={car}>{children}</span>
}

export function RouteLine({pins}) {
  const line=pins.map(p=>[p.left,p.top]).join(' ')
  return <svg width="100%" height="100%" aria-hidden="true" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <polyline points={line} stroke="white" strokeWidth="6" opacity=".92"/>
      <polyline points={line} stroke="#242a30" strokeWidth="3" strokeDasharray="6 7"/>
    </svg>
}

function DetailPins({waypoints,gps,pixel,reached}) {
  const pins=waypoints.map(pixel)
  const stops=pins.slice(1,-1)
  return <>
    {pins.length>1&&<RouteLine pins={pins}/>}
    <VehiclePin gps={gps} pixel={pixel} pins={pins} title="Driver GPS"><CarFront size={19}/></VehiclePin>
    {pins.length>0&&<span className="arm-point arm-from" title="Pickup" style={pins[0]}/>}
    {pins.length>1&&<span className="arm-point arm-to" title="Destination" style={pins.at(-1)}/>}
    {stops.map((style,i)=><span key={i} style={style} title={'Stop '+(i+1)+(i<reached?' reached':'')}
      className={'arm-point arm-stop'+(i<reached?' arm-reached':'')}>{i+1}</span>)}
  </>
}

export function MapSurface({scope,points,gps,label,empty='Waiting for ride locations',locate='Locate driver',children}) {
  const root=useRef(null),drag=useRef(null)
  const [{width,height},setSize]=useState({width:0,height:0})
  const [camera,setCamera]=useState()
  useEffect(()=>{
    drag.current=null
    setCamera(undefined)
  },[scope])
  useEffect(()=>{
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect
      setSize({width,height})
    })
    observer.observe(root.current)
    return ()=>observer.disconnect()
  },[])
  const custom=camera?.scope===scope
  const center=custom?camera:fit(points.length?points.map(world):[world({lat:30.5,lon:69})],width,height)
  const {x,y,zoom}=center
  const scale=256*2**zoom,left=x*scale-width/2+24,top=y*scale-height/2-7
  const pixel=p=>({left:Math.round(world(p).x*scale-left),top:Math.round(world(p).y*scale-top)})
  const pan=(dx,dy)=>setCamera({scope,zoom,x:clamp(x+dx/scale,0,1),y:clamp(y+dy/scale,0,1)})
  const adjust=delta=>setCamera({scope,x,y,zoom:clamp(zoom+delta,3,18)})
  function move(e) {
    if(!drag.current || !e.isPrimary)return
    const dx=e.clientX-drag.current.x,dy=e.clientY-drag.current.y
    e.currentTarget.style.transform='translate('+dx+'px,'+dy+'px)'
  }
  function stop(e) {
    if(!drag.current || !e.isPrimary)return
    const dx=drag.current.x-e.clientX,dy=drag.current.y-e.clientY
    if(e.type==='pointerup'&&(dx||dy))pan(dx,dy)
    drag.current=null
    e.currentTarget.style.transform=''
  }
  return <div className="arm-map" ref={root} role="region" tabIndex={0} aria-label={label}
      onKeyDown={e=>{
        const delta={ArrowUp:[0,-56],ArrowDown:[0,56],ArrowLeft:[-56,0],ArrowRight:[56,0]}[e.key]
        if(e.target===e.currentTarget&&delta){e.preventDefault();pan(...delta)}
      }}>
      {!points.length ? <p>{empty}</p> : width>0&&<>
        <div key={scope} className="arm-layer" style={{touchAction:custom?'none':'pan-y'}}
          onPointerDown={e=>{
            if(!e.isPrimary||e.button!==0||e.target.closest('button,.arm-chooser'))return
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current={x:e.clientX,y:e.clientY}
          }} onPointerMove={move} onPointerCancel={stop} onPointerUp={stop}>
          <MapTiles left={left} top={top} width={width} height={height} zoom={zoom} scale={scale}/>
          {children({pixel,width,height})}
        </div>
        <div className="arm-controls">
          <button type="button" disabled={zoom>=18} aria-label="Zoom in" title="Zoom in" onClick={()=>adjust(1)}><Plus size={19}/></button>
          <button type="button" disabled={zoom<=3} aria-label="Zoom out" title="Zoom out" onClick={()=>adjust(-1)}><Minus size={19}/></button>
          <button type="button" aria-label="Fit map" title="Fit map" onClick={()=>setCamera(undefined)}><Scan size={18}/></button>
          {gps&&<button type="button" aria-label={locate} title={locate}
            onClick={()=>setCamera({scope,...world(gps),zoom:16})}><LocateFixed size={19}/></button>}
        </div>
        <a href="https://www.openstreetmap.org/copyright" rel="noopener noreferrer" target="_blank">© OpenStreetMap contributors</a>
      </>}
    </div>
}

export function ActiveRideMap({rides,selectedId,onSelect,now}) {
  const selected=rides.find(r=>r.id===selectedId)
  const items=rides.map((ride,index)=>{
    const gps=fresh(ride,now)
    return {ride,gps,number:index+1,point:gps??ride.pickup}
  }).filter(item=>valid(item.point))
  const waypoints=selected?[selected.pickup,...(selected.stops??[]),selected.dropoff].filter(valid):[]
  const gps=selected&&fresh(selected,now)
  const points=selected?[...waypoints,...(gps?[gps]:[])]:items.map(i=>i.point)
  const scope=selected?selected.id+'|'+waypoints.map(p=>[p.lat,p.lon]).join('|'):'overview'
  return <div className="arm">
    <MapSurface scope={scope} points={points} gps={gps} label={selected?
      (selected.pickupOnly?'Metered ride ':'Planned route ')+ref(selected.id)+(gps?' with driver GPS':' without driver GPS'):'Active ride locations'}>
      {({pixel,width,height})=>selected ? <DetailPins waypoints={waypoints} gps={gps} pixel={pixel} reached={selected.reachedStops??0}/>
        : <OverviewPins items={items} pixel={pixel} onSelect={onSelect} width={width} height={height}/>}
    </MapSurface>
    <div className="arm-key">
      {(!selected||gps)&&<span><i className="arm-gps"/>Driver GPS</span>}
      <span><i className={selected?'arm-from':'arm-pickup'}/>Pickup</span>
      {waypoints.length>1&&<>
        <span><i className="arm-to"/>Destination</span>
        <span><i className="arm-planned"/>Planned route (straight lines)</span>
      </>}
      {!selected&&<span><i className="arm-group"/>Grouped rides</span>}
    </div>
  </div>
}
