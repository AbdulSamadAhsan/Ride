import {useEffect,useId,useRef,useState} from 'react'
import {Eye,EyeOff} from 'lucide-react'
import './password-field.css'

// Keep only visibility in React state. Password values stay in the original input.
export function usePasswordVisibility() {
  const [visible,setVisible]=useState(false)
  useEffect(()=>{
    if(!visible)return
    const hide=()=>setVisible(false)
    const change=()=>{if(document.hidden)hide()}
    document.addEventListener('visibilitychange',change)
    window.addEventListener('pagehide',hide)
    return ()=>{
      document.removeEventListener('visibilitychange',change)
      window.removeEventListener('pagehide',hide)
    }
  },[visible])
  return [visible,setVisible]
}

export function PasswordField({label,busy=false,...props}) {
  const id=useId()
  const row=useRef(null)
  const [visible,setVisible]=usePasswordVisibility()
  const locked=busy||props.disabled||props.readOnly
  useEffect(()=>{
    if(!visible)return
    const form=row.current.closest('form')
    const details=row.current.closest('details')
    const hide=()=>setVisible(false)
    const close=()=>{if(!details.open)hide()}
    if(locked)hide()
    form?.addEventListener('submit',hide)
    form?.addEventListener('reset',hide)
    details?.addEventListener('toggle',close)
    return ()=>{
      form?.removeEventListener('submit',hide)
      form?.removeEventListener('reset',hide)
      details?.removeEventListener('toggle',close)
    }
  },[visible,locked])
  const revealed=visible&&!locked
  const action=(revealed?'Hide ':'Show ')+(label.startsWith('Confirm ')?'password confirmation':label.toLowerCase())
  return <div className="pw-field">
    <label htmlFor={id}>{label}</label>
    <div className="pw-control" ref={row}>
      <input {...props} type={revealed?'text':'password'} id={id} data-password-field=""
        autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
      <button type="button" aria-label={action} title={action} aria-controls={id} disabled={!!locked}
        onMouseDown={e=>e.preventDefault()} onClick={()=>setVisible(!visible)}>
        {revealed?<EyeOff size={19} aria-hidden/>:<Eye size={19} aria-hidden/>}
      </button>
    </div>
  </div>
}
