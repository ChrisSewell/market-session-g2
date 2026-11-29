// The one image accent per screen: an intraday sparkline with the previous close as a
// dotted baseline, plus a large mono figure (the only place a big number can live, since
// native text has one size). Rendered white-on-black to a canvas and PNG-encoded; bytes
// are cached by content key so re-pushes (after a rebuild, on FOREGROUND_ENTER) are free.

import { TIER, lum } from '../g2/palette'
import { FONT, text, sparkline, line } from '../g2/draw'

export interface AccentSpec {
  /** Big figure at the top-left, e.g. "+$1,284" or "$122.40". */
  big: string
  /** Small caption at the top-right, e.g. "TODAY" or "NVDA". */
  caption: string
  /** Series to plot, oldest first. */
  series: number[]
  /** Reference line (previous close / account value at open). */
  baseline: number
  w: number
  h: number
}

const cache = new Map<string, Uint8Array>()

function keyOf(s: AccentSpec): string {
  // Quantize the series so tiny ticks don't force a slow re-push.
  const q = s.series.map((v) => Math.round(v * 10)).join(',')
  return `${s.big}|${s.caption}|${Math.round(s.baseline * 10)}|${s.w}x${s.h}|${q}`
}

export function accentKey(s: AccentSpec): string {
  return keyOf(s)
}

export async function renderAccent(s: AccentSpec): Promise<Uint8Array> {
  const key = keyOf(s)
  const hit = cache.get(key)
  if (hit) return hit

  const canvas = document.createElement('canvas')
  canvas.width = s.w
  canvas.height = s.h
  const ctx = canvas.getContext('2d')
  if (!ctx) return new Uint8Array()
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, s.w, s.h)

  // Caption only. Live numbers stay in native text: an image refreshes at most once a
  // minute, so a number drawn here would disagree with the live banner beside it.
  text(ctx, s.caption, 4, 16, { font: FONT.sans(13, 600), level: TIER.SECONDARY, tracking: 2 })
  if (s.big) text(ctx, s.big, s.w - 4, 16, { font: FONT.sans(13, 600), level: TIER.MUTED, align: 'right', tracking: 1 })

  // Chart area.
  const top = 26
  const bottom = s.h - 6
  const series = s.series.length >= 2 ? s.series : [s.baseline, s.baseline]
  const all = [...series, s.baseline]
  const min = Math.min(...all)
  const max = Math.max(...all)
  // Pad the range so the line never sits on the frame edge.
  const span = max - min || Math.abs(max) * 0.002 || 1
  const lo = min - span * 0.08
  const hi = max + span * 0.08
  const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top)

  // Dotted previous-close baseline.
  const by = Math.round(y(s.baseline))
  for (let x = 0; x < s.w; x += 6) line(ctx, x, by, x + 2, by, TIER.MUTED, 1)

  // Sparkline: plot within [top, bottom] using the padded range (pad with the extremes).
  const scaled = series.map((v) => v)
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, top, s.w, bottom - top)
  ctx.clip()
  // sparkline() normalizes to its own min/max; feed it the padded bounds as phantom
  // endpoints by drawing into the exact sub-rect of the series' own range instead.
  const sMin = Math.min(...scaled)
  const sMax = Math.max(...scaled)
  const yTop = y(sMax)
  const yBot = y(sMin)
  sparkline(ctx, 0, yTop, s.w - 2, Math.max(2, yBot - yTop), scaled, TIER.PRIMARY, TIER.OFF)
  ctx.restore()

  // Last-value dot.
  const lx = s.w - 2
  const ly = y(series[series.length - 1])
  ctx.fillStyle = lum(TIER.PRIMARY)
  ctx.beginPath()
  ctx.arc(lx - 2, ly, 3, 0, Math.PI * 2)
  ctx.fill()

  const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, 'image/png'))
  if (!blob) return new Uint8Array()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (cache.size > 40) cache.clear()
  cache.set(key, bytes)
  return bytes
}
