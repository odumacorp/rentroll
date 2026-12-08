import { typeTag } from './three-common'

/** The unit type label. `right` and `top` are where its right and top edges go; `flat` lays it on a floor or roof. */
export function TypeTag({ type, right, top, z, maxWidth, flat }: { type: string; right: number; top: number; z: number; maxWidth: number; flat?: boolean }) {
  if (!type) return null
  const { map, ratio } = typeTag(type)
  const w = Math.min(0.2 * ratio, maxWidth), h = w / ratio
  return (
    <mesh position={flat ? [right - w / 2, top, z - h / 2] : [right - w / 2, top - h / 2, z]} rotation={flat ? [-Math.PI / 2, 0, 0] : [0, 0, 0]}>
      <planeGeometry args={[w, h]} />
      <meshBasicMaterial map={map} toneMapped={false} />
    </mesh>
  )
}
