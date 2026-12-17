import {tr} from './language.mjs'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AudioLines, BellOff, BellRing, Mic, MicOff, Phone, PhoneCall, PhoneIncoming, PhoneOff, ShieldCheck, Volume2 } from 'lucide-react'
import { PhoneOptions } from './PhoneOptions.jsx'
import { Avatar } from './Avatar.jsx'
import { Modal } from './Shared.jsx'
import { activeRide, DispatchError, newToken } from './dispatch.js'
import { useCallAlerts, dismissCallAlert } from './callAlerts.js'
import { VoicePeer } from './voice.js'
import { callSounds } from './callSounds.js'
import './voice.css'

const Launch = createContext(undefined)
const Alerts = createContext(undefined)

// Remount for each new call, so silencing one alert never mutes the next one.
function RingControl({tone,expiresAt}) {
  const [state,setState] = useState('blocked')
  const stop = useRef(undefined)
  function play() {
    stop.current = callSounds.ring(tone,expiresAt,setState)
  }
  useLayoutEffect(()=>{
    play()
    return ()=>stop.current?.()
  },[tone,expiresAt])
  if (state==='unavailable') return <p className="voice-tip">Ringing sound unavailable on this device.</p>
  const playing = state==='playing'
  return <button type="button" className="voice-bell" onClick={()=>{
    if (!playing) return play()
    stop.current?.()
    setState('silent')
  }}>
    {playing ? <BellRing aria-hidden size={18}/> : <BellOff aria-hidden size={18}/>}
    {(playing ? 'Silence ' : 'Enable ')+tone}
  </button>
}

export function CallButton({role,disabled}) {
  const open = useContext(Launch)
  if (!open) return null
  const label = tr(role === 'driver' ? 'Call rider' : 'Call driver')
  return <><button type="button" className="voice-launch" disabled={disabled} aria-label={label} title={label} aria-haspopup="dialog" onClick={open}>
    <Phone size={19} aria-hidden/>{tr('Call')}
  </button>
  <CallAlertControl disabled={disabled}/>
  </>
}

export function CallAlertControl({disabled}) {
  const alerts = useContext(Alerts)
  if (!alerts) return null
  return <div className="call-alerts">
    <button type="button" onClick={alerts.toggle} disabled={disabled || alerts.busy}>
      {alerts.enabled ? <BellOff size={17} aria-hidden/> : <BellRing size={17} aria-hidden/>}
      {alerts.enabled ? 'Turn off call alerts' : 'Enable call alerts'}
    </button>
    <span role="status">{alerts.busy ? 'Updating…' : alerts.message || (alerts.enabled ?
      'Alerts on for this device. Sound follows device settings.' : 'Get notified even when Roam is closed.')}</span>
  </div>
}

// Keep incoming calls available even when the rider has opened My rides or
// returned to the home page. The media session belongs to one ride and role.
export function VoiceProvider({ride,role,signal,share,phone,auth,notificationOnly,children}) {
  const [requested,setRequested] = useState('')
  const key = ride && ride.driver && activeRide(ride) ? role+ride.id+':'+(ride.matchRound??0) : ''
  const alertId = !notificationOnly && (key || (role==='rider' && ride?.status==='searching')) ? ride?.id : undefined
  const alerts = useCallAlerts(role,alertId,auth)
  return <Launch.Provider value={key && !notificationOnly ? ()=>setRequested(key) : undefined}>
    <Alerts.Provider value={alerts}>{children}</Alerts.Provider>
    {ride && key && <VoiceSession key={key} ride={ride} role={role} signal={signal} share={share} phone={phone} notificationOnly={notificationOnly}
      requested={requested === key} dismiss={()=>setRequested('')}/>}
  </Launch.Provider>
}

function failure(error) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Microphone access is off. Allow it in your browser settings to call, or use chat.'
    if (error.name === 'NotFoundError') return 'No microphone found. Connect a microphone or use chat.'
    if (error.name === 'NotReadableError') return 'Your microphone is busy. Close other calling apps or use chat.'
  }
  if (error instanceof DispatchError) return error.message
  return 'Couldn’t connect this call. Check your microphone and network, or use chat.'
}

