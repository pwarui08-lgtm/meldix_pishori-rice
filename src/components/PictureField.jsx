import { useRef, useState } from 'react'

const MAX_SIDE = 1000 // longest edge in pixels; plenty sharp for a product card, small enough for mobile data
const QUALITY = 0.85
const MAX_BYTES = 2 * 1024 * 1024 // same limit the server enforces

/** Shrinks a chosen photo and turns it into a JPEG. Also removes camera details such as GPS location. */
async function preparePicture(file) {
  if (!file.type.startsWith('image/')) throw new Error('Please choose a picture file (JPG, PNG or WebP).')
  let bitmap
  try {
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
      bitmap = await createImageBitmap(file) // some browsers reject the option; the picture itself may be fine
    }
  } catch {
    throw new Error('This picture could not be read. Please choose a JPG, PNG or WebP picture.')
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d')
  context.fillStyle = '#ffffff' // JPEG has no see-through areas; without this they turn black
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close?.()
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
  if (!blob) throw new Error('This picture could not be prepared. Please try another one.')
  if (blob.size > MAX_BYTES) throw new Error('This picture is still too large. Please choose a smaller one.')
  return blob
}

/**
 * Picture chooser for a product: pick one of the built-in pictures or upload your own.
 * `upload(blob)` must send the picture to the server and return its path.
 * Choosing or uploading only changes the draft; the product is saved with its own Save button.
 * The 'uploaded' note is hidden once the value changes (for example when the add-product form resets).
 */
export default function PictureField({ value, onChange, upload, presets }) {
  const fileInput = useRef(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const isPreset = presets.some(([path]) => path === value)

  async function handleFile(event) {
    const file = event.target.files?.[0]
    event.target.value = '' // lets the same file be chosen again later
    if (!file) return
    setBusy(true)
    setNotice(null)
    try {
      const path = await upload(await preparePicture(file))
      onChange(path)
      setNotice({ type: 'ok', path, text: 'Picture uploaded.' })
    } catch (error) {
      setNotice({ type: 'error', text: error.message || 'Could not upload the picture.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="picture-field">
      <span>Picture</span>
      <select value={value} onChange={(e) => { setNotice(null); onChange(e.target.value) }}>
        {!isPreset && <option value={value}>Custom picture</option>}
        {presets.map(([path, label]) => <option key={path} value={path}>{label}</option>)}
      </select>
      <button type="button" disabled={busy} onClick={() => fileInput.current?.click()}>
        {busy ? 'UPLOADING…' : 'UPLOAD YOUR OWN PICTURE'}
      </button>
      <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={handleFile} />
      {notice && (notice.type === 'error' || notice.path === value) && <small role="status" className={notice.type === 'ok' ? 'notice-ok' : 'notice-error'}>{notice.text}</small>}
    </div>
  )
}
