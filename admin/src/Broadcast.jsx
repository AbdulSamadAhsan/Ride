import { useState } from 'react'
import { Megaphone } from 'lucide-react'
import { stamp } from './model.js'
import './broadcast.css'

const groups={all:'Riders and drivers',rider:'Riders only',driver:'Drivers only'}
const durations={15:'15 minutes',60:'1 hour',360:'6 hours',1440:'24 hours'}

export function Broadcast({current,save,saving}) {
  const [draft,setDraft]=useState()
  const [error,setError]=useState('')
  const [confirmation,setConfirmation]=useState('')
  const id=current?.id??null
  const changed=draft && draft.id!==id
  function edit(next) {
    setDraft(next)
    setError('')
    setConfirmation('')
  }
  async function submit(event) {
    event.preventDefault()
    if (changed || saving) return
    if (!draft.confirm) {
      edit({...draft,message:draft.message.trim().replace(/\s+/g,' '),confirm:true})
      return
    }
    setError('')
    try {
      await save(draft.clear ? {action:'clearBulletin',id} :
        {action:'publishBulletin',id,audience:draft.audience,message:draft.message,minutes:draft.minutes})
      edit(undefined)
      setConfirmation(draft.clear?'Broadcast cleared.':'Broadcast published.')
    } catch (e) {setError(e.message)}
  }
  return <section className="panel broadcast" aria-label="In-app broadcast">
    <div className="broadcast-title">
      <h2><Megaphone size={20} aria-hidden/> In-app broadcast</h2>
      {!draft && <div className="broadcast-buttons">
        {current && <button className="secondary" onClick={()=>edit({clear:true,confirm:true,id})}>Clear broadcast</button>}
        <button className="primary" onClick={()=>edit({id,audience:'all',message:'',minutes:60})}>
          {current?'Replace broadcast':'New broadcast'}
        </button>
      </div>}
    </div>
    <p>One public message at a time. People see it in Roam within about a minute while the app is open.</p>
    {current && <div className="broadcast-live">
      <strong>Live · {groups[current.audience]} · Ends {stamp(current.expiresAt)}</strong>
      <div dir="auto">{current.message}</div>
    </div>}
    {confirmation && <p role="status">{confirmation}</p>}
    {draft && <form onSubmit={submit}>
      {changed ? <p role="alert">The broadcast changed. Cancel and check the current message.</p>
        : draft.clear ? <strong>Clear this broadcast for everyone?</strong>
        : draft.confirm ? <>
          <strong>{current?'Replace the current broadcast for all audiences?':'Publish this broadcast?'}</strong>
          <div className="broadcast-preview">
            <strong>{groups[draft.audience]} · {durations[draft.minutes]}</strong>
            <div dir="auto">{draft.message}</div>
          </div>
        </> : <>
          <div className="broadcast-fields">
            <label>Show to
              <select value={draft.audience} onChange={e=>edit({...draft,audience:e.target.value})}>
                {Object.entries(groups).map(([value,label])=><option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>Expires after
              <select value={draft.minutes} onChange={e=>edit({...draft,minutes:Number(e.target.value)})}>
                {Object.entries(durations).map(([value,label])=><option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          <label>Broadcast message
            <textarea dir="auto" rows={3} required minLength={3} maxLength={240} value={draft.message}
              onChange={e=>edit({...draft,message:e.target.value})} aria-describedby="broadcast-info"/>
          </label>
          <p id="broadcast-info">Use plain text. Exclude personal details, codes and links. {draft.message.length}/240</p>
        </>}
      {error && <div role="alert" className="form-error">{error}</div>}
      <div className="broadcast-buttons">
        <button className="secondary" type="button" disabled={saving} onClick={()=>edit(undefined)}>Cancel</button>
        {!changed && draft.confirm && !draft.clear &&
          <button className="secondary" type="button" disabled={saving} onClick={()=>edit({...draft,confirm:false})}>Edit message</button>}
        {!changed && <button className="primary" disabled={saving || (!draft.clear && draft.message.trim().length<3)}>
          {saving?'Saving…':draft.clear?'Confirm clear':draft.confirm?'Publish broadcast':'Preview broadcast'}
        </button>}
      </div>
    </form>}
  </section>
}