function VoiceSession({ride,role,signal,share,phone,requested,dismiss,notificationOnly}) {
  const {call} = ride
  const [phase,setPhase] = useState('idle')
  const [hidden,setHidden] = useState(false)
  const [ignored,setIgnored] = useState('')
  const [muted,setMuted] = useState(false)
  const [blocked,setBlocked] = useState(false)
  const [failed,setFailed] = useState(false)
  const [notice,setNotice] = useState('')
  const [started,setStarted] = useState(0)
  const current = useRef(undefined)
  const incoming = !!call && call.id !== ignored && call.from !== role && !call.answered && (phase==='idle' || phase==='finished')
  const ringback = phase==='ringing' && call?.from===role && !call.answered
  const elsewhere = phase === 'idle' && !incoming && !!call && call.id !== ignored
  const live = phase === 'connected' || phase === 'lost'
  const dialing = phase === 'preparing' || phase === 'connecting' || phase === 'ringing'
  const rider = role === 'rider'
  const other = rider ? 'driver' : 'rider'
  const name = (rider ? ride.driver?.name : ride.riderName) || 'Your '+other
  const sendEnd = (callId)=>{void signal({op:'end',callId}).catch(()=>{})}
  const lastNotice = useRef('')
  useEffect(()=>{
    const next = incoming ? call?.notice || '' : ''
    if (lastNotice.current && lastNotice.current!==next) void dismissCallAlert(lastNotice.current)
    lastNotice.current = next
  },[call?.notice,incoming])

  function connectionFailed(message) {
    setFailed(true)
    finish(message)
  }

  function release() {
    const session = current.current
    current.current = undefined
    session?.peer.close()
    return session
  }

  function finish(message = '', notify = true) {
    const session = release()
    const id = session?.peer.id ?? call?.id
    if (id) {
      setIgnored(id)
      if (notify && (!session || session.sent || session.answering)) sendEnd(id)
    }
    setHidden(false)
    setNotice(message)
    setPhase(message ? 'finished' : 'idle')
    dismiss()
  }

  useEffect(()=>{
    const leave = ()=>{
      const local = release()
      if (local && (local.sent || local.answering)) sendEnd(local.peer.id)
    }
    const hide = ()=>{callSounds.close(); leave(); setPhase('idle'); setHidden(false); dismiss()}
    window.addEventListener('pagehide',hide)
    return ()=>{window.removeEventListener('pagehide',hide); callSounds.close(); leave()}
  },[])

  useEffect(()=>{
    // A restored trip may have skipped the booking or acceptance gesture.
    if (call) return
    const prepare = ()=>callSounds.prime()
    window.addEventListener('click',prepare,{once:true,capture:true})
    return ()=>window.removeEventListener('click',prepare,true)
  },[!!call])

  useEffect(()=>{
    // A lost network connection must not leave an incoming alert ringing.
    if (!incoming || !call) return
    const timer = window.setTimeout(()=>setIgnored(call.id),Math.min(45000,call.expiresAt-Date.now()))
    return ()=>window.clearTimeout(timer)
  },[incoming,call?.id,call?.expiresAt])

  useEffect(()=>{
    const session = current.current
    if (!session) return
    if (call?.id !== session.peer.id) {
      if (session.seen) finish(phase==='ringing' ? 'The call wasn’t answered.' : 'Call ended.',false)
      return
    }
    session.seen = true
    if (!session.answering && call.answered && call.sdp && !session.applied) {
      session.applied = true
      setPhase('connecting')
      session.peer.connect(call.sdp).catch(err=>{
        if (current.current === session) connectionFailed(failure(err))
      })
    }
  },[call,phase])

  useEffect(()=>{
    if (phase === 'idle' || phase === 'finished') return
    if (phase === 'connected') {
      // Only renew a real connection. The first renewal also clears the
      // temporary offer and answer from the private dispatch queue.
      let lastSuccess = Date.now()
      const session = current.current
      if (!session) return
      const renew = async ()=>{
        try {
          await signal({op:'keep',callId:session.peer.id})
          lastSuccess = Date.now()
        } catch (err) {
          if (current.current !== session) return
          if ((err instanceof DispatchError && [401,403,404,409].includes(err.status)) ||
            Date.now() - lastSuccess > 60000) finish('Call ended.',false)
        }
      }
      void renew()
      const timer = window.setInterval(renew,25000)
      return ()=>window.clearInterval(timer)
    }
    const wait = phase === 'lost' ? 8000 : phase === 'ringing' ? 48000 : phase === 'preparing' ? 45000 : 20000
    const timer = window.setTimeout(()=>{
      if (phase === 'ringing') finish('No answer. Try again or send a message.')
      else connectionFailed('The call couldn’t connect. Try another network or use chat.')
    },wait)
    return ()=>window.clearTimeout(timer)
  },[phase])

  async function start(answering) {
    if (current.current || (answering && !call?.sdp)) return
    if (!answering) callSounds.prime()
    dismiss()
    setNotice('')
    setFailed(false)
    setHidden(false)
    setBlocked(false)
    setStarted(0)
    setMuted(false)
    setPhase('preparing')
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      connectionFailed('Voice calls need a browser with microphone support. Try a different browser or use chat.')
      return
    }
    const id = answering ? call.id : newToken()
    let session
    try {
      const peer = new VoicePeer(id,state=>{
        if (current.current?.peer !== peer) return
        if (state === 'connected') {
          setStarted(t=>t || Date.now())
          setPhase('connected')
        } else if (state === 'failed') connectionFailed('Voice connection lost. Try another network or use chat.')
        else if (state === 'disconnected') setPhase('lost')
      },setBlocked)
      session = {peer,seen:answering,applied:false,answering,sent:false}
      current.current = session
      const sdp = await peer.describe(answering ? call.sdp : undefined)
      if (current.current !== session) return
      session.sent = true
      await signal({op:answering ? 'answer' : 'offer',callId:id,sdp})
      if (current.current !== session) {
        // A cancelled outgoing POST may have completed after our hang-up.
        sendEnd(id)
        return
      }
      setPhase(p=>p === 'preparing' ? answering ? 'connecting' : 'ringing' : p)
    } catch (err) {
      if (session && current.current !== session) return
      const conflict = err instanceof DispatchError && err.status === 409
      setFailed(true)
      finish(failure(err), !conflict)
    }
  }

  function toggleMute() {
    current.current?.peer.mute(!muted)
    setMuted(!muted)
  }

  if (!incoming && !requested && phase === 'idle') return null
  if (hidden && live && !requested) return <div className="voice-mini">
    <button type="button" onClick={()=>setHidden(false)} aria-label="Return to call">
      <AudioLines size={18}/><span>{name}</span><Duration started={started}/>
    </button>
    <button type="button" aria-label={tr(muted ? 'Unmute' : 'Mute')} onClick={toggleMute}>
      {muted ? <MicOff size={19}/> : <Mic size={19}/>}
    </button>
    <button type="button" aria-label={tr('End call')} onClick={()=>finish()}><PhoneOff size={18}/></button>
  </div>

  const status = phase === 'finished' && failed && !incoming ? 'Call unavailable' : incoming ? 'Incoming call' : phase === 'finished' ? 'Call ended' : elsewhere ? 'Call in progress' :
    phase === 'idle' ? 'Call '+other : 'Voice call'
  const close = ()=>{
    if (live) {setHidden(true); dismiss()}
    else if (incoming || dialing) finish()
    else {setPhase('idle'); dismiss()}
  }
  return <Modal title={status} close={close} minimize={live}>
    <div className="voice-body">
      <div className={'voice-person'+(incoming || phase === 'ringing' ? ' voice-ring' : '')}>
        <Avatar name={name} size={80}/>
        <span>{incoming ? <PhoneIncoming size={17}/> : <Phone size={16}/>}</span>
      </div>
      <strong dir="auto">{name}</strong>
      <div className="voice-subtitle">{notificationOnly ? 'Roam voice call' : rider ? ride.driver?.car+' · '+ride.driver?.plate : 'Your rider'}</div>
      <div className="voice-status" role="status">
        {incoming ? 'Your '+other+' is calling…' : phase === 'preparing' ? 'Setting up your microphone…' :
          phase === 'ringing' ? 'Calling…' : phase === 'connecting' ? 'Connecting…' :
          phase === 'lost' ? 'Reconnecting…' : live ? <><AudioLines size={18}/>Connected <Duration started={started}/></> :
          phase === 'finished' ? notice : elsewhere ? 'This call is open in another tab or was interrupted.' : null}
      </div>
      {call && (incoming || ringback) &&
        <RingControl key={call.id} tone={incoming?'ringtone':'ringback'} expiresAt={call.expiresAt}/>}
      {(incoming || (phase==='idle' && !elsewhere)) && <div className="voice-help">
        <ShieldCheck size={19} aria-hidden/>
        <span>{tr('Voice calls use your microphone and keep your number private. The other person may see your IP address.')}</span>
      </div>}
      {blocked && live && <button type="button" className="voice-play" onClick={()=>current.current?.peer.play()}>
        <Volume2 size={18}/>{tr('Play audio')}
      </button>}
      <div className="voice-controls">
        {incoming ? <>
          <button className="voice-stop" onClick={()=>finish()}><PhoneOff size={19}/>{tr('Decline')}</button>
          <button className="voice-answer" onClick={()=>start(true)}><Phone size={19}/>{tr('Answer')}</button>
        </> : live || dialing || elsewhere ? <>
          {live && <button aria-pressed={muted} onClick={toggleMute}>{muted ? <MicOff size={19}/> : <Mic size={19}/>}{tr(muted ? 'Unmute' : 'Mute')}</button>}
          <button className="voice-stop" onClick={()=>finish()}><PhoneOff size={19}/>{tr('End call')}</button>
        </> : phase === 'finished' ? <button onClick={close}>{tr('Done')}</button> :
          <button className="voice-start" onClick={()=>start(false)}><PhoneCall size={18}/>{tr('Start call')}</button>}
      </div>
      {!notificationOnly && !incoming && !elsewhere && (phase==='idle' || phase==='finished') &&
        <PhoneOptions share={share} phone={phone} phones={ride.phones} role={role} fallback={phase==='finished' && failed}/>}
      <div className="voice-tip">{!rider ? 'Only use call controls when safely parked.' : notificationOnly ? 'Keep this window open during the call.' : live ? 'Minimize to return to your ride.' : 'Enable call alerts on your ride to get notified when Roam is closed.'}</div>
    </div>
  </Modal>
}

function Duration({started}) {
  const [now,setNow] = useState(Date.now)
  useEffect(()=>{
    const timer = window.setInterval(()=>setNow(Date.now()),1000)
    return ()=>window.clearInterval(timer)
  },[])
  const seconds = Math.max(0,Math.floor((now-started)/1000))
  return <time>{String(Math.floor(seconds/60)).padStart(2,'0')}:{String(seconds%60).padStart(2,'0')}</time>
}
