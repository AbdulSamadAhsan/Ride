import {tr} from './language.mjs'
import { useEffect, useId, useRef, useState } from 'react'
import { ChevronRight, LoaderCircle, MessageCircle, RotateCw, Send, ShieldCheck } from 'lucide-react'
import { newToken } from './dispatch.js'
import { CallButton } from './VoiceCall.jsx'
import { Modal } from './Shared.jsx'
import { clock } from './time.js'
import './ride-chat.css'

const maxLength = 300
const messageKey = (message) => message.from + '.' + message.id

export function RideChat(props) {
  const { ride, role } = props
  if (!['accepted', 'arrived', 'riding'].includes(ride.status)) return null
  // Never carry a draft or retry identifier into a different conversation.
  return <div className="ride-contact-controls">
    <Conversation key={ride.id + role + (ride.matchRound ?? 0)} {...props}/>
    <CallButton role={role} disabled={props.disabled}/>
    {ride.phones?.[role === 'driver' ? 'rider' : 'driver'] &&
      <small className="voice-shared" role="status">Your {role === 'driver' ? 'rider' : 'driver'} shared a number. Select Call to dial.</small>}
  </div>
}

function Conversation({ride, role, send, disabled, onOpenChange}) {
  const rider = role === 'rider'
  const recipient = rider ? 'driver' : 'rider'
  const name = (rider ? ride.driver?.name : ride.riderName) || 'Your ' + recipient
  const title = tr('Message ' + recipient)
  const messages = ride.messages?.slice(-40) ?? []
  const latest = messages.at(-1)
  const latestKey = latest && messageKey(latest)
  const readKey = 'roam.chat.read.' + role + '.' + ride.id + (ride.matchRound ? '.'+ride.matchRound : '')
  const [readId, setReadId] = useState(() => {
    try { return sessionStorage.getItem(readKey) } catch { return null }
  })
  const unread = messages.slice(messages.findIndex(m => messageKey(m) === readId) + 1).filter(m => m.from !== role).length
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState()
  const launcher = useRef(null)
  const input = useRef(null)
  const log = useRef(null)
  const atBottom = useRef(true)
  const description = useId()
  const text = draft.trim()
  const busy = sending || disabled
  const error = failed?.text === text ? failed.reason : ''
  const replies = ride.status === 'riding' ? ['Thank you!', 'Sounds good'] :
    rider ? ['I’m here', 'On my way', 'Thanks!'] : ['I’m outside', 'On my way', 'Thanks!']

  useEffect(() => {
    if (!open) return
    onOpenChange?.(true)
    return () => onOpenChange?.(false)
  }, [open, onOpenChange])

  // Only a read marker is saved. Messages and drafts stay out of browser storage.
  function markRead(id) {
    setReadId(id)
    try { sessionStorage.setItem(readKey, id) } catch { /* The in-memory marker still works. */ }
  }

  useEffect(() => {
    if (!open || !latestKey || !log.current) return
    if (!atBottom.current && latest?.from !== role) return
    log.current.scrollTop = log.current.scrollHeight
    markRead(latestKey)
  }, [open, latestKey, latest?.from, role])

  // A poll can confirm delivery even if the POST response was lost.
  useEffect(() => {
    if (failed && messages.some(m => m.from === role && m.id === failed.id)) {
      if (text === failed.text) setDraft('')
      setFailed(undefined)
    }
  }, [failed, messages, role, text])

  async function submit(event) {
    event.preventDefault()
    if (busy || !text || text.length > maxLength) return
    const id = failed?.text === text ? failed.id : newToken()
    setSending(true)
    input.current?.focus()
    try {
      await send(text, id)
      setDraft('')
      setFailed(undefined)
    } catch (reason) {
      setFailed({id, text, reason: reason instanceof Error && reason.message
        ? reason.message : 'Couldn’t send. Check your connection and try again.'})
    } finally {
      setSending(false)
    }
  }

  return <>
    <button type="button" ref={launcher} className="ride-chat-launch" aria-haspopup="dialog"
      aria-label={title} aria-describedby={description} disabled={disabled}
      onClick={() => {atBottom.current = true; setOpen(true)}}>
      <span className="ride-chat-icon"><MessageCircle size={19}/></span>
      <span className="ride-chat-preview">
        <strong>{title}</strong>
        {latest && <span dir="auto">{latest.from === role ? 'You' : name} · {latest.text}</span>}
      </span>
      <span id={description} role="status">
        {unread > 0 && <span className="ride-chat-unread" aria-label={unread + ' unread'}>{unread}</span>}
      </span>
      <ChevronRight size={18}/>
    </button>
    {open && <Modal title={title} close={() => {
      setOpen(false)
      requestAnimationFrame(() => launcher.current?.focus({preventScroll:true}))
    }}>
      <div className="ride-chat">
        <div className="ride-chat-contact">
          <span className="ride-chat-icon"><MessageCircle size={19}/></span>
          <div><strong dir="auto">{name}</strong><small>{tr('Chat closes when this ride ends.')}</small></div>
        </div>
        <div ref={log} className="ride-chat-log" role="log" aria-label="Ride messages" tabIndex={0}
          onScroll={event => {
            const area = event.currentTarget
            atBottom.current = area.scrollHeight - area.scrollTop - area.clientHeight < 24
            if (atBottom.current && latestKey && latestKey !== readId) markRead(latestKey)
          }}>
          {!latest && <div className="ride-chat-empty">
            <strong>{ride.status === 'riding' ? 'Send a message' : 'Find each other'}</strong>
            {ride.status === 'riding' ? 'Use chat for details about this ride.' : 'Share where to meet or what to look for.'}
          </div>}
          {messages.length === 40 && <div className="ride-chat-limit">Showing the last 40 messages</div>}
          {messages.map(m => <div key={messageKey(m)} className={'ride-chat-entry' + (m.from === role ? ' ride-chat-mine' : '')}>
            <div className="ride-chat-bubble" dir="auto">{m.text}</div>
            <small>{m.from === role ? 'You' : recipient} · <time dateTime={new Date(m.at).toISOString()}>{clock.format(m.at)} PKT</time></small>
          </div>)}
        </div>
        <div className="ride-chat-replies" aria-label="Quick replies" role="group">
          {replies.map(reply => <button type="button" key={reply} disabled={busy}
            onClick={() => {setDraft(reply); input.current?.focus()}}>{reply}</button>)}
        </div>
        <form onSubmit={submit} className="ride-chat-form">
          <input ref={input} type="text" dir="auto" aria-label={tr('Message')} placeholder={tr('Write a message…')}
            autoComplete="off" spellCheck={false} enterKeyHint="send" maxLength={maxLength}
            value={draft} readOnly={sending} onChange={e => setDraft(e.target.value.replace(/[\x00-\x1f\x7f-\x9f]/g, ''))}/>
          <button type="submit" disabled={busy || !text} aria-label={tr('Send message')} title={error ? 'Retry message' : 'Send message'}>
            {sending ? <LoaderCircle className="spin" size={19}/> : error ? <RotateCw size={19}/> : <Send size={19}/>}
          </button>
        </form>
        {error && !sending && <div className="ride-chat-error" role="alert">{error}</div>}
        <div className="ride-chat-hint"><ShieldCheck size={15}/>
          <span>{tr(rider ? 'Never send your start PIN in chat.' : 'Only reply when safely parked.')}</span>
          {draft.length >= 250 && <span>{draft.length}/{maxLength}</span>}
        </div>
      </div>
    </Modal>}
  </>
}
