// Number formatting for the glasses. Every glyph used here is in the firmware font
// (checked with pretext getAdvW): − (U+2212) ▲ ▼ · $ %. One missing glyph blanks the
// whole line on device, so add new glyphs to scripts/check.mts before using them.

const MINUS = '−'

function grouped(n: number, decimals: number): string {
  return Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

/** $1,234.56 (no sign). Large values drop cents so columns stay short. */
export function money(n: number, opts: { cents?: boolean } = {}): string {
  const cents = opts.cents ?? Math.abs(n) < 10_000
  n = Number(n.toFixed(cents ? 2 : 0)) // never "−$0"
  return `${n < 0 ? MINUS : ''}$${grouped(n, cents ? 2 : 0)}`
}

/** +$1,234 / −$56.20 — always signed, for P&L. */
export function signedMoney(n: number, opts: { cents?: boolean } = {}): string {
  const cents = opts.cents ?? Math.abs(n) < 1_000
  n = Number(n.toFixed(cents ? 2 : 0)) // tiny P&L reads "$0", not "−$0"
  const sign = n > 0 ? '+' : n < 0 ? MINUS : ''
  return `${sign}$${grouped(n, cents ? 2 : 0)}`
}

/** Compact money for tight columns: $1.2M, $84.3K, $512. */
export function compactMoney(n: number): string {
  const a = Math.abs(n)
  const s = n < 0 && a >= 0.5 ? MINUS : ''
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`
  if (a >= 1e4) return `${s}$${(a / 1e3).toFixed(1)}K`
  return `${s}$${grouped(a, 0)}`
}

/** ▲ 2.14% / ▼ 0.50% — direction as a glyph so it reads without colour. */
export function arrowPct(frac: number): string {
  const pct = Math.abs(frac * 100)
  if (pct < 0.005) return '· 0.00%'
  return `${frac > 0 ? '▲' : '▼'} ${pct.toFixed(2)}%`
}

/** +2.14% / −0.50% */
export function signedPct(frac: number): string {
  const pct = frac * 100
  const sign = pct > 0 ? '+' : pct < 0 ? MINUS : ''
  return `${sign}${Math.abs(pct).toFixed(2)}%`
}

/** Price with sensible precision: 4 dp under $1, else 2 dp. */
export function price(n: number): string {
  return `$${grouped(n, n < 1 ? 4 : 2)}`
}

let kind: 'stock' | 'crypto' = 'stock'
/** The controller sets this from each Session so quantities format as shares or coin units. */
export function setAssetKind(k: 'stock' | 'crypto' | undefined): void {
  kind = k ?? 'stock'
}
export const isCrypto = () => kind === 'crypto'

/** Coin units: "0.0412", "14.25", "5,000" (trailing zeros dropped, ~4 significant decimals). */
export function units(n: number): string {
  const a = Math.abs(n)
  const dp = a >= 1000 ? 0 : a >= 100 ? 2 : a >= 1 ? 4 : 6
  let s = grouped(a, dp)
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
  return `${n < 0 ? MINUS : ''}${s}`
}

export function shares(n: number): string {
  if (kind === 'crypto') return units(n)
  return `${n < 0 ? MINUS : ''}${grouped(n, Number.isInteger(n) ? 0 : 2)}`
}

/** "2h 14m" / "14m" / "45s" — time until the next market phase change. */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m`
  return `${s}s`
}

/** "3:42 PM" in the viewer's locale. */
export function clock(ms: number, hour12 = true): string {
  return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12 })
}

/** "at market" / "limit $132.51" / "stop $124.64": how an order executes, for banners. */
export function terms(t: { type: 'MKT' | 'LMT' | 'STP'; price?: number }): string {
  if (t.type === 'LMT') return `limit ${price(t.price ?? 0)}`
  if (t.type === 'STP') return `stop ${price(t.price ?? 0)}`
  return 'at market'
}

/** One open order as a menu row: "Stop sell 120 · $124.64 · GTC". */
export function orderRow(o: { type: 'MKT' | 'LMT' | 'STP'; side: 'BUY' | 'SELL'; qty: number; price?: number; tif?: string }): string {
  const word = o.type === 'STP' ? 'Stop' : o.type === 'LMT' ? 'Limit' : 'Market'
  return `${word} ${o.side.toLowerCase()} ${shares(o.qty)}  ·  ${price(o.price ?? 0)}${o.tif === 'GTC' ? '  ·  GTC' : ''}`
}

/** Every non-ASCII glyph this module can emit, for the glyph check. */
export const GLYPHS = '−▲▼·'
