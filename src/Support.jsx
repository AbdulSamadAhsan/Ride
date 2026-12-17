import { useEffect, useId, useRef, useState } from 'react'
import { ArrowUp, BookOpen, LoaderCircle, RotateCw, ShieldCheck, Sparkles } from 'lucide-react'
import './support.css'

const maxLength = 500
const prompts = {
  rider: ['Can I cancel for free?', 'How do I add a stop?', 'How do promo codes work?'],
  driver: ['How do I share my ETA?', 'How are fees calculated?', 'How do I collect cash?']
}

export function Support({role}) {
  return <SupportChat key={role} role={role}/>
}

// Let the dialog handle scrolling, even on small screens with long replies.
function Passage({text, kind}) {
  const id = useId()
  const body = useRef(null)
  const [expanded, setExpanded] = useState(false)
  const [clipped, setClipped] = useState(false)
  useEffect(() => {
    if (expanded) return
    const element = body.current
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [expanded, text])
  return <>
    <div ref={body} id={id} dir="auto" className={expanded ? '' : 'support-preview'}>{text}</div>
    {clipped && <button type="button" className="text-link" aria-controls={id} aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Read full ' + kind}</button>}
  </>
}

function SupportChat({role}) {
  const title = useId()
  const privacy = useId()
  const input = useRef(null)
  const active = useRef(null)
  const [draft, setDraft] = useState('')
  const [result, setResult] = useState()
  const pending = result?.mode === 'loading'
  const error = result?.mode === 'error' ? result : undefined
  const question = draft.trim()

  function cancel() {
    active.current?.abort()
    active.current = null
  }
  useEffect(() => cancel, [])

  function edit(text) {
    setDraft(text)
    if (error) setResult(undefined)
  }

  async function submit(event) {
    event.preventDefault()
    if (active.current || !question || question.length > maxLength) return
    const controller = new AbortController()
    active.current = controller
    const timer = window.setTimeout(() => controller.abort(), 16000)
    setResult({mode: 'loading', question})
    try {
      const response = await fetch('/api/support', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        body: JSON.stringify({role, question}), signal: controller.signal
      })
      const data = await response.json()
      if (active.current !== controller) return
      if (response.status >= 400 && response.status < 500 && typeof data?.error === 'string' && data.error.trim()) {
        setResult({mode: 'error', message: data.error.trim(), retry: response.status === 429})
        return
      }
      if (!response.ok || (data?.mode !== 'ai' && data?.mode !== 'guide') ||
          typeof data.answer !== 'string' || !data.answer.trim()) throw new Error()
      setResult({mode: data.mode, answer: data.answer.trim(), question})
      setDraft('')
    } catch {
      if (active.current !== controller) return
      const message = controller.signal.aborted ? 'The answer took too long.' : 'Couldn’t reach Roam support.'
      setResult({mode: 'error', message: message + ' Try again or browse the questions below.', retry: true})
    } finally {
      window.clearTimeout(timer)
      if (active.current === controller) active.current = null
    }
  }

  return <section className="support" aria-labelledby={title}>
    <div className="support-header">
      <span className="support-icon"><Sparkles size={20} aria-hidden="true"/></span>
      <div>
        <h3 id={title}>Ask Roam</h3>
        <small>{role === 'driver' ? 'Driver' : 'Rider'} support</small>
      </div>
      {(draft || result) && <button type="button" onClick={() => {
        cancel()
        setResult(undefined)
        setDraft('')
        input.current?.focus()
      }}>Clear</button>}
    </div>
    {!result && <div className="support-prompts" role="group" aria-label="Suggested questions">
      {prompts[role].map(text => <button type="button" key={text}
        onClick={() => {edit(text); input.current?.focus()}}>{text}</button>)}
    </div>}
    <div role="status" aria-atomic="true">
      {result && result.mode !== 'error' && <div className="support-log" key={result.question}>
        <div className="support-question"><Passage kind="question" text={result.question}/></div>
        <div className="support-answer">
          {result.mode === 'loading' ? <strong><LoaderCircle size={15} className="spin" aria-hidden="true"/>Looking that up…</strong> : <>
            {result.mode === 'ai'
              ? <strong><Sparkles size={15} aria-hidden="true"/>Google Gemini</strong>
              : <strong><BookOpen size={15} aria-hidden="true"/>Roam guide</strong>}
            <Passage kind="answer" text={result.answer}/>
            {result.mode === 'ai' && <small>AI can make mistakes. Check important details.</small>}
          </>}
        </div>
      </div>}
    </div>
    <form onSubmit={submit}>
      <div className="support-privacy" id={privacy}>
        <ShieldCheck size={16} aria-hidden="true"/>
        <span>For AI replies, Roam sends only your current question and role to Google Gemini. Leave out personal details, exact addresses, payment info, OTPs, PINs and keys.</span>
      </div>
      {error && <div role="alert" className="support-error">{error.message}</div>}
      <div className="support-compose">
        <textarea ref={input} aria-label="Your question" aria-describedby={privacy} rows={2}
          placeholder="Ask a question…" maxLength={maxLength} autoComplete="off" spellCheck={false}
          value={pending ? '' : draft} readOnly={pending} onChange={event => edit(event.target.value)}/>
        <button type="submit" disabled={pending || !question}>
          {error?.retry ? <>Retry <RotateCw size={16} aria-hidden="true"/></> : <>Send <ArrowUp size={17} aria-hidden="true"/></>}
        </button>
      </div>
      {!pending && draft.length >= 400 && <small className="support-count">{draft.length}/{maxLength}</small>}
    </form>
  </section>
}
