import { useState } from 'react'
export const ICONS = ['initials', '🏢', '🏠', '🏡', '🏘️', '🏬', '🏪', '🏨', '🏗️', '🏛️', '🏭', '🛖', '🌳', '⭐', '🔑', '🌇']
export const COLORS = ['#0f766e', '#2563eb', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#475569']
export const DEFAULT_COLOR = COLORS[0]

const initialsOf = (name: string) => {
  const w = name.trim().split(/\s+/).filter(Boolean)
  return ((w[0]?.[0] ?? '?') + (w.length > 1 ? w[1][0] : '')).toUpperCase()
}

/** A property's avatar: its chosen icon (or initials) on its chosen colour. */
export function BuildingIcon({ name, icon, color, size = 32 }: { name: string; icon?: string | null; color?: string | null; size?: number }) {
  if (icon?.startsWith('data:image/')) return <img src={icon} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: Math.round(size / 3.2), objectFit: 'cover', flex: 'none', background: '#e2e8f0' }} />
  const useInitials = !icon || icon === 'initials'
  return (
    <span aria-hidden style={{ width: size, height: size, borderRadius: Math.round(size / 3.2), background: color || DEFAULT_COLOR, color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: useInitials ? size * 0.4 : size * 0.58, fontWeight: 700, flex: 'none', lineHeight: 1 }}>
      {useInitials ? initialsOf(name) : icon}
    </span>
  )
}

/** Shrinks a picked image to a small square JPEG in the browser, so only a few kilobytes are stored. */
async function shrink(file: File, px = 128): Promise<string> {
  if (!/^image\/(png|jpe?g|webp|gif|heic|heif)$/i.test(file.type)) throw new Error('Choose a PNG, JPEG or WebP picture')
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('That picture could not be read. Try a PNG or JPEG.') })
  const side = Math.min(bmp.width, bmp.height)
  const c = document.createElement('canvas'); c.width = px; c.height = px
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'; g.fillRect(0, 0, px, px)
  g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, px, px) // centre crop
  return c.toDataURL('image/jpeg', 0.82)
}

export function IconPicker({ name, icon, color, onChange }: { name: string; icon: string | null; color: string | null; onChange: (v: { icon: string; icon_color: string }) => void }) {
  const cur = icon || 'initials', col = color || DEFAULT_COLOR
  const [err, setErr] = useState('')
  const upload = async (f?: File) => {
    if (!f) return
    try { setErr(''); onChange({ icon: await shrink(f), icon_color: col }) } catch (e) { setErr((e as Error).message) }
  }
  const picture = cur.startsWith('data:image/')
  return (
    <div>
      <div className="row" style={{ gap: 12, alignItems: 'center', marginBottom: 8 }}>
        <BuildingIcon name={name || 'Property'} icon={cur} color={col} size={48} />
        <span className="muted small">Shown next to the property name at the top.</span>
      </div>
      <div role="radiogroup" aria-label="Icon" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        {ICONS.map((i) => (
          <button key={i} type="button" role="radio" aria-checked={cur === i} aria-label={i === 'initials' ? 'Initials' : i} title={i === 'initials' ? 'Initials' : undefined} onClick={() => onChange({ icon: i, icon_color: col })}
            style={{ width: 40, height: 40, borderRadius: 10, border: cur === i ? '2px solid ' + col : '1px solid #cbd5e1', background: cur === i ? '#f1f5f9' : '#fff', fontSize: i === 'initials' ? 13 : 20, fontWeight: 700, cursor: 'pointer' }}>
            {i === 'initials' ? 'Aa' : i}
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
        <label className="btn sm" style={{ cursor: 'pointer' }}>
          {picture ? 'Change picture' : 'Upload your own picture'}
          <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} />
        </label>
        {picture && <button type="button" className="btn sm" onClick={() => onChange({ icon: 'initials', icon_color: col })}>Remove picture</button>}
        <span className="muted small">Cropped to a square and shrunk on your device.</span>
      </div>
      {err && <p className="error-box" role="alert">{err}</p>}
      <div role="radiogroup" aria-label="Colour" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {COLORS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={col === c} aria-label={`Colour ${c}`} onClick={() => onChange({ icon: cur, icon_color: c })}
            style={{ width: 28, height: 28, borderRadius: 999, background: c, border: col === c ? '3px solid #0f172a' : '2px solid #fff', boxShadow: '0 0 0 1px #cbd5e1', cursor: 'pointer' }} />
        ))}
      </div>
    </div>
  )
}
