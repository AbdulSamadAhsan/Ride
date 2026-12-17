import {useEffect,useRef,useState} from 'react'
import {ChevronRight,Copy,RefreshCw,UsersRound} from 'lucide-react'
import {parseCashCents} from '../shared/totals.mjs'
import {dispatch,newToken} from './dispatch.js'
import {money} from './Earnings.jsx'
import {Modal} from './Shared.jsx'
import {tr} from './language.mjs'
import './rider-groups.css'

const title='Family & corporate groups'
const short=id=>'#'+id.slice(0,6).toUpperCase()

function Invite({code,busy,rotate}) {
  const [message,setMessage]=useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setMessage('Copied. Share this code only with the person you want to invite.')
    } catch {setMessage('Select the invitation code and copy it manually.')}
  }
  return <div className="rg-code">
    <strong>Single-use invitation</strong>
    <div className="rg-line">
      <code dir="ltr">{code}</code>
      <button type="button" disabled={busy} onClick={copy}><Copy size={16}/>{tr('Copy')}</button>
    </div>
    <p role="status">{message || 'Share privately. Each new member uses one code.'}</p>
    <button type="button" disabled={busy} onClick={rotate}>Replace invite code</button>
  </div>
}

function Allowance({group,member,data,busy,save,cancel}) {
  const [value,setValue]=useState('')
  const [review,setReview]=useState()
  const [error,setError]=useState('')
  const [uncertain,setUncertain]=useState(false)
  const available=data.walletBalanceCents
  const limit=Math.min(available,data.groupLimitCents)
  const cents=parseCashCents(value)
  const valid=cents>0 && cents<=limit
  async function send() {
    try {
      setError('')
      await save(review)
    } catch (err) {
      setUncertain(!err.status || err.status>=500)
      setError(err.message)
    }
  }
  return <div className="rg-stack">
    <div className="rg-summary">
      <span>{group.name}</span>
      <strong>{tr('Send to')} {member.name} · {short(member.id)}</strong>
      <span>Available {money(available)} · Limit {money(data.groupLimitCents)} per transfer</span>
    </div>
    {review ? <>
      <h3>Confirm {money(review.amountCents)} transfer</h3>
      <p>Roam will move this amount from your wallet to {member.name} immediately. You’ll have <b>{money(available-review.amountCents)}</b> available. There is no fee or recurring charge.</p>
      <p>Transfers are final, even if the member leaves. Check the name and member ID before sending.</p>
      {error && <div role="alert" className="error">{error} {uncertain && 'Check wallet history or retry this same transfer.'}</div>}
      <button className="primary" disabled={busy || (!!error && !uncertain)} type="button" onClick={send}>
        {busy?'Sending…':uncertain?'Retry same transfer':'Confirm & send '+money(review.amountCents)}
      </button>
      <button className="secondary" type="button" disabled={busy} onClick={()=>error?cancel():setReview(undefined)}>
        {error?'Close & refresh':'Edit amount'}
      </button>
    </> : <form className="rg-stack" onSubmit={event=>{
      event.preventDefault()
      if (valid && !busy) setReview({action:'allocateGroupFunds',groupId:group.id,memberId:member.id,
        amountCents:cents,expectedBalanceCents:available,requestId:newToken().slice(0,32),confirmed:true})
    }}>
      <label>{tr('Amount in PKR')}
        <input required autoComplete="off" inputMode="decimal" maxLength={10} dir="ltr" placeholder="0.00" value={value}
          onChange={event=>setValue(event.target.value)} aria-invalid={!!value && !valid}/>
      </label>
      <p>Send up to {money(limit)}. Reserved ride funds stay in your wallet.</p>
      <button className="primary" disabled={!valid || busy}>{tr('Review transfer')}</button>
    </form>}
  </div>
}

