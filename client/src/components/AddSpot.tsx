import { useState } from 'react'
import * as THREE from 'three'

let plus: THREE.CanvasTexture | null = null
function plusTexture() {
  if (plus) return plus
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  g.fillStyle = '#0f766e'; g.beginPath(); g.arc(64, 64, 58, 0, Math.PI * 2); g.fill()
  g.strokeStyle = '#fff'; g.lineWidth = 8; g.stroke()
  g.lineWidth = 14; g.lineCap = 'round'; g.beginPath(); g.moveTo(36, 64); g.lineTo(92, 64); g.moveTo(64, 36); g.lineTo(64, 92); g.stroke()
  plus = new THREE.CanvasTexture(c)
  plus.colorSpace = THREE.SRGBColorSpace
  return plus
}

/** The "+" on a blank spot. `size` draws a faint outline of the space; leave it out for the button alone. */
export function AddSpot({ position, size, onAdd }: { position: [number, number, number]; size?: [number, number, number]; onAdd: () => void }) {
  const [hover, setHover] = useState(false)
  return (
    <group
      position={position}
      onClick={(e) => { e.stopPropagation(); onAdd() }}
      onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer' }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = '' }}
    >
      {size && <mesh><boxGeometry args={size} /><meshBasicMaterial color="#0f766e" transparent opacity={hover ? 0.22 : 0.07} depthWrite={false} /></mesh>}
      <sprite position={[0, 0, size ? size[2] / 2 + 0.2 : 0]} scale={hover ? 1.25 : 1}>
        <spriteMaterial map={plusTexture()} toneMapped={false} />
      </sprite>
    </group>
  )
}
