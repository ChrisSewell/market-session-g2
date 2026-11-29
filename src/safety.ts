// Trading guard rails. Every order passes checkOrder() before a preview is even
// requested, and the confirm screen enforces the timing rules below. These are
// deliberately conservative: a mis-tap on a head-worn display must never trade.

import type { Account, OrderRequest, OrderTerms, Position } from './model'

export const SAFETY = {
  /** Only paper accounts may trade in this build. Live is hard-disabled. */
  paperOnly: true,
  /** Default cap on one order's estimated value; the phone settings can lower it. */
  maxOrderValue: 25_000,
  /** Presses within this window after the confirm card appears are ignored. */
  armDelayMs: 1200,
  /** The confirm card cancels itself if nothing happens. */
  autoCancelMs: 15_000,
} as const

export interface OrderCheck {
  ok: boolean
  reason?: string
}

export function checkOrder(
  req: OrderRequest,
  account: Account,
  position: Position | undefined,
  maxOrderValue: number = SAFETY.maxOrderValue,
  kind: 'stock' | 'crypto' = 'stock',
  /** Shares already committed to working sell orders. */
  reserved = 0,
): OrderCheck {
  if (SAFETY.paperOnly && account.mode !== 'paper') return { ok: false, reason: 'Trading is paper-only in this app.' }
  if (kind === 'stock' && (!Number.isInteger(req.qty) || req.qty <= 0)) return { ok: false, reason: 'Quantity must be a whole number.' }
  if (!(req.qty > 0)) return { ok: false, reason: 'Pick an amount.' }
  if (!position) return { ok: false, reason: `No ${req.symbol} position.` }
  if (kind === 'crypto' && position.last * req.qty < 1) return { ok: false, reason: 'The smallest order is $1.' }
  if (req.side === 'SELL' && req.qty > position.qty + 1e-9) return { ok: false, reason: 'Can’t sell more than you hold.' }
  if (req.side === 'SELL' && reserved > 0 && req.qty > position.qty - reserved + 1e-9)
    return { ok: false, reason: `Only ${Math.max(0, position.qty - reserved)} free; the rest are in open orders.` }
  if (req.type !== 'MKT') {
    if (kind === 'crypto') return { ok: false, reason: 'Market orders only here.' }
    if (!(req.price && req.price > 0 && Number.isFinite(req.price))) return { ok: false, reason: 'Pick a price.' }
    if (req.type === 'STP' && req.side === 'SELL' && req.price >= position.last) return { ok: false, reason: 'A stop must be below the current price.' }
    if (req.type === 'STP' && req.side === 'BUY' && req.price <= position.last) return { ok: false, reason: 'A buy stop must be above the current price.' }
  }
  const est = (req.type === 'LMT' && req.side === 'BUY' ? req.price! : position.last) * req.qty
  if (est > maxOrderValue) return { ok: false, reason: `Over your $${maxOrderValue.toLocaleString('en-US')} order limit.` }
  if (req.side === 'BUY' && est > account.cash) return { ok: false, reason: 'Not enough cash for this buy.' }
  return { ok: true }
}

/** One row of the size menu: a preset quantity, or null for "Custom amount…". */
export interface SizeOption {
  label: string
  qty: number | null
}

const plural = (n: number) => `${n.toLocaleString('en-US')} share${n === 1 ? '' : 's'}`

/** Sell presets: 25 / 50 / 75 % (rounded down, de-duplicated) and All, then Custom. */
export function sellOptions(held: number): SizeOption[] {
  const out: SizeOption[] = []
  const seen = new Set<number>()
  for (const pct of [25, 50, 75]) {
    const q = Math.floor((held * pct) / 100)
    if (q >= 1 && q < held && !seen.has(q)) {
      seen.add(q)
      out.push({ label: `${pct}%  ·  ${plural(q)}`, qty: q })
    }
  }
  if (held > 0) out.push({ label: `All  ·  ${plural(held)}`, qty: held })
  if (held > 1) out.push({ label: 'Custom amount…', qty: null })
  return out
}

/** Buy presets relative to the holding (+10 / +25 / +50 %), capped by maxQty, then Custom. */
export function buyOptions(held: number, maxQty: number): SizeOption[] {
  const out: SizeOption[] = []
  const seen = new Set<number>()
  if (held <= 0) {
    // Not held yet (a watchlist row): plain share counts.
    for (const q of [1, 5, 10, 25]) if (q <= maxQty) out.push({ label: plural(q), qty: q })
    if (maxQty >= 1) out.push({ label: 'Custom amount…', qty: null })
    return out
  }
  for (const pct of [10, 25, 50]) {
    const q = Math.max(1, Math.round((held * pct) / 100))
    if (q <= maxQty && !seen.has(q)) {
      seen.add(q)
      out.push({ label: `+${pct}%  ·  ${plural(q)}`, qty: q })
    }
  }
  if (maxQty >= 1) out.push({ label: 'Custom amount…', qty: null })
  return out
}

