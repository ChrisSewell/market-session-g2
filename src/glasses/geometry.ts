// Layout for every screen. 576×288, fixed 27 px firmware line height. Every text box's
// inner height = h − 2·(pad + border) ≥ lines × 27, so the firmware never paints a
// scrollbar. All width maths goes through pretext (measure, don't count characters).

import { getTextWidth } from '@evenrealities/pretext'

export const WIDTH = 576
export const HEIGHT = 288
export const LINE_H = 27

export const BORDER_W = 2
export const RADIUS = 6
export const PAD = 8

/** Height for a borderless box of `lines` lines with padding `pad` (+2 px slack). */
export const hFor = (lines: number, pad: number, border = 0) => lines * LINE_H + 2 * (pad + border) + 2

// — Header: title (left, STRONG border) + status (right, SECONDARY border) —
export const TITLE = { x: 12, y: 6, w: 372, h: 40, pad: 4 }
export const STATUS = { x: 392, y: 6, w: 172, h: 40, pad: 4 }

// — Home: P&L banner + facts on the left, the account sparkline accent on the right —
export const HOME = {
  banner: { x: 12, y: 54, w: 276, h: 46, pad: 6 },
  frame: { x: 12, y: 104, w: 276, h: 136, pad: 8 },
  label: { x: 20, y: 108, w: 108, h: hFor(3, 4), pad: 4 },
  value: { x: 130, y: 108, w: 158, h: hFor(3, 4), pad: 4 },
  accent: { x: 300, y: 56, w: 264, h: 144 },
  footer: { x: 12, y: 246, w: 552, h: 36, pad: 4 },
}

// — Positions: hand-rolled rows (caret | symbol | day % | day P&L), fixed-x columns —
export const ROWS = 5
const ROW_Y = 58
export const POS = {
  frame: { x: 12, y: 50, w: 552, h: hFor(ROWS, 8, BORDER_W) + 4, pad: 8 },
  caret: { x: 22, y: ROW_Y, w: 30, h: hFor(ROWS, 4), pad: 4 },
  sym: { x: 52, y: ROW_Y, w: 150, h: hFor(ROWS, 4), pad: 4 },
  chg: { x: 206, y: ROW_Y, w: 150, h: hFor(ROWS, 4), pad: 4 },
  pnl: { x: 360, y: ROW_Y, w: 196, h: hFor(ROWS, 4), pad: 4 },
  footer: { x: 12, y: 222, w: 552, h: 36, pad: 4 },
}

// — Detail: price banner + 4 facts on the left, the stock's intraday accent right —
export const DETAIL = {
  banner: { x: 12, y: 54, w: 276, h: 46, pad: 6 },
  frame: { x: 12, y: 104, w: 276, h: 136, pad: 8 },
  label: { x: 20, y: 106, w: 108, h: hFor(4, 4), pad: 4 },
  value: { x: 130, y: 106, w: 158, h: hFor(4, 4), pad: 4 },
  accent: { x: 300, y: 56, w: 264, h: 144 },
  footer: { x: 12, y: 246, w: 552, h: 36, pad: 4 },
}

// — Actions: one native list —
export const ACTIONS = {
  list: { x: 12, y: 54, w: 552, h: 228, pad: 6 }, // 5 rows without scrolling
  footer: { x: 12, y: 246, w: 552, h: 36, pad: 4 },
}

// — Amount picker: one bordered box per digit (focused one outlined), info below —
export const AMOUNT = {
  digitW: 36,
  digitGap: 16,
  digitY: 70,
  digitH: 50,
  digitPad: 8,
  info: { x: 12, y: 140, w: 552, h: hFor(3, 8), pad: 8 },
}

// — Why: one bordered body (capture) —
export const WHY = {
  body: { x: 12, y: 54, w: 552, h: hFor(5, 12, BORDER_W), pad: 12 },
}

// — Confirm: full-width order banner + 4 facts + the press/cancel footer —
export const CONFIRM = {
  banner: { x: 12, y: 54, w: 552, h: 46, pad: 6 },
  frame: { x: 12, y: 104, w: 552, h: 136, pad: 8 },
  label: { x: 20, y: 106, w: 150, h: hFor(4, 4), pad: 4 },
  value: { x: 172, y: 106, w: 384, h: hFor(4, 4), pad: 4 },
  footer: { x: 12, y: 246, w: 552, h: 36, pad: 4 },
}

// — Full-screen message (loading / empty / error / result) —
export const MESSAGE = { x: 0, y: 0, w: WIDTH, h: HEIGHT, pad: 20 }

// — pretext helpers —
const ELLIPSIS = '…'
const ELLIPSIS_PX = getTextWidth(ELLIPSIS)

export function innerWidth(box: { w: number; pad: number }, border = 0): number {
  return box.w - 2 * box.pad - 2 * border
}

export function pxTruncate(text: string, maxPx: number): string {
  if (getTextWidth(text) <= maxPx) return text
  if (maxPx <= ELLIPSIS_PX) return ELLIPSIS
  const budget = maxPx - ELLIPSIS_PX
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (getTextWidth(text.slice(0, mid)) <= budget) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo).trimEnd() + ELLIPSIS
}

/** Truncate each line of a multi-line column to the box's inner width. */
export function fitLines(lines: string[], box: { w: number; pad: number }, border = 0): string {
  const w = innerWidth(box, border)
  return lines.map((l) => pxTruncate(l, w)).join('\n')
}

/** Word-wrap text to `maxPx` per line (pretext widths), at most `maxLines`; the last line gets "…" if cut. */
export function wrapLines(text: string, maxPx: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let cur = ''
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i]
    if (getTextWidth(next) <= maxPx) {
      cur = next
      continue
    }
    if (cur) lines.push(cur)
    cur = words[i]
    if (lines.length === maxLines) {
      lines[maxLines - 1] = pxTruncate(`${lines[maxLines - 1]} ${words.slice(i).join(' ')}`, maxPx)
      return lines
    }
  }
  if (cur) lines.push(cur)
  if (lines.length > maxLines) {
    const rest = lines.slice(maxLines - 1).join(' ')
    lines.length = maxLines - 1
    lines.push(pxTruncate(rest, maxPx))
  }
  return lines.map((l) => pxTruncate(l, maxPx))
}
