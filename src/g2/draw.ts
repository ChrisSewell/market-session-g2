// Vendored from ~/g2-design-principles/src/core/draw.ts.
//
// Greyscale-aware drawing helpers. Authors think in LEVELS (0..15 brightness),
// never in green or alpha. One hard truth baked in: this display is EMISSIVE and
// transparent — you can only ADD light, never subtract it. So there are no drop
// shadows here, only glow. Depth comes from light, not dark.

import { levelToLum, lum, TIER } from './palette'

export const FONT = {
  sans: (size: number, weight = 400) =>
    `${weight} ${size}px 'Helvetica Neue', Arial, sans-serif`,
  condensed: (size: number, weight = 400) =>
    `${weight} ${size}px 'Arial Narrow', 'Helvetica Neue', sans-serif`,
  mono: (size: number, weight = 400) =>
    `${weight} ${size}px ui-monospace, 'SF Mono', Menlo, monospace`,
}

export interface TextOpts {
  font?: string
  level?: number
  align?: CanvasTextAlign
  baseline?: CanvasTextBaseline
  tracking?: number // letter-spacing in px
}

export function text(
  ctx: CanvasRenderingContext2D,
  str: string,
  x: number,
  y: number,
  o: TextOpts = {},
): void {
  ctx.save()
  if (o.font) ctx.font = o.font
  ctx.fillStyle = lum(o.level ?? 15)
  ctx.textAlign = o.align ?? 'left'
  ctx.textBaseline = o.baseline ?? 'alphabetic'
  ;(ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${o.tracking ?? 0}px`
  ctx.fillText(str, x, y)
  ctx.restore()
}

export function measure(ctx: CanvasRenderingContext2D, str: string, font: string, tracking = 0): number {
  ctx.save()
  ctx.font = font
  ;(ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${tracking}px`
  const w = ctx.measureText(str).width
  ctx.restore()
  return w
}

type Stop = [offset: number, level: number]

export function vGrad(ctx: CanvasRenderingContext2D, top: number, bottom: number, stops: Stop[]) {
  const g = ctx.createLinearGradient(0, top, 0, bottom)
  for (const [off, lv] of stops) {
    const v = levelToLum(lv)
    g.addColorStop(off, `rgb(${v},${v},${v})`)
  }
  return g
}

export function hGrad(ctx: CanvasRenderingContext2D, left: number, right: number, stops: Stop[]) {
  const g = ctx.createLinearGradient(left, 0, right, 0)
  for (const [off, lv] of stops) {
    const v = levelToLum(lv)
    g.addColorStop(off, `rgb(${v},${v},${v})`)
  }
  return g
}

export function line(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  level: number,
  width = 2,
): void {
  ctx.save()
  ctx.strokeStyle = lum(level)
  ctx.lineWidth = width
  ctx.lineCap = 'butt'
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.stroke()
  ctx.restore()
}

export function strokeRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  level: number,
  width = 2,
): void {
  ctx.save()
  ctx.strokeStyle = lum(level)
  ctx.lineWidth = width
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
  ctx.stroke()
  ctx.restore()
}

// Emissive glow: radial bloom, brightest at center -> 0 at edge. The signature
// move for "leveraging 16 greys" — only looks smooth with dithering on.
export function glow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  peakLevel: number,
): void {
  const v = levelToLum(peakLevel)
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius)
  g.addColorStop(0, `rgb(${v},${v},${v})`)
  g.addColorStop(1, 'rgb(0,0,0)')
  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

// Arc with a brightness sweep along its length. levelFn(t) returns 0..15 for t in 0..1.
export function arcSweep(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  a0: number,
  a1: number,
  width: number,
  levelFn: (t: number) => number,
  segments = 120,
): void {
  ctx.save()
  ctx.lineWidth = width
  ctx.lineCap = 'butt'
  for (let i = 0; i < segments; i++) {
    const t0 = i / segments
    const t1 = (i + 1) / segments
    const ang0 = a0 + (a1 - a0) * t0
    const ang1 = a0 + (a1 - a0) * t1
    ctx.strokeStyle = lum(levelFn((t0 + t1) / 2))
    ctx.beginPath()
    ctx.arc(cx, cy, r, ang0, ang1)
    ctx.stroke()
  }
  ctx.restore()
}

