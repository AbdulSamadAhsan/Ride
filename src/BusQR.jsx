import {useEffect,useEffectEvent,useRef,useState} from 'react'
import {Image as ImageIcon,ScanQrCode,X} from 'lucide-react'
import {boardingQR,decodeTicket,matchBoardingQR} from './bus-qr.mjs'
import './bus-qr.css'

export function TicketQR({ticket}) {
  const [QR,setQR]=useState()
  const value=boardingQR(ticket)
  useEffect(()=>{
    if(!value)return
    let closed=false
    import('qrcode.react').then(({QRCodeSVG})=>{
      if(!closed)setQR(()=>QRCodeSVG)
    }).catch(()=>{if(!closed)setQR(null)})
    return ()=>{closed=true}
  },[value])
  if(!value)return null
  if(QR===null)return <span>QR unavailable. Use the six-digit code below.</span>
  return <div className="bqr-ticket">
    {QR?<QR value={value} size={205} marginSize={4} level="M" title="Bus boarding QR code"/>:<span>Preparing QR…</span>}
  </div>
}

function frame(canvas,source,width,height,limit) {
  const scale=Math.min(1,limit/Math.max(width,height))
  canvas.width=Math.round(width*scale)
  canvas.height=Math.round(height*scale)
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  ctx.drawImage(source,0,0,canvas.width,canvas.height)
  return ctx.getImageData(0,0,canvas.width,canvas.height)
}

async function readPhoto(file) {
  if(!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>10*1024*1024)
    return {error:'Choose a JPG, PNG or WebP image up to 10 MB.'}
  const url=URL.createObjectURL(file)
  try {
    const image=new Image()
    image.src=url
    await image.decode()
    const value=await decodeTicket(frame(document.createElement('canvas'),image,image.naturalWidth,image.naturalHeight,1440))
    return value?{value}:{error:'No QR found. Choose a clear close-up or enter the code.'}
  } finally {URL.revokeObjectURL(url)}
}

// No pictures or decoded values are sent to a scanner service. On success
// only prefill Verify, which still requires an explicit boarding decision.
export function TicketScanner({trip,ticketId,busy,onScan}) {
  const [mode,setMode]=useState()
  const [error,setError]=useState('')
  const video=useRef(null)
  const picker=useRef(null)
  const live=mode==='camera'
  const file=live ? undefined : mode
  // The manifest refreshes every 15s. Use its latest copy without
  // repeatedly closing and requesting access to the camera.
  const finish=useEffectEvent(({value,error})=>{
    setMode(undefined)
    const result=error?{error}:matchBoardingQR(value,trip,ticketId)
    if(result.error)setError(result.error)
    else onScan(result.ticketId,result.code)
  })
  useEffect(()=>{
    if(!mode)return
    if(busy || document.hidden) {setMode(undefined);return}
    let closed=false,stream,timer,timeout
    const player=video.current
    const stop=()=>{
      closed=true
      clearTimeout(timer)
      clearTimeout(timeout)
      stream?.getTracks().forEach(track=>track.stop())
      if(player)player.srcObject=null
    }
    const hide=()=>{stop();setMode(undefined)}
    const done=result=>{
      if(closed)return
      stop()
      finish(result)
    }
    const unavailable=()=>done({error:'Camera unavailable. Allow camera access or use an image or the boarding code.'})
    async function start() {
      try {
        stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'}}})
        if(closed)return stop()
        stream.getVideoTracks()[0].onended=unavailable
        player.srcObject=stream
        await player.play()
        const canvas=document.createElement('canvas')
        async function scan() {
          if(closed)return
          try {
            if(player.readyState>=2 && player.videoWidth) {
              const value=await decodeTicket(frame(canvas,player,player.videoWidth,player.videoHeight,800))
              if(value)return done({value})
            }
            if(!closed)timer=setTimeout(scan,160)
          } catch {unavailable()}
        }
        scan()
      } catch {unavailable()}
    }
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',hide)
    if(live) {
      timeout=setTimeout(()=>done({error:'Scan timed out. Try again or enter the code.'}),60000)
      start()
    } else readPhoto(file).then(done,()=>done({error:'Couldn’t read this image. Try a different photo or enter the code.'}))
    return ()=>{
      stop()
      document.removeEventListener('visibilitychange',hide)
      window.removeEventListener('pagehide',hide)
    }
  },[mode,busy,trip.id,trip.stopIndex,ticketId])
  return <div className="bqr-scanner">
    {live && <>
      <video ref={video} muted playsInline aria-label="Boarding QR camera preview"/>
      <p role="status">While parked, fit the passenger’s QR inside the frame.</p>
    </>}
    <button type="button" className="bqr-camera" disabled={busy||!!file} onClick={()=>{
      setError('')
      setMode(live?undefined:'camera')
    }}>
      {live?<><X size={17} aria-hidden/>Stop camera</>:<><ScanQrCode size={19} aria-hidden/>Scan ticket QR</>}
    </button>
    <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Ticket image" hidden onChange={event=>{
      const chosen=event.target.files?.[0]
      event.target.value=''
      if(chosen){setError('');setMode(chosen)}
    }}/>
    {!live && <button type="button" className="bqr-photo" disabled={busy||!!file} onClick={()=>picker.current.click()}>
      <ImageIcon size={16} aria-hidden/>{file?'Reading…':'Scan saved image'}
    </button>}
    {error && <p className="bd-warning" role="alert">{error}</p>}
  </div>
}
