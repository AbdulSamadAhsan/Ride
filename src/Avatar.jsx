import { useId, useRef, useState } from 'react'
import { Camera, UserRound } from 'lucide-react'
import './avatar.css'

export function Avatar({name, photo, size = 40}) {
  const [broken, setBroken] = useState()
  const words = name.trim().split(/\s+/)
  const initials = (words.length > 1 ? [words[0], words.at(-1)] : words)
    .map(word => Array.from(word.toUpperCase())[0]).join('')
  const src = photo && photo !== broken && photo.length < 100000 &&
    /^data:image\/(jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(photo) ? photo : ''
  return <span className="roam-avatar" aria-hidden="true" style={{width:size, height:size, flex:'none', fontSize:size * .39}}>
    {src ? <img src={src} alt="" onError={()=>setBroken(src)}/> :
      initials || <UserRound size={size * .52}/>}
  </span>
}

async function thumbnail(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error('Choose a photo no larger than 5 MB.')
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const matches = (type, ...prefix) =>
    file.type === type && prefix.every((byte, index) => header[index] === byte)
  if (!matches('image/jpeg', 0xff, 0xd8, 0xff) &&
      !matches('image/png', 137, 80, 78, 71, 13, 10, 26, 10) &&
      !(matches('image/webp', 82, 73, 70, 70) && String.fromCharCode(...header.slice(8)) === 'WEBP')) {
    throw new Error('Choose a JPG, PNG or WebP photo.')
  }
  // Keep only the cropped pixels. Discard the original file and its metadata.
  const bitmap = await createImageBitmap(file)
  try {
    const {width, height} = bitmap
    const side = Math.min(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 160
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Couldn’t process this photo.')
    ctx.fillStyle = '#fff3ce'
    ctx.fillRect(0, 0, 160, 160)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, (width - side) / 2, (height - side) / 2, side, side, 0, 0, 160, 160)
    return canvas.toDataURL('image/jpeg', .85)
  } finally {
    bitmap.close()
  }
}

export function PhotoPicker({name, photo, onChange, onBusy}) {
  const input = useRef(null)
  const hint = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function choose(file) {
    setError('')
    setBusy(true)
    onBusy(true)
    try {
      const result = await thumbnail(file)
      if (input.current) onChange(result)
    } catch (reason) {
      setError(reason instanceof Error && !(reason instanceof DOMException)
        ? reason.message : 'Couldn’t read this photo. Try another image.')
    } finally {
      setBusy(false)
      if (input.current) onBusy(false)
    }
  }

  return <div>
    <div className="roam-photo-row">
      <Avatar name={name} photo={photo} size={64}/>
      <div>
        <input hidden ref={input} type="file" accept="image/jpeg,image/png,image/webp"
          aria-label="Profile photo" onChange={event=>{
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void choose(file)
          }}/>
        <div className="roam-photo-actions">
          <button type="button" aria-describedby={hint} disabled={busy} onClick={()=>input.current?.click()}>
            <Camera aria-hidden size={17}/>{busy ? 'Preparing…' : photo ? 'Change photo' : 'Add photo'}
          </button>
          {photo && <button type="button" disabled={busy} aria-label="Remove photo"
            onClick={()=>{setError(''); onChange('')}}>Remove</button>}
        </div>
        <small id={hint}>JPG, PNG or WebP · Up to 5 MB</small>
      </div>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
  </div>
}
