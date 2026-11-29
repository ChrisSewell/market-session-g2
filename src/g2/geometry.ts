// Vendored from ~/g2-design-principles/src/core/geometry.ts — G2 display geometry.
// Single source of truth.

export const WIDTH = 576
export const HEIGHT = 288

// Browser preview upscaling (the device is tiny; we draw it big to judge design).
export const PREVIEW_SCALE = 2

// A comfortable inset to keep content off the extreme edges of the field of view.
// Not a hard SDK limit — a design convention for HUD legibility.
export const SAFE = 20

// Native text-container line height, for reference when mixing with the text path.
export const TEXT_LINE_HEIGHT = 27

export const CENTER_X = WIDTH / 2
export const CENTER_Y = HEIGHT / 2
