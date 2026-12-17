import { useEffect, useRef, useState } from 'react'
import { ArrowRight, PhoneIncoming, PhoneOff } from 'lucide-react'
import { dismissCallAlert, readCallDevice } from './callAlerts.js'
import { dispatch, DispatchError, newToken } from './dispatch.js'
import { VoiceProvider } from './VoiceCall.jsx'
import './incoming-call.css'

export function IncomingCall({hash}) {
  const match = /^#incoming=(driver|rider)\.([0-9a-f]{24})\.([0-9a-f]{32})$/.exec(hash)
  if (!match) return <CallPage role={hash.startsWith('#incoming=driver.')?'driver':'rider'} status="unavailable"/>
  return <IncomingSession key={hash} role={match[1]==='driver'?'driver':'rider'} id={match[2]} notice={match[3]}/>
}

// The notification grants access to one call only. Never load a full ride,
// recover dashboard credentials or create a new device from this link.
function IncomingSession({role,id,notice}) {
  const [request] = useState(()=>({action:'alertCall',id,role,notice,token:readCallDevice(),instance:newToken()}))
  const [view,setView] = useState({status:'checking'})
  const session = useRef({id:'',revision:0,sending:false,answered:false,closed:false}).current

  function finish(status) {
    if (session.closed) return
    session.closed = true
    setView({status})
    void dismissCallAlert(notice)
  }

  function update({call,name}) {
    if (session.closed) return
    if (!call || call.from===role || call.expiresAt<=Date.now() || (call.notice && call.notice!==notice)
      || (session.id && call.id!==session.id)) {
      return finish(session.id?'ended':'unavailable')
    }
    if (call.answered && !session.answered) return finish('elsewhere')
    if (!call.answered && (!call.sdp || session.answered)) return finish('unavailable')
    session.id = call.id
    setView(previous=>({status:call.answered?'active':'ringing',call,name:name || previous.name}))
  }

  useEffect(()=>{
    if (!request.token) {
      finish('unavailable')
      return
    }
    let disposed = false
    let timer
    async function poll() {
      if (disposed || session.closed) return
      // Ignore a read that began before an answer, renewal or hangup.
      const revision = session.revision
      if (!session.sending) {
        try {
          const result = await dispatch({...request,op:'read'})
          if (!disposed && revision===session.revision) update(result)
        } catch (error) {
          if (disposed || session.closed) return
          if (revision===session.revision) {
            if (error instanceof DispatchError && [400,401,403,404,409,410].includes(error.status)) {
              return finish(session.id?'ended':'unavailable')
            }
            if (!session.id) setView({status:'retrying'})
          }
        }
      }
      if (!disposed && !session.closed) timer = window.setTimeout(poll,session.answered?2500:1500)
    }
    void poll()
    return ()=>{disposed = true; window.clearTimeout(timer)}
  },[request])

  const expiresAt = view.call?.expiresAt
  useEffect(()=>{
    if (session.closed) return
    // An offline browser may never receive the server deadline. Offers
    // always expire within 45 seconds, so stop retrying after that window.
    const timer = window.setTimeout(()=>finish(expiresAt?'ended':'unavailable'),
      expiresAt ? Math.max(0,expiresAt-Date.now()) : 45_000)
    return ()=>window.clearTimeout(timer)
  },[expiresAt])

  const signal = async ({op,callId,sdp})=>{
    if (op==='offer' || session.closed || callId!==session.id) return
    if (op==='end') {
      finish('ended')
      await dispatch({...request,op,callId})
      return
    }
    if (session.sending) return
    session.revision++
    session.sending = true
    try {
      const result = await dispatch({...request,op,callId,sdp})
      if (session.closed) return
      if (op==='answer') {
        session.answered = true
        void dismissCallAlert(notice)
      }
      update(result)
    } catch (error) {
      if (error instanceof DispatchError && [401,403,404,409,410].includes(error.status)) finish('ended')
      throw error
    } finally {
      session.sending = false
    }
  }

  // Adapt only the call and display name to the existing voice UI. Keeping
  // the same provider through hangup lets it close the microphone and peer.
  const blank = {name:'',address:'',lat:0,lon:0}
  const ride = {
    id,status:'accepted',createdAt:0,expiresAt:expiresAt || 0,call:view.call,
    riderName:role==='driver'?view.name:undefined,
    driver:{name:role==='rider' ? view.name || '' : '',car:'',plate:'',vehicle:0},
    plan:{pickup:blank,dropoff:blank,vehicle:0,when:null,riders:1},
  }
  return <VoiceProvider notificationOnly role={role} ride={ride} signal={signal} share={async()=>{}}>
    <CallPage role={role} status={view.status}/>
  </VoiceProvider>
}

const titles = {
  checking:'Checking call…', retrying:'Reconnecting…', ringing:'Incoming call', active:'Voice call',
  ended:'Call ended', elsewhere:'Already answered', unavailable:'Call unavailable',
}

function CallPage({role,status}) {
  const driver = role==='driver'
  const finished = status==='ended' || status==='unavailable' || status==='elsewhere'
  const Icon = finished ? PhoneOff : PhoneIncoming
  return <main className="incoming-call">
    <div className="logo"><img width="39" height="35" src="/roam.svg" alt=""/>Roam</div>
    <section>
      <span className="incoming-call-icon"><Icon aria-hidden size={28}/></span>
      <div role="status">
        <h1>{titles[status]}</h1>
        {status==='unavailable' && <p>This call has expired or can’t be opened on this device.</p>}
        {status==='elsewhere' && <p>This call was answered in another window or on another device.</p>}
        {status==='retrying' && <p>Check your connection. Roam will try again automatically.</p>}
        {status==='active' && <p>Keep this window open during the call.</p>}
        {finished && driver && <p>You may need to sign in again to open the driver dashboard.</p>}
      </div>
      {(finished || status==='retrying') && <a className="primary" href={driver?'#driver':'#ride'}>
        {driver?'Driver dashboard':'Return to Roam'}<ArrowRight aria-hidden size={19}/>
      </a>}
    </section>
  </main>
}
