import { useEffect, useState } from 'react'

/** Draws a QR code in the browser (nothing is sent anywhere). Used for authenticator-app setup. */
export function QrCode({ text, size = 200, label }: { text: string; size?: number; label: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let live = true
    import('qrcode').then((Q) => Q.toDataURL(text, { width: size * 2, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#0f172a', light: '#ffffff' } })).then((u) => live && setSrc(u)).catch(() => live && setSrc(''))
    return () => { live = false }
  }, [text, size])
  return src ? <img src={src} width={size} height={size} alt={label} style={{ borderRadius: 12, border: '1px solid #e2e8f0', background: '#fff' }} /> : <div style={{ width: size, height: size }} aria-busy="true" />
}
