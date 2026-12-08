/** Typical floor area in m² by unit type, used until the owner enters real measurements. */
const TYPICAL: Record<string, number> = { bedsitter: 18, studio: 24, '1br': 40, '2br': 65, '3br': 90, '4br': 120, shop: 30, office: 30, store: 12 }
export const typicalArea = (type: string) => TYPICAL[type.trim().toLowerCase()] ?? 40

type Sized = { type: string; size_sqm?: number | null; width_m?: number | null; length_m?: number | null }

/** Measured width × length first, then the entered area, then the typical area for the type. */
export const unitArea = (u: Sized) => (u.width_m && u.length_m ? u.width_m * u.length_m : u.size_sqm || typicalArea(u.type))

/** How wide the unit's front is drawn in 3D. Without a measured width, assume it is about 8 m deep. */
export const drawnWidth = (u: Sized) => Math.min(6.5, Math.max(1.4, (u.width_m || unitArea(u) / 8) * 0.52))
