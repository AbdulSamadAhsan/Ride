import { useRef, useState } from 'react'
import { ChevronDown, Download, LockKeyhole, UnlockKeyhole } from 'lucide-react'
import './history-access.css'

const encoder = new TextEncoder()
const validToken = (value) => /^[a-f0-9]{64}$/.test(value)
const saltSize = 16
const ivSize = 12
const tagSize = 16
const tokenSize = 64

// Version 1 layout: authenticated header, random salt, random IV, encrypted token and tag.
// The version fixes the KDF parameters so a file can't request unbounded work.
function headerFor(role) {
  return encoder.encode('ROAM-HISTORY/1/' + role + '\n')
}

async function passwordKey(password, salt) {
  const bytes = encoder.encode(password)
  try {
    const material = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey'])
    return await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    )
  } finally {
    bytes.fill(0)
  }
}

async function encryptKey(role, token, password) {
  const header = headerFor(role)
  const salt = crypto.getRandomValues(new Uint8Array(saltSize))
  const iv = crypto.getRandomValues(new Uint8Array(ivSize))
  const key = await passwordKey(password, salt)
  const plaintext = encoder.encode(token)
  try {
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: header, tagLength: tagSize * 8 }, key, plaintext,
    )
    return new Blob([header, salt, iv, ciphertext], { type: 'application/octet-stream' })
  } finally {
    plaintext.fill(0)
  }
}

async function decryptKey(role, file, password) {
  const header = headerFor(role)
  const start = header.length + saltSize + ivSize
  if (file.size !== start + tokenSize + tagSize) return null
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!header.every((byte, i) => byte === bytes[i])) return null
  const salt = bytes.subarray(header.length, header.length + saltSize)
  const iv = bytes.subarray(header.length + saltSize, start)
  const key = await passwordKey(password, salt)
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: header, tagLength: tagSize * 8 }, key, bytes.subarray(start),
  ))
  try {
    const token = new TextDecoder().decode(plaintext)
    return validToken(token) ? token : null
  } finally {
    plaintext.fill(0)
  }
}

function download(blob, role) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = 'roam-' + role + '-history.roam'
  link.href = url
  try {
    link.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

function AccessForm({ role, token, onOpen }) {
  const [saving, setSaving] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)

  function mode(save) {
    setSaving(save)
    setError('')
    setReady(false)
  }

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const password = String(fields.get('password') ?? '')
    const selected = fields.get('file')
    form.reset()
    setReady(false)
    setError('')
    if (saving) {
      if (!validToken(token)) return setError('History access is unavailable in this browser.')
      if (password.trim().length < 12) return setError('Choose a password with at least 12 characters.')
      if (password !== fields.get('confirm')) return setError('The passwords did not match. Please enter both again.')
    } else if (!(selected instanceof File) || !selected.size) {
      return setError('Select the encrypted key file from your other device.')
    }

    setBusy(true)
    try {
      if (saving) {
        const encrypted = await encryptKey(role, token, password)
        if (!form.isConnected) return
        download(encrypted, role)
        setReady(true)
      } else if (selected instanceof File) {
        const recovered = await decryptKey(role, selected, password)
        if (!form.isConnected) return
        if (!recovered) return setError('Choose a valid Roam ' + role + ' history key file.')
        const details = form.closest('details')
        if (details) details.open = false
        onOpen(recovered)
      }
    } catch {
      setError(saving ? 'Could not create the encrypted key. Please try again.'
        : 'Could not open the key. Check the file and password, then try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!globalThis.crypto?.subtle) {
    return <p role="alert" className="error">Open Roam over HTTPS in a browser that supports encryption.</p>
  }

  return <div className="ha-panel">
    <div role="group" aria-label="History access" className="ha-switch">
      <button type="button" aria-pressed={saving} disabled={busy} onClick={() => mode(true)}>Save key</button>
      <button type="button" aria-pressed={!saving} disabled={busy} onClick={() => mode(false)}>Open key</button>
    </div>
    <p>{saving
      ? 'Save an encrypted key for this ' + role + ' history. On your other device, choose Open key and select the file.'
      : 'Open a key from your other device. This view won’t replace your local history.'}
    </p>
    <form key={String(saving)} method="dialog" onSubmit={submit} autoComplete="off" aria-busy={busy}>
      {!saving && <label>History key file
        <input type="file" name="file" accept=".roam" required disabled={busy}/>
      </label>}
      <label>File password
        <input type="password" name="password" required disabled={busy} autoComplete="new-password"
          minLength={saving ? 12 : 1} maxLength={256} placeholder={saving ? 'At least 12 characters' : 'Enter your file password'}/>
      </label>
      {saving && <label>Confirm password
        <input type="password" name="confirm" required disabled={busy} autoComplete="new-password" maxLength={256}/>
      </label>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>
        {saving ? <Download size={17} aria-hidden/> : <UnlockKeyhole size={17} aria-hidden/>}
        {busy ? 'Working…' : saving ? 'Download encrypted key' : 'Open history'}
      </button>
      {ready && <p role="status">Download started. The key file contains no ride details.</p>}
    </form>
    <p>Keep the file and password private and separate. Roam can’t recover a lost password.</p>
  </div>
}

export function HistoryAccess(props) {
  const [open, setOpen] = useState(false)
  return <details className="ha-access" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><LockKeyhole size={17} aria-hidden/>Access on another device<ChevronDown size={17} aria-hidden/></summary>
    {open && <AccessForm key={props.role} {...props}/>}
  </details>
}

// One-time migration for drivers who saved an encrypted history file before
// accounts existed. Only the high-entropy identity goes to registration.
export function LegacyDriverKey({onChange}) {
  const file=useRef(null)
  const password=useRef(null)
  const [busy,setBusy]=useState(false)
  const [ready,setReady]=useState(false)
  const [error,setError]=useState('')
  async function open() {
    const selected=file.current?.files?.[0]
    const input=password.current
    if (!selected || !input?.value) return setError('Choose a file and enter its file password.')
    setBusy(true)
    setError('')
    try {
      const token=await decryptKey('driver',selected,input.value)
      if(!input.isConnected) return
      if(!token) throw new Error()
      onChange(token)
      setReady(true)
    } catch {
      setError('Couldn’t open the driver history file. Check the file and password.')
    } finally {
      input.value=''
      setBusy(false)
    }
  }
  return <details className="ha-access">
    <summary><LockKeyhole size={16}/>Import old ride history<ChevronDown size={15}/></summary>
    <div className="ha-panel">
      {ready?<><p role="status">History ready to link when you register.</p>
        <button type="button" className="secondary" onClick={()=>{setReady(false);onChange(undefined)}}>Remove file</button>
      </>:<>
        <p>Only for drivers moving to another device with a previously saved .roam file. Your file password stays on this device.</p>
        <label>Driver history file<input type="file" ref={file} accept=".roam" disabled={busy}/></label>
        <label>File password<input ref={password} type="password" autoComplete="off" maxLength={256} disabled={busy}
          onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void open()}}}/></label>
        <button type="button" className="secondary" disabled={busy} onClick={open}>{busy?'Opening…':'Open history file'}</button>
        {error&&<p className="error" role="alert">{error}</p>}
      </>}
    </div>
  </details>
}
