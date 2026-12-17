import { useId, useLayoutEffect, useRef } from 'react'
import { X } from 'lucide-react'

export function Dialog({title,children,close,busy=false}) {
  const dialog=useRef(null)
  const label=useId()
  useLayoutEffect(()=>{
    const el=dialog.current
    const old=document.body.style.overflow
    document.body.style.overflow='hidden'
    el.showModal()
    return ()=>{el.close();document.body.style.overflow=old}
  },[])
  return <dialog ref={dialog} className="dialog" aria-labelledby={label} onCancel={e=>{e.preventDefault();if(!busy) close()}}
    onClick={e=>{if(!busy && e.target===dialog.current) close()}}>
    <div>
      <header><h2 id={label}>{title}</h2><button type="button" aria-label="Close" className="icon" disabled={busy} onClick={close}><X size={19}/></button></header>
      <div className="dialog-content">{children}</div>
    </div>
  </dialog>
}