/** Most shares a buy can be for: limited by cash and the per-order value cap. */
export function maxBuyQty(price: number, cash: number, maxOrderValue: number = SAFETY.maxOrderValue): number {
  if (price <= 0) return 0
  return Math.max(0, Math.floor(Math.min(cash, maxOrderValue) / price))
}

// ---- crypto sizing (dollars; quantities are fractional) ----

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`
const coinQty = (q: number) => Math.round(q * 1e8) / 1e8

/** Sell 25 / 50 / 75 % / All of a coin holding, labelled in dollars, then Custom ($). */
export function cryptoSellOptions(held: number, price: number): SizeOption[] {
  const out: SizeOption[] = []
  if (!(held > 0) || !(price > 0)) return out
  for (const pct of [25, 50, 75]) {
    const q = coinQty((held * pct) / 100)
    if (q * price >= 1) out.push({ label: `${pct}%  ·  ≈ ${usd(q * price)}`, qty: q })
  }
  out.push({ label: `All  ·  ≈ ${usd(held * price)}`, qty: held })
  if (held * price >= 2) out.push({ label: 'Custom amount ($)…', qty: null })
  return out
}

/** Buy $100 / $250 / $500 / $1,000 worth, capped by cash and the order cap, then Custom ($). */
export function cryptoBuyOptions(price: number, maxUsd: number): SizeOption[] {
  const out: SizeOption[] = []
  if (!(price > 0)) return out
  for (const d of [100, 250, 500, 1000]) if (d <= maxUsd) out.push({ label: `${usd(d)} worth`, qty: coinQty(d / price) })
  if (maxUsd >= 1) out.push({ label: 'Custom amount ($)…', qty: null })
  return out
}

/** Dollars → coin quantity for a custom amount; selling (nearly) everything sells exactly all. */
export function dollarsToQty(dollars: number, price: number, side: 'BUY' | 'SELL', held: number): number {
  if (side === 'SELL' && dollars >= Math.floor(held * price)) return held
  return coinQty(dollars / price)
}

// ---- digit picker (custom amount) ----

/** Digits of `max` decide how many columns the picker has (e.g. 300 → 3). */
export function pickerWidth(max: number): number {
  return String(Math.max(1, Math.floor(max))).length
}

export function digitsToNumber(d: number[]): number {
  return d.reduce((n, x) => n * 10 + x, 0)
}

/**
 * Step digit `pos` by ±1, wrapping within what keeps the number ≤ max: the leading
 * digit of 300 wraps 0–3; a lower digit wraps 0–9 unless the digits before it already
 * equal max's, then it wraps 0–(max's digit). Lower digits are clamped afterwards so
 * the value never exceeds max.
 */
export function stepDigit(digits: number[], pos: number, delta: number, max: number): number[] {
  const md = String(max).padStart(digits.length, '0').split('').map(Number)
  const prefixAtMax = digits.slice(0, pos).every((x, i) => x === md[i])
  const limit = prefixAtMax ? md[pos] : 9
  const out = [...digits]
  out[pos] = (((out[pos] + delta) % (limit + 1)) + (limit + 1)) % (limit + 1)
  if (digitsToNumber(out) > max) return md
  return out
}

// ---- order terms (limit / stop presets) ----

/** Ticks: cents at $1 and up, hundredths of a cent below (IBKR rejects sub-penny prices over $1). */
export function roundPrice(px: number): number {
  return px >= 1 ? Math.round(px * 100) / 100 : Math.round(px * 10000) / 10000
}

export interface TermsOption extends OrderTerms {
  label: string
}

const money2 = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n < 1 ? 4 : 2, maximumFractionDigits: n < 1 ? 4 : 2 })}`

/** "How?" after the size: at market, or a limit 1 % / 3 % better than the last price (DAY). */
export function termsOptions(side: 'BUY' | 'SELL', last: number): TermsOption[] {
  const out: TermsOption[] = [{ label: `At market  ·  ≈ ${money2(last)}`, type: 'MKT' }]
  for (const pct of [1, 3]) {
    const px = roundPrice(last * (side === 'SELL' ? 1 + pct / 100 : 1 - pct / 100))
    out.push({ label: `Limit ${money2(px)}  ·  ${side === 'SELL' ? '+' : '−'}${pct}%`, type: 'LMT', price: px, tif: 'DAY' })
  }
  return out
}

/** "Protect" stops for a holding: 5 % / 10 % below, and at your cost when you're up over 5 %. GTC. */
export function stopOptions(last: number, avgCost: number): TermsOption[] {
  const out: TermsOption[] = []
  for (const pct of [5, 10]) {
    const px = roundPrice(last * (1 - pct / 100))
    out.push({ label: `${pct}% below  ·  ${money2(px)}`, type: 'STP', price: px, tif: 'GTC' })
  }
  if (avgCost > 0 && avgCost < last * 0.95 && Math.abs(avgCost - last * 0.9) > last * 0.01)
    out.push({ label: `At your cost  ·  ${money2(roundPrice(avgCost))}`, type: 'STP', price: roundPrice(avgCost), tif: 'GTC' })
  return out
}
