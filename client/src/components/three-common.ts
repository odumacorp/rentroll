import * as THREE from 'three'
import type { UnitStatus } from '../types'

export type WallMode = 'full' | 'low' | 'off'
export const WALL_MODES: WallMode[] = ['full', 'low', 'off']
export const FH = 1.55 // floor height used by the realistic templates

const cache = new Map<string, THREE.Texture>()

function canvasTex(key: string, w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, rx = 1, ry = 1): THREE.Texture {
  const k = `${key}|${rx.toFixed(2)}|${ry.toFixed(2)}`
  const hit = cache.get(k)
  if (hit) return hit
  const c = document.createElement('canvas'); c.width = w; c.height = h
  draw(c.getContext('2d')!)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(rx, ry)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  cache.set(k, t)
  return t
}

export const brickTexture = (rx: number, ry: number) => canvasTex('brick', 128, 128, (g) => {
  g.fillStyle = '#d9cfc4'; g.fillRect(0, 0, 128, 128) // mortar
  const rows = 8, bh = 128 / rows
  for (let r = 0; r < rows; r++) {
    const off = r % 2 ? 16 : 0
    for (let x = -32; x < 160; x += 32) {
      const sh = 150 + ((x * 7 + r * 13) % 40)
      g.fillStyle = `rgb(${sh + 20}, ${Math.round(sh * 0.38)}, ${Math.round(sh * 0.26)})`
      g.fillRect(x + off + 1.5, r * bh + 1.5, 29, bh - 3)
    }
  }
}, rx, ry)

export const slatTexture = (rx: number, ry: number) => canvasTex('slat', 64, 64, (g) => {
  g.fillStyle = '#4a2c1d'; g.fillRect(0, 0, 64, 64)
  for (let y = 0; y < 64; y += 8) { g.fillStyle = '#8a5a3c'; g.fillRect(0, y + 1, 64, 5) }
}, rx, ry)

export const paverTexture = (rx: number, ry: number) => canvasTex('paver', 64, 64, (g) => {
  g.fillStyle = '#b8b2a7'; g.fillRect(0, 0, 64, 64)
  g.strokeStyle = '#a39d92'; g.lineWidth = 2
  for (let i = 0; i <= 64; i += 16) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 64); g.moveTo(0, i); g.lineTo(64, i); g.stroke() }
}, rx, ry)

export function labelTexture(label: string, sub: string, dark: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 256; c.height = 128
  const g = c.getContext('2d')!
  g.fillStyle = dark ? 'rgba(15,23,42,.9)' : 'rgba(255,255,255,.97)'
  g.textAlign = 'center'
  g.font = '700 62px system-ui, sans-serif'
  g.fillText(label, 128, sub ? 66 : 80)
  if (sub) { g.font = '500 26px system-ui, sans-serif'; g.fillText(sub.length > 15 ? sub.slice(0, 14) + '…' : sub, 128, 106) }
  const t = new THREE.CanvasTexture(c)
  t.anisotropy = 4
  return t
}

export const isDarkText = (s: UnitStatus) => s === 'occupied_billed' || s === 'vacant'
