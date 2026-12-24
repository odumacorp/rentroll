// The icons and colours a landlord can give a property. 'initials' shows the property's first letters instead of a picture.
export const PROPERTY_ICONS = ['initials', '🏢', '🏠', '🏡', '🏘️', '🏬', '🏪', '🏨', '🏗️', '🏛️', '🏭', '🛖', '🌳', '⭐', '🔑', '🌇']
export const PROPERTY_COLORS = ['#0f766e', '#2563eb', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#475569']

/** An icon is one of the listed emoji, 'initials', or a small uploaded picture (PNG, JPEG or WebP as a data URL; never SVG). */
export const MAX_ICON_PICTURE = 60_000
export const validIcon = (v: string) => PROPERTY_ICONS.includes(v) || (v.length <= MAX_ICON_PICTURE && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v))