function GroupsPanel({token,close,refreshHistory}) {
  const [data,setData]=useState()
  const [mode,setMode]=useState('')
  const [type,setType]=useState('family')
  const [name,setName]=useState('')
  const [code,setCode]=useState('')
  const [target,setTarget]=useState()
  const [confirm,setConfirm]=useState()
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const inFlight=useRef(false)
  useEffect(()=>{
    let active=true
    dispatch({action:'riderGroups',token}).then(result=>{if(active)setData(result)})
      .catch(err=>{if(active)setError(err.message)})
    return ()=>{active=false}
  },[token])
  function reset(next='') {
    setMode(next)
    setTarget(undefined)
    setConfirm(undefined)
    setError('')
    setNotice('')
  }
  async function run(payload={action:'riderGroups'},success='') {
    if (inFlight.current) return
    inFlight.current=true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result=await dispatch({...payload,token})
      reset()
      setName('')
      setCode('')
      setData(result)
      setNotice(result.transfer ? 'Transfer confirmed · '+result.transfer.reference+'. See wallet activity for your receipt.' : success)
      refreshHistory()
    } catch (err) {
      if (payload.action==='allocateGroupFunds') throw err
      setError(err.message)
    } finally {
      inFlight.current=false
      setBusy(false)
    }
  }
  function back() {
    reset()
    if (target) void run()
  }
  const detail=target || confirm || mode
  return <Modal title={target?'Send allowance':title} close={()=>{if(!busy)close()}} back={detail&&!busy?back:undefined}>
    <div className="rg-stack rg-panel" aria-busy={busy}>
      {!data && !error && <p role="status">Loading groups…</p>}
      {error && <div role="alert" className="error">{error} <button className="text-link" disabled={busy} onClick={()=>run()}>{tr('Refresh')}</button></div>}
      {notice && <div className="rg-summary" role="status">{notice}</div>}
      {data && (target ? <Allowance {...target} data={data} save={run} cancel={back} busy={busy}/>
        : confirm ? <>
          <h3>{confirm.label}</h3>
          <p>{confirm.message}</p>
          <button type="button" className="primary" disabled={busy} onClick={()=>run(confirm.request,confirm.notice)}>{tr('Confirm')}</button>
          <button className="secondary" type="button" disabled={busy} onClick={back}>{tr('Cancel')}</button>
        </> : mode ? <form className="rg-stack" autoComplete="off" onSubmit={event=>{
          event.preventDefault()
          if (mode==='create') void run({action:'createGroup',name,type},'Group created. Invite your first member below.')
          else void run({action:'joinGroup',inviteCode:code},'You joined the group.')
        }}>
          {mode==='create' ? <>
            <label>Group type
              <select value={type} disabled={busy} onChange={e=>setType(e.target.value)}>
                <option value="family">{tr('Family')}</option><option value="corporate">{tr('Corporate')}</option>
              </select>
            </label>
            <label>Group name<input value={name} dir="auto" disabled={busy} required maxLength={40}
              onChange={e=>setName(e.target.value)} placeholder="e.g. Office commutes"/></label>
            <p>Members will see the group name and your first name. Only you can invite people and send an allowance.</p>
          </> : <>
            <label>Invitation code<input required dir="ltr" value={code} maxLength={32} disabled={busy}
              autoCorrect="off" autoCapitalize="none" spellCheck={false} onChange={e=>setCode(e.target.value)}/></label>
            <p>Join only with a code from someone you trust. The owner sees your first name and member ID. Your rides and wallet balance stay private.</p>
          </>}
          <button className="primary" disabled={busy || !(mode==='create'?name:code).trim()}>{mode==='create'?tr('Create group'):tr('Join group')}</button>
        </form> : <>
          <div className="rg-line">
            <strong>Available · {money(data.walletBalanceCents)}</strong>
            <button type="button" disabled={busy} onClick={()=>run()}><RefreshCw size={15}/>{tr('Refresh')}</button>
          </div>
          <p>Keep your own login and wallet. {data.groupLimitCents ? 'Owners can send a one-time ride allowance. Members cannot charge the owner.' : 'Wallet allowances are currently disabled.'}</p>
          <div className="rg-actions">
            <button type="button" className="secondary" disabled={busy} onClick={()=>reset('create')}>{tr('Create group')}</button>
            <button type="button" className="secondary" disabled={busy} onClick={()=>reset('join')}>{tr('Join group')}</button>
          </div>
          {data.groups.map(group=><section key={group.id} className="rg-card rg-stack">
            <div>
              <small>{group.type==='corporate'?tr('Corporate'):tr('Family')} · {group.isOwner?'You own this group':'Owner · '+group.ownerName}</small>
              <h3 dir="auto">{group.name}</h3>
            </div>
            {group.isOwner ? <>
              <Invite key={group.inviteCode} code={group.inviteCode} busy={busy} rotate={()=>setConfirm({
                label:'Replace invitation?',message:'The current invitation will stop working immediately.',
                request:{action:'rotateGroupInvite',groupId:group.id},notice:'Invitation replaced.',
              })}/>
              <strong>Members · {group.members.length}</strong>
              {group.members.map(member=><div className="rg-member rg-line" key={member.id}>
                <span><bdi>{member.name}</bdi> · {short(member.id)}</span>
                <div className="rg-line">
                  {data.groupLimitCents>0 && <button type="button" className="rg-send" disabled={busy || !data.walletBalanceCents}
                    onClick={()=>setTarget({group,member})}>{tr('Send allowance')}</button>}
                  <button type="button" className="rg-remove" disabled={busy} onClick={()=>setConfirm({
                    label:'Remove '+member.name+' '+short(member.id)+'?',message:'Past transfers stay in both wallets. The group invitation will be replaced.',
                    request:{action:'removeGroupMember',groupId:group.id,memberId:member.id},notice:'Member removed.',
                  })}>{tr('Remove')}</button>
                </div>
              </div>)}
            </> : <p>Your member ID is <strong>{short(group.memberId)}</strong>. Share it with the owner to confirm your identity.</p>}
            <button type="button" className="rg-remove" disabled={busy} onClick={()=>setConfirm({
              label:(group.isOwner?'Close ':'Leave ')+group.name+'?',
              message:(group.isOwner?'All memberships and invitations will end. ':'You will leave this group. ')+'Completed transfers stay in both wallets.',
              request:{action:'leaveGroup',groupId:group.id,memberId:group.memberId,disband:group.isOwner},
              notice:group.isOwner?'Group closed.':'You left the group.',
            })}>{group.isOwner?'Close group':'Leave group'}</button>
          </section>)}
        </>)}
    </div>
  </Modal>
}

export function RiderGroups({token,refreshHistory}) {
  const [open,setOpen]=useState(false)
  return <>
    <button type="button" className="rg-open" aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <UsersRound size={19} aria-hidden/>{tr(title)}<ChevronRight size={17} aria-hidden/>
    </button>
    {open && <GroupsPanel token={token} refreshHistory={refreshHistory} close={()=>setOpen(false)}/>}
  </>
}
