// Vendored from ~/g2-design-principles/src/core/palette.ts — G2 "House" design language.
//
// The G2 is a 4-bit greyscale (16-level) emissive green micro-LED display.
// Screens are authored in GREYSCALE luminance (0..255). The firmware quantizes that to
// 16 levels and emits it as green on-device — this app never colorizes in JS; it ships
// greyscale bytes (see dial.ts) and lets the panel do the green. GREEN below is kept only
// as the canonical token reference, not used in the render path.

export const LEVELS = 16
export const MAX_LEVEL = LEVELS - 1

// Canonical Even Realities OS green (#3DFA44) — reference token only. The render path
// emits greyscale; the firmware colorizes. Do NOT colorize in JS or vary hue.
export const GREEN = { r: 0x3d, g: 0xfa, b: 0x44 }

// Brightness tiers — the ONLY hierarchy lever we have (no color, no real bold/weight
// guarantee across the firmware font). Author everything against these, not raw numbers.
// Values are 0..15 levels.
//
// BRIGHTNESS FLOOR (legibility rule): anything that carries meaning — labels, units,
// values, structural dividers — must sit at MUTED or above, because the faintest
// tiers wash out over bright/busy real-world backdrops. FAINT/DIM are for pure
// decoration (scanlines, glow, reticle hairlines) that can disappear without losing
// information.
export const TIER = {
  PRIMARY: 15, // the one thing the eye should land on
  STRONG: 12,
  SECONDARY: 9,
  MUTED: 6, // brightness floor for any meaningful text
  DIM: 4, // decoration / structure that may fade outdoors
  FAINT: 2, // texture only (scanlines, faint glow)
  OFF: 0, // transparent — the real world shows through
} as const

// 0..15 level -> 0..255 greyscale luminance (what authors fill with).
export function levelToLum(level: number): number {
  return Math.round((clampLevel(level) / MAX_LEVEL) * 255)
}

// CSS greyscale color for a tier/level — author API.
export function lum(level: number): string {
  const v = levelToLum(level)
  return `rgb(${v},${v},${v})`
}

// 0..255 luminance -> nearest 0..15 level (plain quantization, no dither).
export function quantizeLum(lum255: number): number {
  return Math.round((clamp255(lum255) / 255) * MAX_LEVEL)
}

export function clampLevel(level: number): number {
  return Math.max(0, Math.min(MAX_LEVEL, Math.round(level)))
}

function clamp255(v: number): number {
  return Math.max(0, Math.min(255, v))
}