// Radial tick ring (instrument dial). activeFrac lights ticks up to that fraction.
export function tickRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  a0: number,
  a1: number,
  count: number,
  activeFrac: number,
  onLevel: number,
  offLevel: number,
): void {
  ctx.save()
  ctx.lineWidth = 2
  for (let i = 0; i <= count; i++) {
    const t = i / count
    const a = a0 + (a1 - a0) * t
    const on = t <= activeFrac
    ctx.strokeStyle = lum(on ? onLevel : offLevel)
    const ri = on ? rInner : rInner + (rOuter - rInner) * 0.4
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(a) * ri, cy + Math.sin(a) * ri)
    ctx.lineTo(cx + Math.cos(a) * rOuter, cy + Math.sin(a) * rOuter)
    ctx.stroke()
  }
  ctx.restore()
}

// L-shaped corner brackets framing a rect — the HUD "reticle" motif.
export function cornerBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  len: number,
  level: number,
  width = 2,
): void {
  const corners: [number, number, number, number][] = [
    [x, y, 1, 1],
    [x + w, y, -1, 1],
    [x, y + h, 1, -1],
    [x + w, y + h, -1, -1],
  ]
  for (const [px, py, sx, sy] of corners) {
    line(ctx, px, py, px + len * sx, py, level, width)
    line(ctx, px, py, px, py + len * sy, level, width)
  }
}

// Block-character-free progress bar drawn as geometry (crisper than glyphs).
export function bar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  frac: number,
  fillLevel: number,
  trackLevel: number,
): void {
  ctx.save()
  ctx.fillStyle = lum(trackLevel)
  ctx.fillRect(x, y, w, h)
  const fw = w * Math.max(0, Math.min(1, frac))
  ctx.fillStyle = hGrad(ctx, x, x + fw, [
    [0, Math.max(2, fillLevel - 7)],
    [1, fillLevel],
  ])
  ctx.fillRect(x, y, fw, h)
  ctx.restore()
}

export function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, level: number): void {
  ctx.save()
  ctx.fillStyle = lum(level)
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

export type Dir = 'up' | 'down' | 'left' | 'right'

export function triangle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  dir: Dir,
  level: number,
): void {
  const h = size
  ctx.save()
  ctx.fillStyle = lum(level)
  ctx.beginPath()
  if (dir === 'right') {
    ctx.moveTo(cx - h / 2, cy - h)
    ctx.lineTo(cx + h / 2, cy)
    ctx.lineTo(cx - h / 2, cy + h)
  } else if (dir === 'left') {
    ctx.moveTo(cx + h / 2, cy - h)
    ctx.lineTo(cx - h / 2, cy)
    ctx.lineTo(cx + h / 2, cy + h)
  } else if (dir === 'up') {
    ctx.moveTo(cx - h, cy + h / 2)
    ctx.lineTo(cx, cy - h / 2)
    ctx.lineTo(cx + h, cy + h / 2)
  } else {
    ctx.moveTo(cx - h, cy - h / 2)
    ctx.lineTo(cx, cy + h / 2)
    ctx.lineTo(cx + h, cy - h / 2)
  }
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

// Greedy word-wrap against a PIXEL budget (measure, don't count chars).
export function wrapText(
  ctx: CanvasRenderingContext2D,
  str: string,
  maxWidth: number,
  font: string,
  tracking = 0,
): string[] {
  ctx.save()
  ctx.font = font
  ;(ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${tracking}px`
  const words = str.split(' ')
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w
    if (ctx.measureText(t).width <= maxWidth) cur = t
    else {
      if (cur) lines.push(cur)
      cur = w
    }
  }
  if (cur) lines.push(cur)
  ctx.restore()
  return lines
}

// Area sparkline with a luminance gradient fill + bright top stroke.
// A second under-used greyscale move: depth from a tonal gradient, not a flat line.
export function sparkline(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  values: number[],
  topLevel: number,
  baseLevel: number = TIER.FAINT,
): void {
  if (values.length < 2) return
  const max = Math.max(...values)
  const min = Math.min(...values)
  const range = max - min || 1
  const px = (i: number) => x + (i / (values.length - 1)) * w
  const py = (v: number) => y + h - ((v - min) / range) * h
  ctx.save()
  ctx.fillStyle = vGrad(ctx, y, y + h, [
    [0, topLevel],
    [1, baseLevel],
  ])
  ctx.beginPath()
  ctx.moveTo(px(0), y + h)
  values.forEach((v, i) => ctx.lineTo(px(i), py(v)))
  ctx.lineTo(px(values.length - 1), y + h)
  ctx.closePath()
  ctx.fill()
  ctx.strokeStyle = lum(topLevel)
  ctx.lineWidth = 2
  ctx.beginPath()
  values.forEach((v, i) => (i ? ctx.lineTo(px(i), py(v)) : ctx.moveTo(px(i), py(v))))
  ctx.stroke()
  ctx.restore()
}
